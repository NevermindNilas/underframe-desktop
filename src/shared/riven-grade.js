// Riven grades for Riven watch (docs/riven-watch-spec.md 2.1): each stat's roll against its range as a letter on
// 44bananas' nanabot scale (RivenLens uses the same one), and an overall score for the riven. Pure: it takes the stats
// as read (in-game values) and the game data.
//
// A stat's deviation is how far it sits from the middle of its roll range, d = (value / mid - 1) x 100, with the
// riven's real stat counts (2+0, 2+1, 3+0, 3+1). Every riven is graded at disposition 1.2: Hotfix 44.1.3 (2026-10-22)
// removed per-weapon dispositions, so warframe.market's and WFCD's values are stale.
import {
  RIVEN_DEFAULT_DISPOSITION, RIVEN_MAX_RANK, displayNumber, fromDisplayNumber, rivenStatCatalogue, rivenStatLabel, statRange,
} from './rivens.js';

/** The letter for a deviation, best first: the first step whose `min` the deviation reaches. */
export const GRADE_STEPS = Object.freeze([
  { grade: 'S', min: 9.5 }, { grade: 'A+', min: 7.5 }, { grade: 'A', min: 5.5 }, { grade: 'A-', min: 3.5 },
  { grade: 'B+', min: 1.5 }, { grade: 'B', min: -1.5 }, { grade: 'B-', min: -3.5 }, { grade: 'C+', min: -5.5 },
  { grade: 'C', min: -7.5 }, { grade: 'C-', min: -9.5 }, { grade: 'F', min: -Infinity },
].map(Object.freeze));

/** A deviation beyond this (either way) can't be a roll: a misread, the wrong rank or the wrong weapon. Grade '?'. */
export const OUT_OF_RANGE = 11.1;

/**
 * Negative stats that cost a build little or nothing, so a riven with one counts it in its favour. Tunable. Both
 * spellings of Finisher Damage are here: the melee table's key has no space.
 */
export const HARMLESS_NEGATIVES = new Set([
  'Zoom', 'Ammo Maximum', 'Recoil', 'Projectile Speed', 'ImpactDamage', 'PunctureDamage', 'Damage vs.Grineer',
  'Damage vs.Corpus', 'Damage vs.Infested', 'Magazine Reload While Holstered', 'Finisher Damage', 'FinisherDamage',
  'Combo Duration',
]);

/**
 * The overall score's weights (a heuristic, said so in the UI): how much each stat is wanted, for guns and for melee,
 * by level; the bonus for a harmless negative and the penalty for a harmful one (times the stat's own weight); and the
 * tier cut-offs over the 0-100 score. Stats not listed are 'low'.
 */
export const SCORE_WEIGHTS = Object.freeze({
  levels: Object.freeze({ high: 1, medium: 0.6, low: 0.25 }),
  gun: Object.freeze({
    high: Object.freeze(['Critical Chance', 'Critical Damage', 'Multishot', 'BaseDamage']),
    medium: Object.freeze([
      'Status Chance', 'Fire Rate/Attack Speed', 'HeatDamage', 'ColdDamage', 'ElectricityDamage', 'ToxinDamage',
      'Status Duration', 'Status Damage', 'Weak Point Damage', 'Weak Point Critical Chance', 'Punch Through',
    ]),
  }),
  melee: Object.freeze({
    high: Object.freeze(['Critical Chance', 'Critical Damage', 'Melee Damage', 'BaseDamage', 'Fire Rate/Attack Speed', 'Range', 'Status Chance']),
    medium: Object.freeze(['HeatDamage', 'ColdDamage', 'ElectricityDamage', 'ToxinDamage', 'Status Duration', 'Status Damage']),
  }),
  harmlessBonus: 0.15,
  harmfulPenalty: 0.6,
  tiers: Object.freeze([
    Object.freeze({ tier: 'great', min: 75 }), Object.freeze({ tier: 'good', min: 55 }),
    Object.freeze({ tier: 'ok', min: 35 }), Object.freeze({ tier: 'bad', min: -Infinity }),
  ]),
});

