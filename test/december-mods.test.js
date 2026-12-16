// The mods and engine of the December 2026 update: Sensate mods' Tau and its merge with physical damage, the Kinbound
// set, the Mercy Kill weak point mods, and Toxic Lash / Xata's Whisper on the engine that needs raw inputs for them.
// Real data and the real engine; skipped without the core.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as X from '../src/shared/external-buffs.js';
import { indexMods } from '../src/shared/mods.js';
import { collectModifiers, computeWeaponStats, selectableModes } from '../src/shared/stats.js';
import { modConditionalControls, modConditionalSummary, resolveModConditionals, withoutMercy } from '../src/shared/conditional-mods.js';
import { buildAppState, buildEngineInput } from '../src/shared/engine-input.js';
import { scaleEnemy } from '../src/shared/enemy.js';
import { simErrorText } from '../src/renderer/model.js';

const coreDir = fileURLToPath(new URL('../core/', import.meta.url));
const hasCore = existsSync(coreDir + 'engine/dps_calculator.wasm') && existsSync(coreDir + 'data/data.json');
const skip = hasCore ? false : 'core submodule not checked out';
const close = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) <= eps * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);

const data = hasCore ? JSON.parse(readFileSync(coreDir + 'data/data.json', 'utf8')) : null;
const index = data ? indexMods(data) : null;
const weaponOf = name => data.weapons.find(w => w.name === name);
const slots = (...list) => list.map(([name, rank]) => ({ name, rank }));

function statsOf(weaponName, mods, { buffs = [], conditionals = null } = {}) {
  const weapon = weaponOf(weaponName);
  const rows = buffs.map(([id, value, element]) => X.buffFromInput(data, id, { value, element }).row);
  const external = rows.length ? X.reduceExternalBuffs(rows, data, weapon).totals : null;
  const reload = data.reload_data.find(r => r.name === weaponName) ?? null;
  const { modes } = computeWeaponStats(weapon, mods, { modsByName: index.byName, reload, targetFaction: 'Grineer', external, conditionals });
  return { weapon, reload, external, modes, mode: modes[0] };
}

let engineP = null;
async function simulate(weaponName, mods, buffs) {
  engineP ??= createRequire(import.meta.url)(coreDir + 'engine/dps_calculator.js')({ wasmBinary: readFileSync(coreDir + 'engine/dps_calculator.wasm') });
  const engine = await engineP;
  const { weapon, reload, external, modes } = statsOf(weaponName, mods, { buffs });
  const enemy = { ...scaleEnemy({ base_hp: 1e8, base_armor: 300, base_level: 1, faction: 'Grineer' }, { level: 1 }), headshot: true, headshotMultiplier: 3 };
  const input = buildEngineInput({
    weapon, modSlots: mods, weaponStats: modes, enemy, modeName: selectableModes(weapon)[0].mode_name, maxTime: 10, reload,
    appState: buildAppState(data, weapon), debugLog: false, external,
  });
  engine.seed_rng(3);
  const r = JSON.parse(engine.calculate_dps_wasm(JSON.stringify(input)));
  assert.equal(r.error, undefined, `${weaponName} with ${buffs.map(b => b[0]).join(', ')}: ${r.error}`);
  return r.avgDps;
}

test('Sensate mods add Tau; with a physical mod it merges into Bind, Marrow or Rend', { skip }, () => {
  const plain = statsOf('Braton Prime', []).mode;
  const tau = statsOf('Braton Prime', slots(['Sensate Rounds', 5])).mode;
  // 90% of 35, in steps of 1/32 of the base.
  close(tau.finalDamageTypes.Tau, Math.round(0.9 * 32) * 35 / 32);
  close(tau.finalDamageTypes.Slash, plain.finalDamageTypes.Slash);
  const rend = statsOf('Braton Prime', slots(['Sensate Rounds', 5], ['Fanged Fusillade', 5])).mode.finalDamageTypes;
  assert.equal(rend.Tau, undefined);
  assert.equal(rend.Slash, undefined, 'the Slash went into Rend');
  assert.ok(rend.Rend > tau.finalDamageTypes.Tau + plain.finalDamageTypes.Slash);
  const first = statsOf('Braton Prime', slots(['Piercing Caliber', 5], ['Fanged Fusillade', 5], ['Sensate Rounds', 5])).mode.finalDamageTypes;
  assert.ok(first.Marrow > 0 && first.Slash > 0 && !first.Rend, 'the first physical mod takes the Tau');
});

