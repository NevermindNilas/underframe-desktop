// Riven watch's wording and small decisions (docs/riven-watch-spec.md 1, 2.3): the status line, the rank in use, the
// grade chip's tone, the price block, the verdict and the history rows. Pure (no DOM, no store, no IPC), so the tab
// and riven-watch-flow.js say the same thing and node tests can check it. The grading and the market maths are
// src/shared/riven-grade.js and riven-market.js; this file only turns their results into words.
import * as RV from '../shared/rivens.js';
import { fmtInt } from './format.js';

export const APP_TABS = ['builds', 'riven-watch'];
/** The rank choices: 'auto' (inferred from the screen) or a fixed rank 0-8. */
export const RANK_CHOICES = ['auto', 0, 1, 2, 3, 4, 5, 6, 7, 8];
/** A price entry stays fresh this long before the same stats are looked up again (main caches 20 min too). */
export const PRICE_FRESH_MS = 20 * 60 * 1000;

/** A stored rank preference as 'auto' or a whole number 0-8 ('auto' for anything else). */
export function normalizeRankPref(v) {
  const n = typeof v === 'string' && /^\d$/.test(v) ? Number(v) : v;
  return Number.isInteger(n) && n >= 0 && n <= RV.RIVEN_MAX_RANK ? n : 'auto';
}

/**
 * The rank the cards are graded at: the user's fixed rank, else rank 8 when SHOW RANKED is ticked, else a rank every
 * card's stats fit (`inferred`: inferRivenRank results, one per card), else rank 8 by default.
 * Returns { rank, from: 'user'|'show-ranked'|'fit'|'default' }.
 */
export function chooseRank(pref, { showRanked = null, inferred = [] } = {}) {
  const fixed = normalizeRankPref(pref);
  if (fixed !== 'auto') return { rank: fixed, from: 'user' };
  if (showRanked === true) return { rank: RV.RIVEN_MAX_RANK, from: 'show-ranked' };
  const reads = inferred.filter(r => r && (r.rank != null || r.candidates?.length));
  if (reads.length) {
    // Both cards of a cycle are the same riven at the same rank: a rank both fit wins, rank 8 first.
    const sets = reads.map(r => new Set(r.candidates?.length ? r.candidates : [r.rank]));
    const common = [...sets[0]].filter(x => sets.every(s => s.has(x))).sort((a, b) => b - a);
    const guess = reads[0].rank;
    const rank = common.includes(RV.RIVEN_MAX_RANK) ? RV.RIVEN_MAX_RANK : common.includes(guess) ? guess : common[0] ?? guess;
    if (Number.isInteger(rank)) return { rank, from: 'fit' };
  }
  return { rank: RV.RIVEN_MAX_RANK, from: 'default' };
}

/** "rank 8, from Show ranked": where the rank in use came from, for the rank button and its tooltip. */
export function rankUsedText(used) {
  if (!used) return 'rank 8';
  const from = { user: 'chosen by you', 'show-ranked': 'from Show ranked', fit: 'the rank the values fit', default: 'by default' }[used.from] ?? '';
  return `rank ${used.rank}${from ? `, ${from}` : ''}`;
}

/** A riven as gradeRiven takes it: [{ key, effective, negative }] from its stored stats (the in-game values). */
export function rollStats(riven) {
  return (riven?.stats ?? []).map(s => {
    const effective = RV.effectiveValue(s, riven);
    return { key: s.name, effective, negative: effective < 0 };
  });
}

/**
 * The same riven at another rank: the values the card showed stay the same, the stored rolls change. Cards are read
 * as rank 8; a riven saved at its real rank scores correctly in the build and in the compare.
 */
export function rankedRiven(riven, rank) {
  if (!riven) return null;
  const r = normalizeRankPref(rank) === 'auto' ? RV.RIVEN_MAX_RANK : rank;
  const disposition = RV.rivenDisposition(riven);
  return {
    ...riven,
    rank: r,
    stats: riven.stats.map(s => ({ ...s, value: RV.toStored(RV.effectiveValue(s, riven), { disposition, rank: r }) })),
  };
}

/** "Critical Chance, Multishot, −Zoom": a riven's stats in a few words (history rows, announcements). */
export function statsSummary(riven) {
  return (riven?.stats ?? []).map(s => `${RV.effectiveValue(s, riven) < 0 ? '−' : ''}${RV.rivenStatLabel(s.name)}`).join(', ');
}

