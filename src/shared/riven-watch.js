// Riven watch (docs/riven-watch-spec.md 2.1): what a frame of the game's riven Cycle screen shows (the screen, the
// weapon, one or two riven cards, the next cycle's kuva) and the session it adds up to (the old and the new roll,
// the roll history, cycles and kuva spent). Pure: it takes OCR results (lines with word boxes, in image pixels) and
// the game data.
//
// The Cycle screen (English client): before a cycle, one card, "LOCK TRAIT" and "CYCLE FOR <kuva> N"; after one, two
// cards side by side, an arrow, "CONFIRM", the "FITS IN" panel (the weapon) and "SHOW RANKED". The selected card is
// large and bright, the other small and dim, and either can be selected, so size never says which roll is new.
import { nameSimilarity, normalizeName, rivenWeaponFamily } from './build-recognition.js';
import { ocrRows, recognizeRivens } from './riven-recognition.js';
import { canTakeRiven, displayNumber, effectiveValue, rivenFamily } from './rivens.js';

// ---------- kuva ----------

/** Kuva per cycle of one riven: the 1st costs 900, the 10th and every later one 3500. */
export const KUVA_COSTS = Object.freeze([900, 1000, 1200, 1400, 1700, 2000, 2350, 2750, 3150, 3500]);

/** Kuva for cycle n (1-based; 3500 from the 10th), doubled when a trait is locked (not for a spliced trait). */
export function kuvaCost(n, { locked = false } = {}) {
  const i = Math.min(KUVA_COSTS.length, Math.max(1, Math.floor(Number(n) || 1))) - 1;
  return KUVA_COSTS[i] * (locked ? 2 : 1);
}

/** Every cost a button can show: the table, and the table doubled for a locked trait. */
const ALL_COSTS = [...new Set([...KUVA_COSTS, ...KUVA_COSTS.map(c => c * 2)])].sort((a, b) => a - b);

/** Characters OCR reads for a digit the kuva icon ran into. */
const DIGIT_LOOKALIKES = { l: '1', I: '1', i: '1', '|': '1', '!': '1', z: '2', Z: '2', S: '5', s: '5', B: '8', O: '0', o: '0', D: '0' };

/**
 * The nearest kuva cost to a read button text ("CYCLE FOR 1,400" -> 1400), or null. The kuva icon in front of the
 * number may be read as a letter in place of the first digit ("a,000" -> 1000, the cheapest cost ending so) or as an
 * extra digit ("81,400" -> 1400). Costs of a locked trait (doubled) count too.
 */
export function snapKuva(text) {
  const raw = String(text ?? '');
  const after = raw.replace(/^.*?\bf\s*[o0]\s*r\b/i, '');
  // "1,4OO": O for 0 next to digits.
  const s = after.replace(/[\dOo][\dOo,.]*/g, t => (/\d/.test(t) ? t.replace(/[Oo]/g, '0') : t));
  const m = s.match(/([^\d\s,.]?)\s?(\d{1,2})?[,.\s]?(\d{3})(?!\d)/);
  if (!m) return null;
  const [, lead, head = '', tail] = m;
  const full = Number(head + tail);
  if (ALL_COSTS.includes(full)) return full;
  if (head.length === 2 && ALL_COSTS.includes(Number(head[1] + tail))) return Number(head[1] + tail);
  if (!head && lead) {
    const digit = DIGIT_LOOKALIKES[lead];
    if (digit && ALL_COSTS.includes(Number(digit + tail))) return Number(digit + tail);
    const ending = ALL_COSTS.filter(c => c >= 1000 && String(c).endsWith(tail));
    if (ending.length) return ending[0];
  }
  const near = ALL_COSTS.reduce((best, c) => (Math.abs(c - full) < Math.abs(best - full) ? c : best), ALL_COSTS[0]);
  return Math.abs(near - full) <= near * 0.05 ? near : null;
}

// ---------- the screen ----------

/** The Cycle screens' own words, normalised (normalizeName folds "I" and "1" to "l" and "0" to "o"). */
const UI_WORDS = {
  confirm: 'conflrm',
  fitsIn: 'flts ln',
  showRanked: 'show ranked',
  cycleFor: 'cycle for',
  lockTrait: 'lock tralt',
  remainingKuva: 'remalnlng kuva',
  rivenSplicing: 'rlven spllclng',
  cancel: 'cancel',
};

