// The raw inputs behind each fire mode that the engine needs to simulate Toxic Lash and Xata's Whisper
// (`sharedDamageSnapshot`). The engine fetched in December 2026 works those extra hits out itself, from the weapon's
// unmodded damage and every modifier that touches it, the way the game does, and refuses a run without them.
//
// Same data contract as underframe.site, for guns: no melee attacks, stances, combo or damage conversions. The game
// does this math in 32-bit floats, so every step here rounds with Math.fround.
import { DAMAGE_TYPE_BY_DT, PHYSICAL } from './damage.js';
import { statValue } from './mods.js';
import { rivenForEngine } from './rivens.js';

const F = Math.fround;

/** The game's damage type order: a type's index is its number in the engine. */
export const NATIVE_TYPES = Object.freeze([
  'Impact', 'Puncture', 'Slash', 'Heat', 'Cold', 'Electricity', 'Toxin', 'Blast', 'Radiation', 'Gas', 'Magnetic', 'Viral',
  'Corrosive', 'Void', 'Tau', 'Cinematic', 'ShieldDrain', 'HealthDrain', 'EnergyDrain', 'Finisher',
]);
const ANY = 25;
const COUNT = NATIVE_TYPES.length;

// Operations of the game's upgrade values, and the upgrades that shape a mode's damage types and status chance.
const OPERATIONS = { ADD: 0, ADD_BASE: 1, MULTIPLY: 2, STACKING_MULTIPLY: 3, SET: 4, SET_BASE: 5, SET_MIN: 6, SET_MAX: 7 };
const ADD = 0;
const STACK = 3;
const TYPED = 358;
const TYPED_LATE = 359;
const STATUS = 365;
const PHYSICAL_TOTAL = 227;
const ELEMENTAL_TOTAL = 228;
const DAMAGE_UPGRADES = {
  WEAPON_PERCENT_BASE_DAMAGE_ADDED: TYPED,
  WEAPON_PERCENT_BASE_DAMAGE_ADDED_POST_COALESCE: TYPED_LATE,
  WEAPON_PROC_CHANCE: STATUS,
  WEAPON_BONUS_NORMALIZED_PHYSICAL_DAMAGE: PHYSICAL_TOTAL,
  WEAPON_BONUS_NORMALIZED_ELEMENTAL_DAMAGE: ELEMENTAL_TOTAL,
};
// Not worked out here: a build with one of these gets no binding, and the engine says so.
const UNSUPPORTED_UPGRADES = new Set(['WEAPON_DAMAGE_CONVERSION', 'WEAPON_DAMAGE_CONVERSION_POST_COALESCE', 'WEAPON_OVERHEAT_DAMAGE']);
// The upgrades that count when the hit lands: crit and weak points.
const HIT_UPGRADES = {
  AVATAR_CRIT_CHANCE: 30, AVATAR_CRIT_CHANCE_LIMIT: 31, AVATAR_CRIT_CHANCE_PER_PROC_ACTIVE: 32, AVATAR_CRIT_CHANCE_STEALTH: 33,
  AVATAR_CRIT_DAMAGE: 36, AVATAR_DAMAGE_WEAKPOINT_VULNERABILITY: 45, WEAPON_CRIT_CHANCE_BODY_PART: 245, WEAPON_CRIT_CHANCE_WEAKPOINT: 246,
  WEAPON_CRIT_UNDER_PROC_THRESHOLD_BONUS: 251, WEAPON_CRIT_UNDER_PROC_THRESHOLD_MAX: 252, WEAPON_DAMAGE_WEAKPOINT: 266,
  WEAPON_DOUBLE_CRIT_CHANCE: 268, WEAPON_FROZEN_CRIT_CHANCE: 282, WEAPON_FROZEN_CRIT_DAMAGE: 283, WEAPON_BODYSHOT_MULTIPLIER: 286,
  WEAPON_HEADSHOT_MULTIPLIER: 287, WEAPON_LOW_CRIT_VALUE: 303, WEAPON_LOW_CRIT_DAMAGE: 304, WEAPON_OVERGUARD_CRIT_CHANCE: 347,
};
// Hit upgrades whose operation the data leaves out, by upgrade and the last part of its text tag: all stack.
const STACKING_TAGS = new Set([
  'WEAPON_CRIT_CHANCE_WEAKPOINT:PlayerWeakpointCriticalChanceAuraModDesc', 'WEAPON_CRIT_CHANCE_WEAKPOINT:WeaponWeakpointCriticalChanceMod',
  'WEAPON_CRIT_CHANCE_WEAKPOINT:WeaponWeakpointCriticalChance', 'WEAPON_HEADSHOT_MULTIPLIER:SniperHeadshotMultiplierModDesc',
  'WEAPON_HEADSHOT_MULTIPLIER:HeadshotDamage', 'WEAPON_CRIT_CHANCE_BODY_PART:CritChanceOnHeadshots', 'WEAPON_BODYSHOT_MULTIPLIER:BodyshotDamage',
]);
// The Acuity mods' weak point damage has no operation either; the mods that name one for the same tag (Crack Shot) add.
const ADDING_TAGS = new Set(['WEAPON_DAMAGE_WEAKPOINT:WeaponWeakpointDamage']);
const FILTERS = ['SymbolFilter', 'ValidPostures', 'ValidModifiers', 'InvalidModifiers', 'ValidProcTypes'];
const CONDITIONAL_ELEMENTS = [['gasDamage', 'Gas'], ['viralDamage', 'Viral'], ['magneticDamage', 'Magnetic'], ['toxinDamage', 'Toxin'], ['heatDamage', 'Heat']];
const LATE_ORDER = ['Heat', 'Cold', 'Electricity', 'Toxin'];
const PRIMARY = [3, 4, 5, 6];
const PAIRS = { '3:4': 7, '3:5': 8, '3:6': 9, '4:5': 10, '4:6': 11, '5:6': 12 };
const NEUTRAL_CONTRACT = 'u44h3-targetless-neutral-operation-projection-v1';