const isFactionStat = key => String(key).startsWith('Damage vs.');
const clamp01 = v => Math.min(1, Math.max(0, v));

/** 'S'..'F' for a deviation, or '?' when it is not a finite number or lies beyond OUT_OF_RANGE. */
export function gradeLetter(deviation) {
  if (typeof deviation !== 'number' || !Number.isFinite(deviation) || Math.abs(deviation) > OUT_OF_RANGE) return '?';
  return GRADE_STEPS.find(s => deviation >= s.min).grade;
}

/** How much a stat is wanted (SCORE_WEIGHTS), by the weapon's kind. */
export function statWeight(key, weapon) {
  const table = weapon?.type === 'Melee' ? SCORE_WEIGHTS.melee : SCORE_WEIGHTS.gun;
  const { levels } = SCORE_WEIGHTS;
  return table.high.includes(key) ? levels.high : table.medium.includes(key) ? levels.medium : levels.low;
}

/** The positive stats' mid multiplier for a layout ("2_1" -> 1.2375), from statRange at scale 1; null when invalid. */
const layoutMultiplier = (positives, negatives) => statRange({ base: 1 }, { positive: true, positives, negatives, disposition: 1, rank: RIVEN_MAX_RANK })?.mid ?? null;

/** The step between two numbers the game shows for a stat: x1.51 has two decimals, Initial Combo none, others one. */
const displayStep = key => (isFactionStat(key) ? 0.01 : key === 'Initial Combo' ? 1 : 0.1);

/** The graded deviation: for a negative, a smaller penalty is the better grade (nanabot), so the sign turns. */
function deviationOf(effective, range, negative) {
  const ratio = effective / range.mid;
  return (negative ? 1 - ratio : ratio - 1) * 100;
}

/** The effective values the shown number could stand for, given the game's rounding: [low, high]. */
function roundingSpan(key, unit, effective) {
  const shown = displayNumber(key, unit, effective);
  const half = displayStep(key) / 2;
  const a = fromDisplayNumber(key, unit, shown - half);
  const b = fromDisplayNumber(key, unit, shown + half);
  return [Math.min(a, b), Math.max(a, b)];
}

/**
 * Grade one riven. `stats`: [{ key, effective, negative }] (effective = the in-game value as a fraction, as
 * recognizeRivens gives it; recoil and "Damage vs." already turned back).
 * Each stat: { key, label, effective, negative, harmless, deviation (graded: higher is better, also for a negative),
 * grade, quality (0..1 within the roll range, 1 = best; for a negative 1 = the smallest penalty), range: { min, mid,
 * max } (effective units) or null, outOfRange, boundary (the display rounding could put it in another grade) }.
 * The overall `grade` is the letter of the mean deviation of the stats that have one; `score` (0-100) weighs each
 * positive by how much it is wanted (SCORE_WEIGHTS) and its roll quality (0.9 + 0.2 x quality), times the layout's
 * strength, plus a bonus for a harmless negative or a penalty for a harmful one; `tier` comes from the score.
 * @returns {{ rank, disposition, layout: string, stats: object[], score: number, grade: string, tier: string, reasons: string[] }}
 */