/** Whether normalised text holds a UI word, allowing an OCR slip in one of seven letters or more ("SHOW RANKFD"). */
function hasWord(norm, word) {
  if (norm.includes(word)) return true;
  if (word.replace(/ /g, '').length < 7) return false;
  const want = word.split(' ').length;
  const got = norm.split(' ');
  for (let i = 0; i + want <= got.length; i++) {
    if (nameSimilarity(got.slice(i, i + want).join(' '), word) >= 0.8) return true;
  }
  return false;
}

/** A stat line's text: a number with a sign, "x" or a unit, then a word ("+152.3% Critical Chance", "x1.15 Damage to Grineer"). */
const STAT_TEXT = /(?:^|[^\w.])(?:[+\-−–—x×X]\s*\d{1,4}(?:[.,]\d{1,3})?\s*(?:%|[0oO°]\/[0oO°]|m\b|s\b)?|\d{1,4}(?:[.,]\d{1,3})?\s*(?:%|[0oO°]\/[0oO°]|m\b|s\b))\s*[A-Za-z]{3}/;

const textOf = l => (typeof l === 'string' ? l : String(l?.text ?? ''));

/** Which UI words a text holds: a Set of UI_WORDS keys. */
function uiWordsIn(text) {
  const norm = normalizeName(text);
  return new Set(Object.entries(UI_WORDS).filter(([, w]) => hasWord(norm, w)).map(([k]) => k));
}

/**
 * Which screen an OCR result shows, from its words (lines, rows or plain strings): 'cycle-result' (CONFIRM with a
 * stat line), 'cycle' (CYCLE FOR, LOCK TRAIT, Remaining Kuva or RIVEN SPLICING), 'riven' (stat lines but no such
 * words), 'none'.
 */
export function classifyScreen(lines) {
  const texts = (Array.isArray(lines) ? lines : []).map(textOf);
  const words = new Set(texts.flatMap(t => [...uiWordsIn(t)]));
  const stats = texts.filter(t => STAT_TEXT.test(t)).length;
  // FITS IN and SHOW RANKED are on both screens (measured on a real capture); only the result has CONFIRM.
  if (words.has('confirm') && stats > 0) return 'cycle-result';
  if (words.has('cycleFor') || words.has('lockTrait') || words.has('remainingKuva') || words.has('rivenSplicing')) return 'cycle';
  return stats > 0 ? 'riven' : 'none';
}

// ---------- the weapon ----------

const weaponCache = new WeakMap();

/** The data's weapons as names to match: [{ weapon, key, family }], riven-taking weapons first. */
function weaponIndex(data) {
  let list = data && weaponCache.get(data);
  if (!list) {
    list = (data?.weapons ?? []).filter(w => w?.name).map(w => ({
      weapon: w, key: normalizeName(w.name.replace(/\([^)]*\)/g, ' ')), family: normalizeName(rivenFamily(w.name)), rivens: canTakeRiven(w),
    })).sort((a, b) => Number(b.rivens) - Number(a.rivens) || a.weapon.name.length - b.weapon.name.length);
    if (data) weaponCache.set(data, list);
  }
  return list;
}

/** The weapon a name names ("BRATON", "Kuva Bramma"): by exact name, the riven family, then a close match. */
function weaponNamed(text, data) {
  const key = normalizeName(String(text ?? '').replace(/\([^)]*\)/g, ' '));
  if (key.replace(/ /g, '').length < 3) return null;
  const index = weaponIndex(data);
  const hit = index.find(w => w.key === key) ?? index.find(w => w.family === key);
  if (hit) return hit.weapon;
  let best = null;
  for (const w of index) {
    if (Math.abs(w.key.length - key.length) > 3) continue;
    const s = nameSimilarity(key, w.key);
    if (s >= 0.85 && (!best || s > best.s)) best = { s, weapon: w.weapon };
  }
  return best?.weapon ?? null;
}

// ---------- the cards ----------

const median = list => {
  const s = list.slice().sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : 0;
};

/** The pass a frame is read from: Riven watch's own 'riven' pass when there is one, else the screenshot's 'full'. */
function framePass(lines) {
  return lines.some(l => l?.pass === 'riven') ? 'riven' : 'full';
}