/** An input the engine's model has no place for: the mode keeps its snapshot, without a binding. */
class SnapshotError extends Error {}

function f32(v, what) {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(F(v))) throw new SnapshotError(`Not a 32-bit number: ${what}`);
  return F(v);
}

function typeIndex(name) {
  const i = NATIVE_TYPES.indexOf(name);
  if (i < 0) throw new SnapshotError(`Unknown damage type ${name}`);
  return i;
}

const damageTypeIndex = dt => (dt == null || dt === 'DT_ANY' ? ANY : typeIndex(dt === 'DT_RADIANT' ? 'Void' : DAMAGE_TYPE_BY_DT[dt] ?? dt));
const isSet = v => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v !== '' && v !== '""' : v != null && v !== false);
const isFiltered = stat => FILTERS.some(k => isSet(stat[k]));
const zeros = () => Array(COUNT).fill(0);

/** Whether a run needs snapshots: with Toxic Lash or Xata's Whisper among the external buffs. */
export const needsCallbackSnapshots = ext => Boolean(ext?.lashProc || ext?.xatasProc);

/** Every stat of the equipped mods and riven, at its rank, in slot order. `scaleOf(slot)` is its set bonus. */
export function rawOperands(modSlots, modsByName, scaleOf = () => 1) {
  const out = [];
  for (const slot of modSlots ?? []) {
    if (!slot) continue;
    if (slot.isRiven) {
      for (const s of [...rivenForEngine(slot).stats].reverse()) {
        const operand = rivenOperand(s);
        if (operand) out.push(operand);
      }
      continue;
    }
    for (const stat of modsByName.get(slot.name)?.Stats ?? []) {
      const value = statValue(stat, slot.rank) * scaleOf(slot);
      if (Number.isFinite(value)) out.push({ stat, value, name: slot.name });
    }
  }
  return out;
}

