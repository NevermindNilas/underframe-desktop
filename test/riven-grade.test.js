// Riven grades (src/shared/riven-grade.js, docs/riven-watch-spec.md 2.1): the nanabot letter scale, each stat against
// its roll range with the worked numbers of docs/port-rivens.md 2.3 (Rifle 2+1 at disposition 1.2, rank 8: Critical
// Chance mid 222.74%, range 200.46-245.01%; Zoom -32.07 to -39.20%), the overall score, rank inference and the
// comparison of two rolls. Skips what needs the private core data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  GRADE_STEPS, HARMLESS_NEGATIVES, OUT_OF_RANGE, SCORE_WEIGHTS, compareGraded, gradeLetter, gradeRiven, inferRivenRank,
} from '../src/shared/riven-grade.js';

const coreDir = fileURLToPath(new URL('../core/', import.meta.url));
const skip = existsSync(coreDir + 'data/data.json') ? false : 'core submodule not checked out';

let cached = null;
function real() {
  cached ??= (() => {
    const data = JSON.parse(readFileSync(coreDir + 'data/data.json', 'utf8'));
    return { data, braton: data.weapons.find(w => w.name === 'Braton') };
  })();
  return cached;
}

const close = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
/** A Braton 2+1: Critical Chance, Multishot, -Zoom, as in-game fractions. */
const twoPlusOne = (cc, ms, zoom) => [
  { key: 'Critical Chance', effective: cc, negative: false },
  { key: 'Multishot', effective: ms, negative: false },
  { key: 'Zoom', effective: zoom, negative: true },
];

test('the letter scale: S at 9.5, F below -9.5, "?" beyond 11.1', () => {
  assert.equal(GRADE_STEPS.length, 11);
  assert.equal(OUT_OF_RANGE, 11.1);
  const cases = [[10, 'S'], [9.5, 'S'], [9.49, 'A+'], [7.5, 'A+'], [6, 'A'], [4, 'A-'], [2, 'B+'], [0, 'B'], [-1.5, 'B'], [-1.51, 'B-'],
    [-4, 'C+'], [-6, 'C'], [-8, 'C-'], [-9.5, 'C-'], [-9.51, 'F'], [-11.1, 'F'], [11.2, '?'], [-11.2, '?'], [NaN, '?'], [null, '?']];
  for (const [d, g] of cases) assert.equal(gradeLetter(d), g, String(d));
  assert.ok(HARMLESS_NEGATIVES.has('Zoom') && HARMLESS_NEGATIVES.has('Damage vs.Grineer') && !HARMLESS_NEGATIVES.has('Critical Chance'));
});

test('worked numbers: Rifle 2+1 Critical Chance mid 222.74% grades B; the top roll S, the bottom F', { skip }, () => {
  const { data, braton } = real();
  const mid = gradeRiven(twoPlusOne(2.2274, 1.3365, -0.3563), data, braton);
  assert.equal(mid.layout, '2_1');
  assert.equal(mid.rank, 8);
  assert.equal(mid.disposition, 1.2);
  const [cc, ms, zoom] = mid.stats;
  close(cc.range.mid, 2.22735);
  close(cc.range.min, 2.00462);
  close(cc.range.max, 2.45009);
  close(zoom.range.min, -0.39198);
  close(zoom.range.max, -0.32071);
  assert.deepEqual(mid.stats.map(s => s.grade), ['B', 'B', 'B']);
  close(cc.quality, 0.5, 0.01);
  assert.equal(cc.label, 'Critical Chance');
  assert.equal(zoom.harmless, true);

  const top = gradeRiven(twoPlusOne(2.450, 1.470, -0.321), data, braton);
  assert.deepEqual(top.stats.map(s => s.grade), ['S', 'S', 'S'], 'the smallest Zoom penalty is the best grade');
  assert.ok(top.stats.every(s => s.quality > 0.95));
  assert.equal(top.grade, 'S');
  const bottom = gradeRiven(twoPlusOne(2.005, 1.203, -0.392), data, braton);
  assert.deepEqual(bottom.stats.map(s => s.grade), ['F', 'F', 'F'], 'the largest penalty is the worst');
  assert.ok(bottom.stats.every(s => s.quality < 0.05));
  assert.equal(bottom.grade, 'F');
  assert.ok(top.score > mid.score && mid.score > bottom.score);
});