/**
 * Stat rows grouped into cards side by side: split where the gap between rows is wider than two text heights. The
 * two groups with the most stat rows are kept, left to right.
 */
function statClusters(statRows) {
  if (!statRows.length) return [];
  const sorted = statRows.slice().sort((a, b) => a.box.x - b.box.x);
  const h = median(statRows.map(r => r.h));
  const groups = [[sorted[0]]];
  let reach = sorted[0].box.x1;
  for (const r of sorted.slice(1)) {
    if (r.box.x - reach > h * 2) groups.push([r]); else groups[groups.length - 1].push(r);
    reach = Math.max(reach, r.box.x1);
  }
  return groups
    .map((rows, i) => ({ rows, i }))
    .sort((a, b) => b.rows.length - a.rows.length || a.i - b.i)
    .slice(0, 2)
    .sort((a, b) => a.i - b.i)
    .map(g => g.rows);
}

/** "MR 12" on a card's footer. */
const MR_RE = /\bm\s?r\s*[:.]?\s*(\d{1,2})\b/i;

/** The title, mastery rank and reroll count of a card from its rows. */
function cardDetails(rows, statRows) {
  const sorted = rows.slice().sort((a, b) => a.box.cy - b.box.cy);
  const first = statRows.reduce((m, r) => (r.box.y < m.box.y ? r : m), statRows[0]);
  const last = statRows.reduce((m, r) => (r.box.y1 > m.box.y1 ? r : m), statRows[0]);
  const h = median(statRows.map(r => r.h));
  // The title sits right above the stats, on one or two rows ("Spinnerex Para-" / "locticon").
  const title = sorted
    .filter(r => r.box.cy < first.box.y && first.box.y - r.box.y1 < h * 4 && !/\d/.test(r.text) && /[a-z]{3}/i.test(r.text))
    .map(r => r.text.trim())
    .join(' ')
    .replace(/-\s+/g, '-');
  const footer = sorted.filter(r => r.box.y > last.box.y1 && /\d/.test(r.text) && !STAT_TEXT.test(r.text)).map(r => r.text).join(' ');
  const mrHit = footer.match(MR_RE);
  const mr = mrHit ? Number(mrHit[1]) : null;
  const rest = mrHit ? footer.replace(mrHit[0], ' ') : footer;
  const reroll = rest.match(/(\d{1,4})(?!.*\d)/);
  return { title, mr: mr != null && mr <= 40 ? mr : null, rerolls: reroll ? Number(reroll[1]) : null };
}

/** Text after "SHOW RANKED" that reads as a ticked box, or as an empty one. */
const TICKED = /^[\s:]*(?:[☑✓✔✅☒⊠✗✘]|\[\s*[xXvV✓✔]\s*\]|[xXvV](?![a-z]))/;
const UNTICKED = /^[\s:]*(?:[☐□▢口]|\[\s*\]|[oO0D](?![a-z]))/;

/** Whether SHOW RANKED is ticked: true or false when its box was read, null when it wasn't (or isn't there). */
function showRankedOf(row, rows) {
  if (!row) return null;
  const idx = row.text.toLowerCase().search(/ranked|rank[e3]d|rankcd/);
  let rest = idx >= 0 ? row.text.slice(idx).replace(/^\S+/, '') : '';
  if (!rest.trim()) {
    // The box may be its own row, just right of the label.
    const box = rows.find(r => r !== row && Math.abs(r.box.cy - row.box.cy) < row.h && r.box.x > row.box.x1 && r.box.x - row.box.x1 < row.h * 4);
    rest = box?.text ?? '';
  }
  if (TICKED.test(rest)) return true;
  if (UNTICKED.test(rest)) return false;
  return null;
}

/**
 * Read a watch frame: { screen, weapon (data weapon or null), weaponFrom: 'fits-in'|'title'|'hint'|null,
 *   cards: [{ side: 'left'|'right'|'single', riven, stats (recognizeRivens' rows), unread, box, title, mr, rerolls,
 *   showRanked }], cycleCost: number|null, showRanked: boolean|null }.
 * The weapon comes from the FITS IN panel, else the cards' titles (rivenWeaponFamily), else `weaponHint`; both cards
 * of a cycle result are the same weapon. The Cycle screen's own text (CONFIRM, FITS IN, SHOW RANKED, CYCLE FOR, LOCK
 * TRAIT, the currency bar) is kept out of the cards, and each card is read on its own, so a large bright card next to
 * a small dim one reads as well as two of a size. Lines come from the 'riven' pass when there is one, else 'full'.
 * @param {object} ocr { width, height, lines: [{ text, pass, words: [{ text, x, y, w, h }] }] }
 */