/** A riven stat that changes damage types or status chance, as the mod stat it equals. */
function rivenOperand({ name, value }) {
  const key = String(name ?? '').replace(/\s+/g, '');
  const typed = (type, op) => ({ stat: { UpgradeType: 'WEAPON_PERCENT_BASE_DAMAGE_ADDED', OperationType: op }, type: typeIndex(type), value, name: 'Riven', riven: true });
  const element = ['Cold', 'Electricity', 'Heat', 'Toxin', 'Viral', 'Corrosive', 'Magnetic', 'Radiation', 'Gas', 'Blast'].find(t => key.includes(t));
  if (element) return typed(element, 'ADD');
  const physical = PHYSICAL.find(t => key.toLowerCase().includes(`${t.toLowerCase()}damage`));
  if (physical) return typed(physical, 'STACKING_MULTIPLY');
  if (/statuschance/i.test(key)) return { stat: { UpgradeType: 'WEAPON_PROC_CHANCE', OperationType: 'STACKING_MULTIPLY' }, type: ANY, value, name: 'Riven', riven: true };
  return null;
}

// ---------- upgrade values ----------

/** The operations on each (upgrade, damage type), in the order they were added. */
class Queries {
  constructor() { this.rows = new Map(); }

  add(upgradeType, damageType, operation, value) {
    if (value == null) return;
    const v = f32(value, 'a modifier');
    // Adding 0 and multiplying by 1 change nothing.
    if (([0, 1, 3].includes(operation) && v === 0) || (operation === 2 && v === 1)) return;
    const types = damageType === ANY && (upgradeType === TYPED || upgradeType === TYPED_LATE) ? NATIVE_TYPES.map((_, i) => i) : [damageType];
    for (const t of types) this.push(upgradeType, t, operation, v);
  }

  push(upgradeType, damageType, operation, value) {
    const key = `${upgradeType}:${damageType}`;
    if (!this.rows.has(key)) this.rows.set(key, { upgradeType, damageType, destination: -1, operations: [] });
    this.rows.get(key).operations.push({ operation, value });
  }

  entries() { return [...this.rows.values()]; }

  /** `base` through the operations of each given upgrade on a damage type. */
  apply(base, damageType, ...upgradeTypes) {
    let preAdd = 0, postAdd = 0, stacking = 0, multiply = 1, set = null, setBase = null, min = null, max = null;
    for (const u of upgradeTypes) {
      for (const { operation, value } of this.rows.get(`${u}:${damageType}`)?.operations ?? []) {
        if (operation === 0) postAdd = f32(value + postAdd, 'a sum');
        else if (operation === 1) preAdd = f32(value + preAdd, 'a sum');
        else if (operation === 2) multiply = f32(value * multiply, 'a product');
        else if (operation === 3) stacking = f32(value + stacking, 'a sum');
        else if (operation === 4) set = value;
        else if (operation === 5) setBase = value;
        else if (operation === 6) min = Math.max(min ?? F(1.1754943508222875e-38), value);
        else max = Math.min(max ?? F(3.4028234663852886e38), value);
      }
    }
    if (set != null) return set;
    let v = F(f32(setBase ?? base, 'a base') + preAdd);
    v = F(F(stacking + 1) * v);
    v = F(F(v + postAdd) * multiply);
    if (min != null) v = Math.max(min, v);
    if (max != null) v = Math.min(max, v);
    return f32(v, 'a modified value');
  }
}

/** Coefficients above the game's storage limit scale down together; the rest of the amount goes to the scalar. */
function renormalize(coefficients) {
  const c = coefficients.map(v => f32(v, 'a coefficient'));
  const top = c.reduce((a, v) => (v > 15.96875 && v > a ? v : a), 0);
  if (top === 0) return { coefficients: c, scalarRenormalization: 1 };
  const ratio = f32(F(top * F(0.0626223087310791)), 'a ratio');
  const inverse = f32(F(1 / ratio), 'a ratio');
  return { coefficients: c.map(v => f32(F(v * inverse), 'a coefficient')), scalarRenormalization: ratio };
}