export function gradeRiven(stats, data, weapon, { rank = RIVEN_MAX_RANK, disposition = RIVEN_DEFAULT_DISPOSITION } = {}) {
  const list = (Array.isArray(stats) ? stats : []).filter(s => s && s.key && Number.isFinite(Number(s.effective)));
  const catalogue = new Map(rivenStatCatalogue(data, weapon).map(e => [e.key, e]));
  const positives = list.filter(s => !s.negative).length;
  const negatives = list.length - positives;
  const graded = list.map(s => {
    const key = s.key;
    const negative = Boolean(s.negative);
    const effective = Number(s.effective);
    const entry = catalogue.get(key);
    const range = entry ? statRange(entry, { positive: !negative, positives, negatives, disposition, rank }) : null;
    const base = { key, label: entry?.label ?? rivenStatLabel(key), effective, negative, harmless: negative && HARMLESS_NEGATIVES.has(key) };
    if (!range || !range.mid) return { ...base, deviation: null, grade: '?', quality: null, range: null, outOfRange: true, boundary: false };
    const deviation = deviationOf(effective, range, negative);
    const grade = gradeLetter(deviation);
    const boundary = roundingSpan(key, entry.unit, effective).some(v => gradeLetter(deviationOf(v, range, negative)) !== grade);
    return {
      ...base, deviation, grade, quality: clamp01((deviation + 10) / 20), range: { min: range.min, mid: range.mid, max: range.max },
      outOfRange: grade === '?', boundary,
    };
  });
  const fit = graded.filter(s => !s.outOfRange);
  const mean = fit.length ? fit.reduce((n, s) => n + s.deviation, 0) / fit.length : null;
  const score = scoreOf(graded, weapon, positives, negatives);
  return {
    rank,
    disposition,
    layout: `${positives}_${negatives}`,
    stats: graded,
    score,
    grade: mean == null ? '?' : gradeLetter(mean),
    tier: SCORE_WEIGHTS.tiers.find(t => score >= t.min).tier,
    reasons: reasonsOf(graded, weapon),
  };
}

/** The 0-100 score of graded stats (see gradeRiven); a stat without a range counts at a mid roll. */
function scoreOf(graded, weapon, positives, negatives) {
  const { levels, harmlessBonus, harmfulPenalty } = SCORE_WEIGHTS;
  const mult = layoutMultiplier(positives, negatives) ?? 1;
  let raw = 0;
  for (const s of graded) {
    const q = s.quality ?? 0.5;
    const w = statWeight(s.key, weapon);
    if (!s.negative) raw += w * (0.9 + 0.2 * q) * mult;
    else raw += s.harmless ? harmlessBonus : -harmfulPenalty * w * (1.1 - 0.2 * q);
  }
  // The best riven there is: three high stats at the top of a 3+1 roll with a harmless negative.
  const ideal = 3 * levels.high * 1.1 * layoutMultiplier(3, 1) + harmlessBonus;
  return Math.round(Math.min(100, Math.max(0, (100 * raw) / ideal)));
}

/** Plain reasons behind a grade: the wanted stats, the negative, the best roll, stats out of range. */
function reasonsOf(graded, weapon) {
  const out = [];
  const wanted = graded.filter(s => !s.negative && statWeight(s.key, weapon) === SCORE_WEIGHTS.levels.high).map(s => s.label);
  if (wanted.length) out.push(`Wanted stats: ${wanted.join(', ')}`);
  const neg = graded.find(s => s.negative);
  if (!neg) out.push('No negative');
  else out.push(neg.harmless ? `Harmless negative: ${neg.label}` : `Harmful negative: ${neg.label}`);
  const best = graded.filter(s => !s.outOfRange && (s.grade === 'S' || s.grade === 'A+')).map(s => `${s.label} (${s.grade})`);
  if (best.length) out.push(`Top rolls: ${best.join(', ')}`);
  const odd = graded.filter(s => s.outOfRange).map(s => s.label);
  if (odd.length) out.push(`Out of range (check the rank and the weapon): ${odd.join(', ')}`);
  return out;
}

/**
 * Ranks 0-8 at which every stat fits its roll range (widened by the display rounding): { rank, candidates: [r] }.
 * The best guess is 8 when it fits (Show ranked, the usual case), else the candidate whose stats sit nearest their
 * mids; null when nothing fits or no stat has a range.
 */