/** The chip tone of a grade letter: S top, A+ to A- good, B+ to B- middling, C+ to C- low, F bad, '?' unknown. */
export function gradeTone(letter) {
  const g = String(letter ?? '');
  if (g === 'S') return 'top';
  if (g.startsWith('A')) return 'good';
  if (g.startsWith('B')) return 'mid';
  if (g.startsWith('C')) return 'low';
  if (g === 'F') return 'bad';
  return 'unknown';
}

/** Spoken and tooltip words for a grade letter ("A minus"), since "A-" reads badly aloud. */
export function gradeWords(letter) {
  const g = String(letter ?? '?');
  if (g === '?') return 'no grade';
  return g.replace(/\+$/, ' plus').replace(/-$/, ' minus');
}

/** "14:02" in the user's clock format. */
export function clockText(at) {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

const SCREEN_WORDS = { 'cycle-result': 'cycle result', cycle: 'cycle screen', riven: 'riven card' };

/**
 * The status line: { text, tone: 'off'|'busy'|'ok'|'warning'|'error', action: null|'language'|'retry'|'start' }.
 * `rw` is store.rivenWatch.
 */
export function statusInfo(rw) {
  const err = rw?.error;
  if (err && ['no-ocr-language', 'ocr-unavailable'].includes(err.code)) {
    return { text: "OCR language missing: add English (United States) with its text recognition in Windows' language settings.", tone: 'error', action: 'language' };
  }
  if (rw?.imageBusy) return { text: 'Reading the screenshot…', tone: 'busy', action: null };
  if (!rw?.on) {
    if (rw?.status === 'error') return { text: `Paused after errors${err?.message ? `: ${err.message}` : ''}.`, tone: 'error', action: 'retry' };
    const shown = SCREEN_WORDS[rw?.frame?.screen];
    if (shown) return { text: `Off. Showing the last read (${shown}${rw.frameAt ? ` at ${clockText(rw.frameAt)}` : ''}).`, tone: 'off', action: null };
    return { text: 'Off. Turn it on, then cycle a riven in Warframe.', tone: 'off', action: null };
  }
  switch (rw.status) {
    case 'no-game': return { text: 'Waiting for Warframe: no game window yet. Checking every 3 seconds.', tone: 'warning', action: null };
    case 'minimised': return { text: 'Warframe is minimised. Bring it back to keep reading.', tone: 'warning', action: null };
    case 'reading': return { text: 'Reading…', tone: 'busy', action: null };
    case 'error': return { text: `Paused after errors${err?.message ? `: ${err.message}` : ''}.`, tone: 'error', action: 'retry' };
    default: break;
  }
  const screen = rw.frame?.screen;
  if (screen && SCREEN_WORDS[screen]) {
    const at = rw.frameAt ?? rw.lastReadAt;
    return { text: `Riven read: ${SCREEN_WORDS[screen]}${at ? ` at ${clockText(at)}` : ''}. Watching for the next change.`, tone: 'ok', action: null };
  }
  return { text: "Watching: open a riven's Cycle screen in Warframe.", tone: 'ok', action: null };
}

/** The price to compare and announce from a summary: the median ask, else the lowest. */
export const priceOf = summary => (summary?.count ? summary.median ?? summary.low ?? null : null);

/** "300p" (platinum). */
export const platText = n => (Number.isFinite(n) ? `${fmtInt(n)}p` : '—');

/**
 * What the price block says: { state: 'off'|'none'|'loading'|'done'|'empty'|'error'|'paused', text, detail }.
 * `entry` is the store's prices[queryKey] (or undefined), `query` the auction query (null when the riven can't be
 * priced), `catalog` the store's catalogue state.
 */
export function priceInfo({ pricesOn, entry, query, catalog }) {
  if (!pricesOn) return { state: 'off', text: 'Prices are off.', detail: null };
  if (catalog?.status === 'error' && !entry) return errorInfo(catalog.error);
  if (!query) {
    if (catalog?.status !== 'done') return { state: 'loading', text: 'Getting the warframe.market list…', detail: null };
    return { state: 'none', text: "warframe.market can't search these stats.", detail: null };
  }
  if (!entry || (entry.status === 'loading' && !entry.summary)) return { state: 'loading', text: 'Looking up prices…', detail: null };
  if (entry.status === 'error' && !entry.summary) return errorInfo(entry.error);
  const s = entry.summary;
  if (!s?.count) return { state: 'empty', text: 'No listings with these stats.', detail: 'Nobody sells this stat set right now: price it yourself.' };
  // 'similar': too few listings had exactly these stats, so rivens with an extra stat count too (see summarizeAuctions).
  const parts = [`${fmtInt(s.count)} ${s.count === 1 ? 'listing' : 'listings'}${s.match === 'similar' ? ' with these stats or more' : ''}`];
  const lowShown = Number.isFinite(s.low) && s.low !== priceOf(s);
  if (lowShown) parts.push(`lowest ${platText(s.low)}${s.lowOnline === s.low ? ' (seller online)' : ''}`);
  if (Number.isFinite(s.lowOnline) && !(lowShown && s.lowOnline === s.low)) parts.push(`${platText(s.lowOnline)} online`);
  const stale = entry.status === 'error' ? ` ${errorInfo(entry.error).text}` : '';
  return { state: 'done', text: `~ ${platText(priceOf(s))}`, detail: `${parts.join(', ')}${stale}` };
}

function errorInfo(error) {
  const code = error?.code;
  if (code === 'rate-limited') {
    const at = error.retryAt ? clockText(error.retryAt) : '';
    return { state: 'paused', text: `Prices paused${at ? `, retrying at ${at}` : ''}.`, detail: 'warframe.market asked us to slow down.' };
  }
  if (code === 'unavailable') return { state: 'error', text: "warframe.market's riven search isn't available.", detail: 'Prices are off for this session.' };
  if (code === 'offline') return { state: 'error', text: "Couldn't reach warframe.market.", detail: 'Check the connection, then refresh.' };
  return { state: 'error', text: "Couldn't get prices.", detail: error?.message ?? null };
}

/** "Asking prices…": the tooltip that says what the price block's numbers are. */
export const PRICE_NOTE = 'Asking prices on warframe.market for this weapon with the same positive stats and negative (when fewer than 3 sellers list exactly these, rivens with an extra stat count too): what sellers ask, not what rivens sold for. The big number is the median of the cheapest 8 asks with a buyout.';

/** The tooltip that says what the overall grade is. */
export const SCORE_NOTE = 'The letter is the average roll grade of the stats (S best, F worst). The score (0 to 100) is a heuristic, not a game number: each stat counts by how much it usually matters on a gun (critical stats, multishot and damage most), weighted by how high it rolled, plus or minus the negative (a harmless negative helps).';

/**
 * The verdict banner: { better: 'before'|'after'|'same', title, text, intent: 'success'|'info' } from compareGraded's
 * result (a = the current roll, b = the new roll).
 */
export function verdictInfo(cmp) {
  if (!cmp) return null;
  const why = sentenceOf(cmp.reasons ?? []);
  if (cmp.better === 'b') return { better: 'after', title: 'Keep the new roll.', text: why, intent: 'success' };
  if (cmp.better === 'a') return { better: 'before', title: 'Keep the current roll.', text: why, intent: 'success' };
  return { better: 'same', title: 'About the same: keep either.', text: why, intent: 'info' };
}

/** ["better stats (A- vs B+)", "worth more (~300p vs ~120p)"] -> "Better stats (A- vs B+) and worth more (~300p vs ~120p)." */
export function sentenceOf(clauses) {
  const list = clauses.filter(Boolean).map(c => String(c).replace(/[.;]\s*$/, ''));
  if (!list.length) return '';
  const text = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** "New roll: Braton, grade A-, about 300 platinum" (said once per new roll). */
export function newRollSentence({ family, grade, price }) {
  const parts = [`New roll: ${family || 'riven'}`];
  if (grade) parts.push(`grade ${grade}`);
  if (Number.isFinite(price)) parts.push(`about ${fmtInt(price)} platinum`);
  return parts.join(', ');
}

/** "This session: 7 cycles · about 9,150 kuva". */
export function sessionText(session) {
  const cycles = session?.cycles ?? 0;
  if (!cycles) return 'This session: no cycles yet.';
  return `This session: ${fmtInt(cycles)} ${cycles === 1 ? 'cycle' : 'cycles'} · about ${fmtInt(session.kuva ?? 0)} kuva`;
}

/** What happened to a roll in the history: kept, not kept, or still on screen. */
export function keptText(kept) {
  return kept === true ? 'Kept' : kept === false ? 'Not kept' : 'Undecided';
}

/** A string key that changes when what a frame shows changes (cards' signatures, the screen, the rank hints). */
export function frameKey(frame, signature) {
  if (!frame) return '';
  const cards = (frame.cards ?? []).map(c => `${c.side}:${c.riven ? signature(c.riven) : '-'}:${c.mr ?? ''}:${c.rerolls ?? ''}`);
  return [frame.screen, frame.weapon?.name ?? '', frame.showRanked, frame.cycleCost, ...cards].join('|');
}