/** The damage type coefficients after mods: each type's own bonus, then combined elements, then the late bonuses. */
function project(intrinsic, q, order) {
  let c = intrinsic.map(v => f32(v, 'a coefficient'));
  const trace = { intrinsic: c.slice() };
  for (let i = 0; i < 7; i++) c[i] = q.apply(c[i], i, TYPED);
  trace.beforeCoalesce = c.slice();
  for (let a = 0; a < order.length - 1; a++) {
    if (!(c[order[a]] > 0)) continue;
    for (let b = a + 1; b < order.length; b++) {
      if (!(c[order[b]] > 0)) continue;
      const to = PAIRS[[order[a], order[b]].sort().join(':')];
      c[to] = F(F(c[order[a]] + c[order[b]]) + c[to]);
      c[order[a]] = 0;
      c[order[b]] = 0;
      break;
    }
  }
  trace.afterCoalesce = c.slice();
  trace.afterPostConversion = c.slice();
  for (const i of PRIMARY) c[i] = q.apply(c[i], i, TYPED_LATE);
  for (let i = 7; i < COUNT; i++) c[i] = q.apply(c[i], i, TYPED, TYPED_LATE);
  // Bonuses to all physical or all elemental damage scale their types together.
  for (const [types, upgrade] of [[[1, 0, 2], PHYSICAL_TOTAL], [[3, 4, 5, 6, 7, 8, 9, 10, 11, 12], ELEMENTAL_TOTAL]]) {
    const sum = types.reduce((s, i) => F(s + c[i]), 0);
    if (!(sum > 0)) continue;
    const ratio = F(q.apply(sum, ANY, upgrade) / sum);
    const epsilon = F(Math.max(Math.abs(ratio), 1) * F(9.999999974752427e-7));
    if (Math.abs(F(1 - ratio)) > epsilon) for (const i of types) c[i] = F(c[i] * ratio);
  }
  trace.beforeRenormalization = c.slice();
  return { ...renormalize(c), trace };
}

// ---------- a mode's inputs ----------

const sum = values => values.reduce((a, b) => a + b, 0);

/** A mode's damage by type as an indexed list. */
function channels(elements) {
  const out = zeros();
  for (const [type, v] of Object.entries(elements ?? {})) out[typeIndex(type)] += f32(Number(v) || 0, 'base damage');
  return out;
}

/**
 * What one fire mode deals before and around its mods. Kept until finishSnapshots(), because a child mode's binding
 * reads its parent's.
 * @param {object} p
 * @param {object} p.weapon
 * @param {object} p.mode         the prepared mode with Incarnon perks applied (incarnon.js applyIncarnonToModes())
 * @param {object} p.ext          the external, conditional and passive totals, Incarnon's included
 * @param {object} p.raw          { operands, statusChance, perks }: rawOperands() output, the conditional status chance
 *   (buffs, arcanes) and incarnonEffects()
 * @param {object|null} p.progenitor  { element, value } when the weapon has the bonus
 * @param {number} p.baseStatus   status chance per projectile before mods (a fraction)
 * @param {number} p.critMultiplier   the final crit multiplier
 * @param {object} p.types        damage per type before the damage multiplier, and their base `total`
 * @param {number} p.damageMultiplier, p.staticBase, p.extraMultiplier   the damage multiplier, the mods' alone, and
 *   what multiplies it further (a shot that spends the whole magazine)
 */