export function readWatchFrame(ocr, data, { weaponHint = null } = {}) {
  const width = Number(ocr?.width) || 1920;
  const height = Number(ocr?.height) || 1080;
  const source = (ocr?.lines ?? []).filter(l => l && l.words?.length);
  const pass = framePass(source);
  const all = ocrRows(source.filter(l => (l.pass ?? 'full') === pass));
  const screen = classifyScreen(all);
  const empty = { screen, weapon: null, weaponFrom: null, cards: [], cycleCost: null, showRanked: null };
  if (screen === 'none') return empty;

  // The Cycle screen's own words, and the FITS IN panel under its label (the weapon's name and picture).
  const ui = all.map(r => ({ row: r, words: uiWordsIn(r.text) }));
  const find = key => ui.find(u => u.words.has(key))?.row ?? null;
  const fitsIn = find('fitsIn');
  const confirm = find('confirm');
  const inPanel = r => fitsIn && r.box.cx >= fitsIn.box.x - width * 0.03 && r.box.cy >= fitsIn.box.y - fitsIn.h;
  const chrome = new Set(ui.filter(u => u.words.size || inPanel(u.row)).map(u => u.row));
  const content = all.filter(r => !chrome.has(r));

  // Cards: stat rows side by side, each with the rows around it (title above, MR and rerolls below).
  const statRows = content.filter(r => STAT_TEXT.test(r.text));
  const clusters = statClusters(statRows);
  const taken = new Set();
  const cards = clusters.map((rows, i) => {
    const h = median(rows.map(r => r.h));
    const x0 = Math.min(...rows.map(r => r.box.x));
    const x1 = Math.max(...rows.map(r => r.box.x1));
    const y0 = Math.min(...rows.map(r => r.box.y));
    const y1 = Math.max(...rows.map(r => r.box.y1));
    const other = clusters[1 - i];
    const split = other ? (i === 0 ? (x1 + Math.min(...other.map(r => r.box.x))) / 2 : (Math.max(...other.map(r => r.box.x1)) + x0) / 2) : null;
    const left = i === 1 && split != null ? Math.max(split, x0 - h * 2) : x0 - h * 2;
    const right = i === 0 && split != null ? Math.min(split, x1 + h * 2) : x1 + h * 2;
    const mine = content.filter(r => !taken.has(r) && r.box.cx >= left && r.box.cx <= right && r.box.cy >= y0 - h * 6 && r.box.cy <= y1 + h * 5);
    mine.forEach(r => taken.add(r));
    return { rows: mine, statRows: rows, ...cardDetails(mine, rows) };
  });

  // The weapon: the FITS IN panel's name (nearest below the label), else a card's title, else the hint.
  let weapon = null;
  let weaponFrom = null;
  if (fitsIn) {
    const own = fitsIn.text.replace(/^.*?\bf\s*[il1|]\s*t\s*s\s+[il1|]\s*n\b/i, '');
    const below = all
      .filter(r => r !== fitsIn && r.box.cy > fitsIn.box.cy && Math.abs(r.box.cx - fitsIn.box.cx) < width * 0.12 && r.box.cy - fitsIn.box.cy < height * 0.3)
      .filter(r => !uiWordsIn(r.text).size)
      .sort((a, b) => a.box.cy - b.box.cy)
      .map(r => r.text);
    for (const text of [own, ...below]) {
      weapon = weaponNamed(text, data);
      if (weapon) { weaponFrom = 'fits-in'; break; }
    }
  }
  if (!weapon) {
    const keyed = (data?.weapons ?? []).filter(w => w?.name).map(w => ({ ...w, key: normalizeName(w.name) }));
    for (const c of cards) {
      const named = c.title ? rivenWeaponFamily(c.title, keyed) : null;
      if (named) {
        const { key, ...plain } = named.weapon;
        weapon = (data?.weapons ?? []).find(w => w.name === plain.name) ?? plain;
        weaponFrom = 'title';
        break;
      }
    }
  }
  if (!weapon && weaponHint) { weapon = weaponHint; weaponFrom = 'hint'; }

  const cycleRow = find('cycleFor');
  let cycleCost = null;
  if (cycleRow) {
    // The number may be its own row right of the label, past the kuva icon.
    const right = all.filter(r => r !== cycleRow && Math.abs(r.box.cy - cycleRow.box.cy) < cycleRow.h && r.box.x > cycleRow.box.x && r.box.x - cycleRow.box.x1 < cycleRow.h * 12);
    cycleCost = snapKuva([cycleRow, ...right.sort((a, b) => a.box.x - b.box.x)].map(r => r.text).join(' '));
  }
  const showRanked = showRankedOf(find('showRanked'), all);

  // A lone card on the cycle result is placed by where the two slots meet: right of CONFIRM's centre.
  const uiWidth = Math.min(width, (height * 16) / 9);
  const meet = confirm ? confirm.box.cx + uiWidth * 0.1 : width * 0.6;
  const out = cards.map((c, i) => {
    const lines = c.rows.map(r => ({ text: r.text, pass: 'full', words: r.words }));
    const read = recognizeRivens({ width, height, lines }, data, weapon);
    const r = read.find(x => x.riven) ?? read[0] ?? null;
    const box = r?.box ?? null;
    const side = cards.length === 2 ? (i === 0 ? 'left' : 'right')
      : screen === 'cycle-result' ? (median(c.statRows.map(s => s.box.cx)) < meet ? 'left' : 'right') : 'single';
    return {
      side, riven: r?.riven ?? null, stats: r?.riven ? r.stats : [], unread: r?.unread ?? [], box,
      title: c.title, mr: c.mr, rerolls: c.rerolls, showRanked,
    };
  });
  return { screen, weapon, weaponFrom, cards: out, cycleCost, showRanked };
}