test('boundary reads, out-of-range reads and unknown stats', { skip }, () => {
  const { data, braton } = real();
  // 243.9% is d 9.50 (S), but 243.85% would be A+: the display rounding could go either way.
  const g = gradeRiven(twoPlusOne(2.439, 1.3365, -0.3563), data, braton);
  assert.equal(g.stats[0].grade, 'S');
  assert.equal(g.stats[0].boundary, true);
  assert.equal(g.stats[1].boundary, false);
  // 300% Critical Chance can't be a 2+1 roll at rank 8: a misread, another rank or another weapon.
  const odd = gradeRiven(twoPlusOne(3.0, 1.3365, -0.3563), data, braton);
  assert.equal(odd.stats[0].grade, '?');
  assert.equal(odd.stats[0].outOfRange, true);
  assert.equal(odd.grade, 'B', 'the overall letter comes from the stats that fit');
  assert.ok(odd.reasons.some(r => r.startsWith('Out of range')));
  // A stat the weapon can't roll has no range.
  const none = gradeRiven([{ key: 'Wobble', effective: 1 }, { key: 'Multishot', effective: 1.3365 }], data, braton);
  assert.equal(none.stats[0].grade, '?');
  assert.equal(none.stats[0].range, null);
  // "Damage vs." multipliers round to two decimals: x1.51 on a 3+1 is the mid (0.50625).
  const faction = gradeRiven([
    { key: 'Critical Chance', effective: 1.687 }, { key: 'Multishot', effective: 1.0125 }, { key: 'Damage vs.Grineer', effective: 0.51 },
    { key: 'Zoom', effective: -0.54, negative: true },
  ], data, braton);
  assert.equal(faction.layout, '3_1');
  close(faction.stats[2].range.mid, 0.50625);
  assert.equal(faction.stats[2].grade, 'B');
});

test('overall score: wanted stats and a harmless negative score high, a harmful negative low', { skip }, () => {
  const { data, braton } = real();
  const good = gradeRiven(twoPlusOne(2.2274, 1.3365, -0.3563), data, braton);
  assert.equal(good.tier, 'great');
  assert.ok(good.reasons.includes('Harmless negative: Zoom'));
  assert.ok(good.reasons.includes('Wanted stats: Critical Chance, Multishot'));
  const bad = gradeRiven([
    { key: 'Zoom', effective: 0.4455 }, { key: 'Ammo Maximum', effective: 0.371 }, { key: 'Critical Chance', effective: -0.89, negative: true },
  ], data, braton);
  assert.equal(bad.tier, 'bad');
  assert.ok(bad.reasons.includes('Harmful negative: Critical Chance'));
  assert.ok(good.score > bad.score);
  for (const g of [good, bad]) assert.ok(g.score >= 0 && g.score <= 100);
  // The tiers cover every score.
  assert.equal(SCORE_WEIGHTS.tiers.at(-1).min, -Infinity);
});

test('rank: the values fit rank 8 (Show ranked), or the one rank they fit', { skip }, () => {
  const { data, braton } = real();
  assert.deepEqual(inferRivenRank(twoPlusOne(2.2274, 1.3365, -0.3563), data, braton).rank, 8);
  // The same mid rolls at rank 3: x 4/9.
  const r3 = inferRivenRank(twoPlusOne(2.2274 * 4 / 9, 1.3365 * 4 / 9, -0.3563 * 4 / 9), data, braton);
  assert.deepEqual(r3, { rank: 3, candidates: [3] });
  // Low rank 8 rolls are high rank 7 rolls too: both are candidates, 8 is the guess.
  const low = inferRivenRank(twoPlusOne(2.2274 * 0.95, 1.3365 * 0.95, -0.3563 * 0.95), data, braton);
  assert.deepEqual(low, { rank: 8, candidates: [7, 8] });
  // Out of rank 8's reach, the candidate nearest the mids.
  const r7 = inferRivenRank(twoPlusOne(2.2274 * 8 / 9, 1.3365 * 8 / 9, -0.3563 * 8 / 9), data, braton);
  assert.deepEqual(r7, { rank: 7, candidates: [7] });
  assert.deepEqual(inferRivenRank(twoPlusOne(9, 9, -9), data, braton), { rank: null, candidates: [] });
  assert.deepEqual(inferRivenRank([], data, braton), { rank: null, candidates: [] });
});

test('comparing two rolls: on the score, then the price', () => {
  const a = { grade: 'B+', score: 60, stats: [] };
  const b = { grade: 'A-', score: 72, stats: [] };
  assert.deepEqual(compareGraded(a, b, { priceA: 120, priceB: 300 }), {
    better: 'b', by: 'score', scoreDelta: 12, reasons: ['better stats (A- vs B+)', 'worth more (~300p vs ~120p)'],
  });
  assert.deepEqual(compareGraded(a, b, { priceA: 400, priceB: 150 }).reasons, ['better stats (A- vs B+)', 'worth less (~150p vs ~400p)']);
  assert.deepEqual(compareGraded(b, a).better, 'a');
  // Close scores: the price decides.
  const c = { grade: 'B+', score: 61, stats: [] };
  assert.deepEqual(compareGraded(a, c, { priceA: 300, priceB: 120 }), { better: 'a', by: 'price', scoreDelta: 1, reasons: ['similar stats (B+ vs B+)', 'worth more (~300p vs ~120p)'] });
  assert.deepEqual(compareGraded(a, c, { priceA: 120, priceB: 125 }).better, 'same');
  assert.deepEqual(compareGraded(a, c).reasons, ['similar stats (B+ vs B+)']);
  assert.ok(compareGraded(a, { ...b, stats: [{ outOfRange: true }] }).reasons.at(-1).includes('out of range'));
});