export function captureMode({ weapon, mode, ext, raw, progenitor, baseStatus, critMultiplier, types, total, damageMultiplier, staticBase, extraMultiplier }) {
  const conditionalBase = mode.incarnonConditionalBase ?? 0;
  const fraction = progenitor ? Math.max(0, Number(progenitor.value) || 0) / 100 : 0;
  // The mode's elements hold the flat conditional damage already; the engine takes the two apart.
  const held = sum(Object.values(mode.innate_elements ?? {}).map(Number));
  const own = held - conditionalBase > 1e-9 ? Object.fromEntries(Object.entries(mode.innate_elements ?? {}).map(([t, v]) => [t, conditionalBase ? v * (held - conditionalBase) / held : v])) : {};
  const conditionalStats = { ...(ext?.lashProc ? { lashProc: { ...ext.lashProc } } : {}), ...(ext?.xatasProc ? { xatasProc: { ...ext.xatasProc } } : {}) };
  const snapshot = {
    version: 1,
    scope: 'shared-normal-producer',
    identity: { weaponName: weapon.name, eventModeName: mode.mode_name, rawInventoryRole: weapon.type, provenance: 'configured current producer; not exact resource identity' },
    configuredNativeInputs: { productInput: { conditionalStats }, installedRawOperands: [], membershipComplete: false, unresolved: [] },
    eventComponent: {},
    model: null,
    nativeBinding: null,
    provenance: { executionAuthority: 'normal configured calculator', nativePrecision: 'not asserted by catalog identity', ordinaryTrueMapping: 'unresolved' },
  };
  const authored = (weapon.fire_modes ?? []).find(m => m.mode_name === mode.mode_name)?.innate_elements ?? {};
  const original = sum(Object.values(authored).map(Number));
  // Acid Shells' damage is a share of the target's health ("18%"): it has no raw amount.
  if (!Number.isFinite(original)) snapshot.eventComponent.unresolved = 'Nonfinite configured base damage';
  else snapshot.eventComponent = {
    amountComponents: {
      original: original * (1 + fraction),
      incarnon: (sum(Object.values(own)) - original + conditionalBase) * (1 + fraction),
      provenance: 'configured raw pre-Incarnon component arithmetic; never final damage inversion',
      operations: [],
      scalarInputs: { stanceScalar: 1, conditionalBaseDamage: conditionalBase, progenitorFraction: fraction },
    },
    emittedCritical: { weaponCriticalDamage: critMultiplier, provenance: 'configured pre-recipient CD; flat aggregate source domains retained, not blanket weapon248' },
  };
  try {
    if (!(total > 0)) throw new SnapshotError('A mode without base damage has no damage type coefficients');
    const c = zeros();
    for (const [type, v] of Object.entries(types)) c[typeIndex(type)] = F(v / total);
    snapshot.model = {
      ...renormalize(c),
      scalarFactors: {
        normalModelStaticAmountMultiplier: damageMultiplier, normalModelStaticAmountBase: staticBase,
        normalModelExtraStaticMultiplier: extraMultiplier, compressionMultiplier: 1,
      },
      provenance: 'configured typed pre-amount observation; not targetless neutral or allocated damage',
    };
  } catch (e) {
    if (!(e instanceof SnapshotError)) throw e;
    snapshot.modelError = e.message;
  }
  return { snapshot, inputs: { own, conditionalBase, progenitor, fraction, baseStatus, multishot: Number(mode.multishot) || 1, ext, raw } };
}

/** The mode's unmodded damage as an amount and its split over the types. */
function intrinsicOf({ own, conditionalBase, progenitor, fraction }) {
  const c = channels(own).map(v => F(v));
  let amount = c.reduce((a, v) => F(a + v), 0);
  if (conditionalBase !== 0) {
    if (amount > 0) {
      const k = F(F(amount + F(conditionalBase)) / amount);
      for (let i = 0; i < COUNT; i++) c[i] = F(c[i] * k);
      amount = F(amount + F(conditionalBase));
    } else {
      c[0] = F(c[0] + F(conditionalBase));
      amount = F(conditionalBase);
    }
  }
  if (fraction > 0) {
    const bonus = F(amount * F(fraction));
    const i = typeIndex(progenitor.element);
    c[i] = F(c[i] + bonus);
    amount = F(amount + bonus);
  }
  if (!(amount > 0)) throw new SnapshotError('A mode without base damage has no damage type coefficients');
  return { amount, coefficients: c.map(v => F(v / amount)), precisionConfidence: 'configured-raw-catalog-composition', rawChannelAmounts: c };
}