// ---------- the session ----------

/**
 * A stable signature of a riven's stats: its family and each stat's key, sign and shown value (to 0.1, or 0.01 for
 * a "Damage vs." multiplier), sorted by key. '' for no riven.
 */
export function rivenSignature(riven) {
  const stats = shownStats(riven);
  if (!stats.length) return '';
  const parts = stats.map(s => {
    const step = String(s.name).startsWith('Damage vs.') ? 100 : 10;
    return `${s.name}${s.sign}${(Math.round(s.shown * step) / step).toFixed(step === 100 ? 2 : 1)}`;
  }).sort();
  return `${riven.family ?? ''}|${parts.join(',')}`;
}

/** A riven's stats as the card shows them: [{ name, sign: '+'|'-', shown (the shown number, unsigned) }]. */
function shownStats(riven) {
  const stats = Array.isArray(riven?.stats) ? riven.stats : [];
  return stats.map(s => ({
    name: String(s.name),
    sign: Number(s.value) < 0 ? '-' : '+',
    shown: Math.abs(displayNumber(s.name, s.unit, effectiveValue(s, riven))),
  }));
}

/** How far two reads of the same shown value may differ (OCR slips like 90.0 / 90.5): this share of it, or 0.15. */
const REREAD_SHARE = 0.015;
const REREAD_MIN = 0.15;

/**
 * Whether two riven reads are the same roll read twice, going by the stats only: the same family, and every stat
 * (key and sign) on both with values within OCR noise. One stat more or less on one read (a line missed) still
 * counts when at least two stats match. A genuine new roll almost never comes this close to the old one.
 */
export function sameRoll(a, b) {
  if (!a?.stats?.length || !b?.stats?.length) return false;
  if ((a.family ?? null) !== (b.family ?? null)) return false;
  const sa = shownStats(a);
  const sb = shownStats(b);
  const key = s => `${s.name}${s.sign}`;
  const byKey = new Map(sb.map(s => [key(s), s]));
  let common = 0;
  for (const s of sa) {
    const t = byKey.get(key(s));
    if (!t) continue;
    if (Math.abs(s.shown - t.shown) > Math.max(REREAD_MIN, REREAD_SHARE * Math.max(s.shown, t.shown))) return false;
    common++;
  }
  const missing = sa.length + sb.length - 2 * common;
  return missing === 0 || (missing === 1 && common >= 2);
}

/** Whether a card read matches a roll the session keeps: the same signature, or the same roll read a little differently. */
const matches = (card, roll) => Boolean(roll && card?.riven)
  && (rivenSignature(card.riven) === roll.signature || sameRoll(card.riven, roll.riven));