test('the Kinbound set: both mods make each other 25% stronger', { skip }, () => {
  const one = collectModifiers(slots(['Kinbound Hornet Strike', 10]), index.byName, 'Sentient');
  const both = collectModifiers(slots(['Kinbound Hornet Strike', 10], ['Kinbound Gunslinger', 10]), index.byName, 'Sentient');
  close(one.damage, 2.2);
  close(one.factionDamage, 0.33);
  close(both.damage, 2.75);
  close(both.fireRate, 1.65);
  close(both.factionDamage, 0.825);
});

test('Mercy Kill mods: a toggle, on when equipped, off in Auto build', { skip }, () => {
  for (const name of ['Exploitation', 'Death Sender', 'Final Mercy']) {
    assert.equal(modConditionalControls(name, data).max, 1, name);
    assert.equal(modConditionalSummary({ name, rank: 3 }, data).total, '+300% Weak Point Damage', name);
    assert.equal(modConditionalSummary({ name, rank: 0 }, data).total, '+150% Weak Point Damage', name);
  }
  const weapon = weaponOf('Braton Prime');
  const mods = slots(['Exploitation', 3]);
  const on = resolveModConditionals(mods, weapon, data);
  close(on.totals.weakPointDamage, 3);
  close(statsOf('Braton Prime', mods, { conditionals: on }).mode.weakPointDamage, 3);
  assert.equal(resolveModConditionals([{ ...mods[0], stacks: 0 }], weapon, data).totals, null);
  assert.equal(resolveModConditionals(withoutMercy(mods, data), weapon, data).totals, null);
});

test('Lash and Xata\'s Whisper carry the raw inputs the engine needs, and only then', { skip }, () => {
  const mods = slots(['Serration', 10], ['Hellfire', 5], ['Stormbringer', 5]);
  assert.equal(statsOf('Braton Prime', mods).mode.sharedDamageSnapshot, undefined);
  const { mode } = statsOf('Braton Prime', mods, { buffs: [['lash', 50]] });
  const binding = mode.sharedDamageSnapshot.nativeBinding;
  close(binding.intrinsic.amount, 35);
  // Heat and Electricity (90% each) combine into Radiation; damage mods are not part of the split.
  close(binding.projection.coefficients[8], 1.8);
  close(binding.projection.coefficients[2], 0.6);
  close(binding.projection.neutralProcChance, 0.26);
  assert.deepEqual(mode.sharedDamageSnapshot.configuredNativeInputs.unresolved, []);
});

test('engine: Lash and Xata\'s Whisper add damage, with Acuity and on weapons with odd modes too', { skip, timeout: 120_000 }, async () => {
  const cases = [['Braton Prime', [['Primary Acuity', 10]]], ['Lex Prime', [['Pistol Acuity', 10]]], ['Hek', [['Overkill', 5]]], ['Sobek', [['Sensate Shell', 5]]], ['Kulstar', []]];
  for (const [weapon, mods] of cases) {
    const plain = await simulate(weapon, slots(...mods), []);
    for (const id of ['lash', 'xatas']) assert.ok(await simulate(weapon, slots(...mods), [[id, 50]]) > plain * 1.1, `${weapon} with ${id}`);
  }
  assert.match(simErrorText('Standard exception: Shared callbacks require raw producer snapshot inputs'), /can't simulate Lash/);
});