/** Everything that changes a mode's damage types or status chance. */
function damageQueries({ ext, raw, multishot }) {
  const q = new Queries();
  for (const { stat, value, type, riven } of raw.operands.filter(o => !o.riven).concat(raw.operands.filter(o => o.riven))) {
    if (UNSUPPORTED_UPGRADES.has(stat.UpgradeType)) throw new SnapshotError(`${stat.UpgradeType} is not modelled`);
    const upgrade = DAMAGE_UPGRADES[stat.UpgradeType];
    if (!upgrade) continue;
    if (!riven && isFiltered(stat)) throw new SnapshotError(`${stat.UpgradeType} applies only under a condition`);
    const dt = type ?? damageTypeIndex(stat.DamageType);
    const typed = upgrade === TYPED || upgrade === TYPED_LATE;
    q.add(upgrade, dt, OPERATIONS[stat.OperationType] ?? (typed && dt >= 3 ? ADD : STACK), value);
  }
  PHYSICAL.forEach((t, i) => q.add(TYPED, i, STACK, ext?.[`ips${t}`]));
  if (ext?.komorexZoomBonus) for (const i of [0, 1, 2, 7, 8, 9, 10, 11, 12]) q.add(TYPED, i, STACK, 1);
  for (const [t, v] of Object.entries(raw.perks?.elements ?? {})) q.add(TYPED, typeIndex(t), ADD, v);
  for (const [k, t] of CONDITIONAL_ELEMENTS) if (ext?.[k] > 0) q.add(TYPED, typeIndex(t), ADD, ext[k]);
  for (const b of ext?.externalCombiningElements ?? []) q.add(TYPED, typeIndex(b.element), ADD, Number(b.value));
  for (const k of ['externalElements', 'nourishElements', 'plunderElements']) for (const b of ext?.[k] ?? []) q.add(TYPED_LATE, typeIndex(b.element), ADD, Number(b.value));
  q.add(STATUS, ANY, STACK, raw.statusChance);
  q.add(STATUS, ANY, STACK, raw.perks?.modifiers?.statusChance);
  // A flat bonus is per projectile; the game's value is for the whole shot.
  q.add(STATUS, ANY, ADD, ext?.flatStatusChance ? ext.flatStatusChance * Math.max(1, multishot) : 0);
  return q;
}

/** The order the primary elements combine in: the mods', Incarnon's, the conditional ones, then the late order. */
function elementOrder({ ext, raw }) {
  const order = [];
  const put = i => { if (i >= 3 && i <= 6 && !order.includes(i)) order.push(i); };
  for (const { stat, type } of raw.operands) if (stat.UpgradeType === 'WEAPON_PERCENT_BASE_DAMAGE_ADDED') put(type ?? damageTypeIndex(stat.DamageType));
  for (const t of Object.keys(raw.perks?.elements ?? {})) put(typeIndex(t));
  for (const [k, t] of [['toxinDamage', 'Toxin'], ['heatDamage', 'Heat']]) if (ext?.[k] > 0) put(typeIndex(t));
  for (const t of LATE_ORDER) put(typeIndex(t));
  return order;
}

/** The crit and weak point operations, and those that need more than a mode's own data (`gaps`). */
function hitQueries({ ext, raw }) {
  const q = new Queries();
  const gaps = [];
  for (const { stat, value, riven } of raw.operands) {
    const upgrade = HIT_UPGRADES[stat.UpgradeType];
    if (!upgrade || riven) continue;
    const tag = `${stat.UpgradeType}:${String(stat.LocTag ?? '').split('/').pop()}`;
    const op = OPERATIONS[stat.OperationType] ?? (STACKING_TAGS.has(tag) ? STACK : ADDING_TAGS.has(tag) ? ADD : undefined);
    const reason = isFiltered(stat) ? 'Active filtered on-hit operand needs explicit query membership'
      : upgrade === 245 || upgrade === 32 ? 'Active per-part/per-proc on-hit operand needs exact query key'
        : op === undefined ? `Active on-hit operand lacks native operation: ${stat.UpgradeType}` : null;
    if (reason) {
      gaps.push({
        upgradeType: upgrade, damageType: null, destination: null, reason, stage: [45, 266, 286, 287].includes(upgrade) ? 'recipient-before760' : 'recipient760',
        operand: { upgradeType: stat.UpgradeType, operationType: stat.OperationType ?? null, value }, provenance: 'configured-installed-operand;query-membership-unresolved',
      });
    } else q.push(upgrade, ANY, op, f32(value, 'a hit modifier'));
  }
  if (ext?.covenantActive) q.push(246, ANY, ADD, 1.5);
  if (ext?.externalHeadshotMultiplierBonus) q.push(287, ANY, STACK, f32(ext.externalHeadshotMultiplierBonus, 'a hit modifier'));
  return { rows: q.entries(), gaps, unresolved: gaps.map(g => g.reason).join('; ') };
}