export function inferRivenRank(stats, data, weapon, { disposition = RIVEN_DEFAULT_DISPOSITION } = {}) {
  const list = (Array.isArray(stats) ? stats : []).filter(s => s && s.key && Number.isFinite(Number(s.effective)));
  const catalogue = new Map(rivenStatCatalogue(data, weapon).map(e => [e.key, e]));
  const positives = list.filter(s => !s.negative).length;
  const negatives = list.length - positives;
  const known = list.filter(s => catalogue.has(s.key));
  if (!known.length || layoutMultiplier(positives, negatives) == null) return { rank: null, candidates: [] };
  const candidates = [];
  let best = null;
  for (let rank = 0; rank <= RIVEN_MAX_RANK; rank++) {
    let off = 0;
    const fits = known.every(s => {
      const entry = catalogue.get(s.key);
      const range = statRange(entry, { positive: !s.negative, positives, negatives, disposition, rank });
      if (!range) return false;
      const [lo, hi] = roundingSpan(s.key, entry.unit, Number(s.effective));
      off += Math.abs(deviationOf(Number(s.effective), range, Boolean(s.negative)));
      return hi >= range.min - 1e-9 && lo <= range.max + 1e-9;
    });
    if (!fits) continue;
    candidates.push(rank);
    if (!best || off < best.off) best = { rank, off };
  }
  return { rank: candidates.includes(RIVEN_MAX_RANK) ? RIVEN_MAX_RANK : (best?.rank ?? null), candidates };
}

/** Scores closer than this are "similar stats", and the price decides. */
const SCORE_MARGIN = 3;
/** Prices closer than this share (of the lower one), or 10 platinum, are "similar". */
const PRICE_MARGIN = 0.15;

const plat = p => `~${Math.round(p)}p`;

/**
 * Compare two graded rivens (gradeRiven results): on the overall score, then on the price when the scores are
 * close. `scoreDelta` is b's score minus a's; `by` says what decided ('score', 'price' or null for 'same');
 * `reasons` are short clauses ("better stats (A- vs B+)", "worth more (~300p vs ~120p)") about the better one, or
 * about b when they are the same. Prices are asking prices in platinum, optional.
 * @returns {{ better: 'a'|'b'|'same', by: 'score'|'price'|null, scoreDelta: number, reasons: string[] }}
 */
export function compareGraded(a, b, { priceA = null, priceB = null } = {}) {
  const scoreDelta = (b?.score ?? 0) - (a?.score ?? 0);
  const pa = Number.isFinite(priceA) && priceA > 0 ? priceA : null;
  const pb = Number.isFinite(priceB) && priceB > 0 ? priceB : null;
  let priceSide = null;
  if (pa != null && pb != null && Math.abs(pb - pa) >= Math.max(10, PRICE_MARGIN * Math.min(pa, pb))) priceSide = pb > pa ? 'b' : 'a';
  let better = 'same';
  let by = null;
  if (Math.abs(scoreDelta) >= SCORE_MARGIN) { better = scoreDelta > 0 ? 'b' : 'a'; by = 'score'; } else if (priceSide) { better = priceSide; by = 'price'; }
  const [win, lose, pw, pl] = better === 'a' ? [a, b, pa, pb] : [b, a, pb, pa];
  const reasons = [];
  if (by === 'score') reasons.push(`better stats (${win?.grade ?? '?'} vs ${lose?.grade ?? '?'})`);
  else reasons.push(`similar stats (${win?.grade ?? '?'} vs ${lose?.grade ?? '?'})`);
  if (pw != null && pl != null) {
    if (!priceSide) reasons.push(`similar price (${plat(pw)} vs ${plat(pl)})`);
    else if (better !== 'same' && priceSide === better) reasons.push(`worth more (${plat(pw)} vs ${plat(pl)})`);
    else reasons.push(`worth less (${plat(pw)} vs ${plat(pl)})`);
  }
  if ([a, b].some(g => g?.stats?.some(s => s.outOfRange))) reasons.push('some stats are out of range: check the rank');
  return { better, by, scoreDelta, reasons };
}