/** The longest roll history kept. */
const HISTORY_MAX = 200;

/**
 * Undo of "Clear" on the roll history: the session as it is now with the cleared rolls, cycles and kuva put back
 * under what came since. Rolls read after the clear keep their place on top and are numbered on from the cleared
 * ones; a roll in both (by id) is kept once, as it is now.
 */
export function restoreHistory(session, cleared) {
  const s = session ?? emptySession();
  const old = cleared ?? emptySession();
  const now = s.history ?? [];
  const ids = new Set(now.map(r => r.id));
  const since = now.map(r => (Number.isFinite(r.cycle) && !(old.history ?? []).some(o => o.id === r.id) ? { ...r, cycle: r.cycle + (old.cycles ?? 0) } : r));
  return {
    ...s,
    history: [...since, ...(old.history ?? []).filter(r => !ids.has(r.id))].slice(0, HISTORY_MAX),
    cycles: (s.cycles ?? 0) + (old.cycles ?? 0),
    kuva: (s.kuva ?? 0) + (old.kuva ?? 0),
  };
}

/** An empty session: no rolls seen. */
export const emptySession = () => ({ before: null, after: null, history: [], cycles: 0, kuva: 0, lastSingle: null, pending: null });

/** A card as the session keeps it. */
const rollOf = (card, frame, now) => ({
  at: now, riven: card.riven, signature: rivenSignature(card.riven), weapon: frame.weapon?.name ?? null, stats: card.stats ?? [],
  title: card.title ?? '', mr: card.mr ?? null, rerolls: card.rerolls ?? null,
});

/** The history with one roll's `kept` set (unchanged when there is nothing to set). */
const setKept = (history, id, kept) => (id == null || kept == null ? history : history.map(r => (r.id === id ? { ...r, kept } : r)));

/**
 * The session reducer: (session, frame, { now }) -> session. session = { before, after, history: [roll], cycles,
 * kuva, lastSingle, pending } where a roll is { id, at, riven, signature, weapon, kept: null|true|false, kuva,
 * kuvaFrom: 'read'|'rerolls'|'session', cycle }; `before`/`after` are the cards shown ({ at, riven, signature, weapon,
 * stats, title, mr, rerolls }), `pending` the id of the newest roll whose fate isn't known yet.
 * - Two cards (a cycle result): the card whose signature equals the last single card seen (or, without one since the
 *   last pair, the previous `after` or `before`) is `before`, the other `after`; else left is before. A new pair
 *   counts one cycle, adds the cycle's kuva (the read CYCLE FOR cost, else the table at the read reroll count, else
 *   at the session's count) and a roll to the history (newest first). The read CYCLE FOR cost and rerolls are only
 *   used when the old card is the single card read before. The same pair read a little differently (sameRoll, same
 *   reroll counts) is a re-read: the rolls are replaced in place and nothing is counted.
 * - One card ('cycle' or 'riven') after a pair: it matches `after`, so the new roll was kept, or `before`, so the old
 *   one was; a riven matching neither leaves `kept` unknown. It becomes `lastSingle` and `before`.
 * - A frame with nothing new (the same cards, nothing read) returns the same session object.
 */
export function advanceSession(session, frame, { now = Date.now() } = {}) {
  const s = session ?? emptySession();
  if (!frame || frame.screen === 'none') return s;
  const read = (frame.cards ?? []).filter(c => c?.riven);
  if (read.length === 2 && frame.screen !== 'cycle') return pairStep(s, frame, read, now);
  if (read.length === 1 && frame.screen !== 'cycle-result') return singleStep(s, frame, read[0], now);
  return s;
}