/** The mode's damage type split and status chance after every modifier, before any target. */
function bind(inputs, selection) {
  const intrinsic = intrinsicOf(inputs);
  const fireIterations = Number.isInteger(inputs.multishot) && inputs.multishot >= 0 ? inputs.multishot : 1;
  const q = damageQueries({ ...inputs, multishot: fireIterations });
  const order = elementOrder(inputs);
  const queries = { complete: true, entries: q.entries() };
  const procChance = f32(inputs.baseStatus, 'status chance');
  const shotChance = fireIterations > 1 ? F(procChance * F(fireIterations)) : procChance;
  const { coefficients, scalarRenormalization, trace } = project(intrinsic.coefficients, q, order);
  let status = Math.max(q.apply(shotChance, ANY, STATUS), 0);
  if (fireIterations > 1) status = F(status * F(1 / F(fireIterations)));
  const optionalEffectsAbsent = { physicalDamageBias264: true, projectilePostTypedModifiers: true, targetDependentHooks: true };
  return {
    version: 1,
    kind: 'configured-targetless-neutral-v1',
    scope: 'neutral-only-not-an-event-scalar',
    membershipComplete: true,
    membershipAuthority: 'normal-calculator-equipped-and-explicit-active-configured-operands',
    selection,
    intrinsic,
    fireIterations,
    procChanceInput: procChance,
    procChanceUnit: 'configured-per-projectile',
    runtimeMeleeDefaultRequired: false,
    workplan: {
      version: 1, activeBehavior: selection.activeBehavior, intrinsic, queries, elementOrder: order, coalesce: true, procChanceInput: procChance,
      procChanceUnit: 'configured-per-projectile', fireIterations, optionalEffectsAbsent, runtimeMeleeDefaultRequired: false,
      callbackMeleeDefaultRequired: false, runtimeQueryOperands: [],
    },
    projection: {
      version: 1, builderContract: NEUTRAL_CONTRACT, operandProvenance: intrinsic.precisionConfidence, activeBehavior: selection.activeBehavior,
      activeMeleeAttack: null, queries, coefficients, neutralCoefficientSum012: sum(coefficients.slice(0, 13)), neutralProcChance: status,
      neutralAmountBeforeAmountUpgrades: intrinsic.amount, neutralScalarRenormalization: scalarRenormalization, trace,
    },
    provenance: { nativeOperationContract: NEUTRAL_CONTRACT, identityConfidence: selection.identityConfidence, operandPrecision: intrinsic.precisionConfidence },
  };
}

/**
 * Finish the captured modes: each gets its binding, read from the mode that owns it (an explosion's projectile).
 * @param {Map<string, object>} captured  captureMode() output by mode name
 * @returns {Map<string, object>} `sharedDamageSnapshot` by mode name
 */
export function finishSnapshots(weapon, captured) {
  const out = new Map();
  for (const [name, { snapshot }] of captured) {
    const native = snapshot.configuredNativeInputs;
    out.set(name, snapshot);
    try {
      const parents = (weapon.fire_modes ?? []).filter(m => [m.child_mode ?? []].flat().includes(name)).map(m => m.mode_name);
      if (parents.length > 1) throw new SnapshotError('Multiple configured component parents require explicit neutral owner selection');
      const ownerModeName = parents[0] ?? name;
      const owner = captured.get(ownerModeName);
      if (!owner) throw new SnapshotError('Configured neutral owner has no raw producer inputs');
      const selection = {
        ownerModeName, eventModeName: name, relationship: parents.length ? 'configured-catalog-child-parent' : 'configured-current-component-owner',
        identityConfidence: 'configured-model-identity-not-exact-resource', activeBehavior: { builder: 'base-impact', configuredInventoryRole: weapon.type },
        callbackTimeMeleeAttack: null, callbackProjectionInvariant: null, callbackConfiguredNormalProjection: null,
      };
      const hit = hitQueries(owner.inputs);
      Object.assign(native, { onHitQueries: hit.rows, onHitCallbackOrder: [], onHitUnresolved: hit.unresolved, onHitQueryGaps: hit.gaps });
      snapshot.nativeBinding = bind(owner.inputs, selection);
      snapshot.neutralBehavior = selection;
      Object.assign(native, { membershipComplete: true, activeBehaviorBinding: selection.activeBehavior, callbackTimeMeleeAttack: null });
    } catch (e) {
      if (!(e instanceof SnapshotError)) throw e;
      snapshot.nativeBinding = null;
      native.unresolved = [e.message];
    }
  }
  return out;
}