function pairStep(s, frame, [left, right], now) {
  const sigL = rivenSignature(left.riven);
  const sigR = rivenSignature(right.riven);
  // Two cards reading as one roll are not a cycle (a frame caught mid-animation): wait for a clean read.
  if (sigL === sigR || sameRoll(left.riven, right.riven)) return s;
  const pair = [s.before?.signature, s.after?.signature];
  if (s.before && s.after && ((sigL === pair[0] && sigR === pair[1]) || (sigL === pair[1] && sigR === pair[0]))) return s;
  const reread = rereadPair(s, frame, left, right);
  if (reread) return reread;
  // Which card is the old roll: the one seen before this cycle (an exact match first, then a close read).
  const refs = [s.pending == null ? s.lastSingle : null, s.after, s.before, s.lastSingle].filter(r => r?.signature);
  let [oldCard, newCard] = [left, right];
  pick: for (const same of [(sig, ref) => sig === ref.signature, (sig, ref, card) => sameRoll(card.riven, ref.riven)]) {
    for (const ref of refs) {
      const l = same(sigL, ref, left);
      const r = same(sigR, ref, right);
      if (l && !r) break pick;
      if (r && !l) { [oldCard, newCard] = [right, left]; break pick; }
    }
  }
  // The previous pair's fate, when no single card came between: the old card here is the roll that was kept.
  const kept = s.pending == null ? null : matches(oldCard, s.after) ? true : matches(oldCard, s.before) ? false : null;
  const cycle = s.cycles + 1;
  let kuva;
  let kuvaFrom;
  // The one-card screen read just before this cycle, when it showed this riven: its CYCLE FOR cost and rerolls.
  const fresh = s.pending == null && matches(oldCard, s.lastSingle) ? s.lastSingle : null;
  const n = fresh?.rerolls != null ? fresh.rerolls + 1 : newCard.rerolls ?? (oldCard.rerolls != null ? oldCard.rerolls + 1 : null);
  if (fresh?.cycleCost) { kuva = fresh.cycleCost; kuvaFrom = 'read'; } else if (n != null && n >= 1) { kuva = kuvaCost(n); kuvaFrom = 'rerolls'; } else { kuva = kuvaCost(cycle); kuvaFrom = 'session'; }
  const after = rollOf(newCard, frame, now);
  const roll = { id: `roll_${now}_${cycle}`, at: now, riven: after.riven, signature: after.signature, weapon: after.weapon, kept: null, kuva, kuvaFrom, cycle };
  return {
    ...s,
    before: rollOf(oldCard, frame, now),
    after,
    history: [roll, ...setKept(s.history, s.pending, kept)].slice(0, HISTORY_MAX),
    cycles: cycle,
    kuva: s.kuva + kuva,
    pending: roll.id,
  };
}

/**
 * The pair on screen read again a little differently (OCR noise, a stat line missed, or the selection moved and the
 * newly bright card reads better): each card matches one of `before`/`after` closely, with the same reroll count when
 * both reads have one. The rolls are replaced in place (the newest read wins) and no cycle is counted; null otherwise.
 */
function rereadPair(s, frame, left, right) {
  if (!s.before || !s.after) return null;
  const close = (card, roll) => matches(card, roll) && (card.rerolls == null || roll.rerolls == null || card.rerolls === roll.rerolls);
  const order = close(left, s.before) && close(right, s.after) ? [left, right]
    : close(right, s.before) && close(left, s.after) ? [right, left] : null;
  if (!order) return null;
  const [oldCard, newCard] = order;
  const before = { ...rollOf(oldCard, frame, s.before.at), weapon: s.before.weapon ?? frame.weapon?.name ?? null };
  const after = { ...rollOf(newCard, frame, s.after.at), weapon: s.after.weapon ?? frame.weapon?.name ?? null };
  const history = s.pending == null ? s.history
    : s.history.map(r => (r.id === s.pending ? { ...r, riven: after.riven, signature: after.signature } : r));
  return { ...s, before, after, history };
}

function singleStep(s, frame, card, now) {
  const sig = rivenSignature(card.riven);
  const cost = frame.cycleCost ?? null;
  const last = s.lastSingle;
  if (s.pending == null && !s.after && s.before?.signature === sig && last?.signature === sig
    && (cost == null || cost === last.cycleCost) && (card.rerolls == null || card.rerolls === last.rerolls)) return s;
  const kept = s.pending == null ? null : matches(card, s.after) ? true : matches(card, s.before) ? false : null;
  const same = matches(card, last);
  return {
    ...s,
    before: rollOf(card, frame, now),
    after: null,
    history: setKept(s.history, s.pending, kept),
    pending: null,
    lastSingle: {
      signature: sig, riven: card.riven, weapon: frame.weapon?.name ?? null, at: now,
      cycleCost: cost ?? (same ? last.cycleCost : null), rerolls: card.rerolls ?? (same ? last.rerolls : null),
    },
  };
}
