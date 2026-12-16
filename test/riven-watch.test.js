// Riven watch (src/shared/riven-watch.js, docs/riven-watch-spec.md 2.1): kuva costs, the screen a frame shows, reading
// a frame's cards and weapon, and the session over a sequence of frames. The frames are hand-made OCR laid out as the
// game's 1920x1080 Cycle screen (positions from docs research: the selected card large at x 0.42-0.59, the other small
// and dim at x 0.62-0.76, CONFIRM centred under them, FITS IN and the weapon's name on the right, SHOW RANKED below
// it, the currency bar on top). Skips the card reading without the private core data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  KUVA_COSTS, advanceSession, classifyScreen, emptySession, kuvaCost, readWatchFrame, restoreHistory, rivenSignature, sameRoll, snapKuva,
} from '../src/shared/riven-watch.js';
import { rivenLines } from '../src/shared/rivens.js';

const coreDir = fileURLToPath(new URL('../core/', import.meta.url));
const skip = existsSync(coreDir + 'data/data.json') ? false : 'core submodule not checked out';

let cached = null;
function real() {
  if (!cached) {
    const data = JSON.parse(readFileSync(coreDir + 'data/data.json', 'utf8'));
    cached = { data, weapon: name => data.weapons.find(w => w.name === name) };
  }
  return cached;
}

const W = 1920;
const H = 1080;

/** One OCR line of words centred at (fx, fy) of the frame, `h` px tall, about 0.55 h per character. */
function line(text, fx, fy, h = 18, pass = 'riven') {
  const cw = h * 0.55;
  const gap = h * 0.35;
  const words = text.split(' ');
  const total = words.reduce((n, w) => n + w.length * cw, 0) + gap * (words.length - 1);
  let at = fx * W - total / 2;
  return {
    text,
    pass,
    words: words.map(w => {
      const word = { text: w, x: Math.round(at), y: Math.round(fy * H - h / 2), w: Math.round(w.length * cw), h };
      at += w.length * cw + gap;
      return word;
    }),
  };
}

const ocr = lines => ({ width: W, height: H, lines });

/** The game's chrome around every Cycle screen: the header and the currency bar (credits, platinum, kuva, endo). */
const chrome = () => [
  line('INVENTORY / MODS', 0.2, 0.065, 22),
  line('12,345,678', 0.74, 0.06, 16), line('1,234', 0.8, 0.06, 16), line('458,906', 0.86, 0.06, 16), line('91,000', 0.92, 0.06, 16),
];

/** A large, bright (selected) card in the left slot. */
const largeLeft = (title, stats, { mr = 12, rerolls = 3 } = {}) => [
  line('18', 0.575, 0.45, 20),
  line(title, 0.505, 0.665, 22),
  ...stats.map((s, i) => line(s, 0.505, 0.7 + i * 0.022, 18)),
  line(`MR ${mr}`, 0.45, 0.705 + stats.length * 0.022 + 0.02, 16),
  line(`O ${rerolls}`, 0.56, 0.705 + stats.length * 0.022 + 0.02, 16),
];

/** A small, dim card in the right slot. */
const smallRight = (title, stats, { mr = 12, rerolls = 3 } = {}) => [
  line('18', 0.745, 0.48, 14),
  line(title, 0.69, 0.645, 15),
  ...stats.map((s, i) => line(s, 0.69, 0.668 + i * 0.018, 13)),
  line(`MR ${mr}`, 0.645, 0.672 + stats.length * 0.018 + 0.02, 12),
  line(`O ${rerolls}`, 0.735, 0.672 + stats.length * 0.018 + 0.02, 12),
];

/** A small, dim card in the left slot and a large one in the right: the other way round. */
const smallLeft = (title, stats, opts = {}) => smallRight(title, stats, opts).map(l => shift(l, -0.27));
const largeRight = (title, stats, opts = {}) => largeLeft(title, stats, opts).map(l => shift(l, 0.19));
const shift = (l, dx) => ({ ...l, words: l.words.map(w => ({ ...w, x: Math.round(w.x + dx * W) })) });

const OLD = ['+222.7% Critical Chance', '+128.3% Multishot', '-39.0% Zoom'];
const NEW = ['+243.9% Critical Chance', '+147.0% Multishot', '-32.1% Zoom'];
const OTHER = ['+210.4% Critical Chance', '+125.0% Multishot', '-35.5% Zoom'];

/** The cycle result: old roll selected (large, left), new roll dim (right). */
const resultFrame = ({ left = largeLeft('Braton Critatox', OLD), right = smallRight('Braton Acritis', NEW), fitsIn = 'BRATON', ranked = 'SHOW RANKED ☑' } = {}) => ocr([
  ...chrome(),
  ...left,
  ...right,
  line('›', 0.595, 0.615, 20),
  line('CONFIRM', 0.5, 0.89, 24),
  line('FITS IN', 0.9, 0.68, 16),
  ...(fitsIn ? [line(fitsIn, 0.9, 0.86, 18)] : []),
  ...(ranked ? [line(ranked, 0.89, 0.932, 16)] : []),
]);

/** The Cycle screen before cycling: one card, LOCK TRAIT and CYCLE FOR <kuva> N. */
const cycleFrame = (title, stats, cost = 'a,400', opts = {}) => ocr([
  ...chrome(),
  line('18', 0.57, 0.42, 20),
  line(title, 0.5, 0.645, 22),
  ...stats.map((s, i) => line(s, 0.5, 0.68 + i * 0.022, 18)),
  line(`MR ${opts.mr ?? 12}`, 0.445, 0.685 + stats.length * 0.022 + 0.02, 16),
  line(`O ${opts.rerolls ?? 3}`, 0.555, 0.685 + stats.length * 0.022 + 0.02, 16),
  line('LOCK TRAIT', 0.4, 0.89, 22),
  line(`CYCLE FOR ${cost}`, 0.6, 0.89, 22),
]);

// ---------- kuva ----------

test('kuva per cycle: the table, 3500 from the 10th, doubled with a locked trait', () => {
  assert.deepEqual(KUVA_COSTS, [900, 1000, 1200, 1400, 1700, 2000, 2350, 2750, 3150, 3500]);
  assert.equal(kuvaCost(1), 900);
  assert.equal(kuvaCost(4), 1400);
  assert.equal(kuvaCost(10), 3500);
  assert.equal(kuvaCost(57), 3500);
  assert.equal(kuvaCost(4, { locked: true }), 2800);
  assert.equal(kuvaCost(0), 900, 'a bad count reads as the first cycle');
});

test('CYCLE FOR snaps to the table, the kuva icon read as a letter or a digit', () => {
  assert.equal(snapKuva('CYCLE FOR 1,400'), 1400);
  assert.equal(snapKuva('CYCLE FOR a,000'), 1000, 'the icon in place of the first digit: the cheapest cost ending so');
  assert.equal(snapKuva('CYCLE FOR a,700'), 1700);
  assert.equal(snapKuva('CYCLE FOR l,200'), 1200, 'a look-alike for 1');
  assert.equal(snapKuva('CYCLE FOR 81,400'), 1400, 'the icon read as an extra digit');
  assert.equal(snapKuva('CYCLE F0R @ 3,5OO'), 3500);
  assert.equal(snapKuva('CYCLE FOR 900'), 900);
  assert.equal(snapKuva('CYCLE FOR 2,800'), 2800, 'a locked trait doubles 1400');
  assert.equal(snapKuva('CYCLE FOR 1,410'), 1400, 'near a cost');
  assert.equal(snapKuva('CYCLE FOR'), null);
  assert.equal(snapKuva('CYCLE FOR 12,345'), null);
});

// ---------- the screen ----------

test('the screen from its words: cycle result, cycle, a riven card, nothing', () => {
  assert.equal(classifyScreen(resultFrame().lines), 'cycle-result');
  assert.equal(classifyScreen(['C0NFIRM', '+120.1% Critical Chance']), 'cycle-result', 'OCR slips fold');
  // SHOW RANKED and FITS IN are on the cycle screen too (a real capture): they don't make a result.
  assert.equal(classifyScreen(['SHOW RANKFD', 'FITS IN', '+120.1% Critical Chance']), 'riven');
  assert.equal(classifyScreen(['SHOW RANKED', 'Remaining Kuva: 9,447', '+120.1% Critical Chance']), 'cycle');
  assert.equal(classifyScreen(['RIVEN SPLICING CLOSE', '+120.1% Critical Chance']), 'cycle');
  assert.equal(classifyScreen(cycleFrame('Braton Critatox', OLD).lines), 'cycle');
  assert.equal(classifyScreen(['Braton Critatox', '+152.3% Critical Chance', '-41.6% Zoom']), 'riven');
  assert.equal(classifyScreen(['CONFIRM']), 'none', 'CONFIRM alone is some other dialog');
  assert.equal(classifyScreen(['INVENTORY / MODS', '458,906', 'MR 12']), 'none');
  assert.equal(classifyScreen(null), 'none');
});

// ---------- reading a frame ----------

test('cycle result: two cards of different sizes, the weapon from FITS IN, the chrome left out', { skip }, () => {
  const { data } = real();
  const f = readWatchFrame(resultFrame(), data);
  assert.equal(f.screen, 'cycle-result');
  assert.equal(f.weapon?.name, 'Braton');
  assert.equal(f.weaponFrom, 'fits-in');
  assert.equal(f.showRanked, true);
  assert.equal(f.cycleCost, null);
  assert.equal(f.cards.length, 2);
  const [left, right] = f.cards;
  assert.equal(left.side, 'left');
  assert.equal(right.side, 'right');
  assert.deepEqual(rivenLines(left.riven), ['+222.7% Critical Chance', '+128.3% Multishot', '−39.0% Zoom']);
  assert.deepEqual(rivenLines(right.riven), ['+243.9% Critical Chance', '+147.0% Multishot', '−32.1% Zoom']);
  assert.equal(left.riven.family, 'Braton');
  assert.equal(right.riven.family, 'Braton', 'both cards are the same weapon');
  assert.deepEqual(left.stats.map(s => s.negative), [false, false, true]);
  assert.equal(left.title, 'Braton Critatox');
  assert.equal(right.title, 'Braton Acritis');
  assert.deepEqual([left.mr, left.rerolls, right.mr, right.rerolls], [12, 3, 12, 3]);
  assert.deepEqual(left.unread, []);
  assert.deepEqual(right.unread, []);
  assert.equal(right.showRanked, true);
  assert.ok(left.box.x1 < right.box.x, 'each card keeps to its own side');
});

test('the selection can be either side: a dim card left and a large one right read the same', { skip }, () => {
  const { data } = real();
  const f = readWatchFrame(resultFrame({ left: smallLeft('Braton Critatox', OLD), right: largeRight('Braton Acritis', NEW) }), data);
  assert.equal(f.cards.length, 2);
  assert.deepEqual(rivenLines(f.cards[0].riven), ['+222.7% Critical Chance', '+128.3% Multishot', '−39.0% Zoom']);
  assert.deepEqual(rivenLines(f.cards[1].riven), ['+243.9% Critical Chance', '+147.0% Multishot', '−32.1% Zoom']);
});

test('the weapon: FITS IN first, else the card titles, else the hint, else none', { skip }, () => {
  const { data, weapon } = real();
  // No FITS IN name read: the titles name the family.
  const byTitle = readWatchFrame(resultFrame({ fitsIn: null }), data);
  assert.equal(byTitle.weapon?.name, 'Braton');
  assert.equal(byTitle.weaponFrom, 'title');
  // FITS IN wins over a hint.
  assert.equal(readWatchFrame(resultFrame(), data, { weaponHint: weapon('Lanka') }).weapon.name, 'Braton');
  // Neither: the hint.
  const untitled = resultFrame({ fitsIn: null, left: largeLeft('', OLD).filter(l => l.text), right: smallRight('', NEW).filter(l => l.text) });
  const hinted = readWatchFrame(untitled, data, { weaponHint: weapon('Braton Prime') });
  assert.equal(hinted.weaponFrom, 'hint');
  assert.equal(hinted.cards[0].riven.family, 'Braton');
  // Nothing: no weapon, so no riven can be read.
  const none = readWatchFrame(untitled, data);
  assert.equal(none.weapon, null);
  assert.equal(none.weaponFrom, null);
  assert.ok(none.cards.every(c => c.riven === null));
});

test('the cycle screen: one card, the next cost from CYCLE FOR, the weapon from the title', { skip }, () => {
  const { data } = real();
  const f = readWatchFrame(cycleFrame('Braton Critatox', OLD, '1,400', { rerolls: 3 }), data);
  assert.equal(f.screen, 'cycle');
  assert.equal(f.cycleCost, 1400);
  assert.equal(f.weaponFrom, 'title');
  assert.equal(f.cards.length, 1);
  assert.equal(f.cards[0].side, 'single');
  assert.equal(f.cards[0].rerolls, 3);
  assert.deepEqual(rivenLines(f.cards[0].riven), ['+222.7% Critical Chance', '+128.3% Multishot', '−39.0% Zoom']);
  assert.equal(f.showRanked, null);
  // The kuva icon read into the number.
  assert.equal(readWatchFrame(cycleFrame('Braton Critatox', OLD, 'a,000'), data).cycleCost, 1000);
});

test('a screenshot read with the full pass, and OCR slips on the stat lines', { skip }, () => {
  const { data } = real();
  const full = resultFrame();
  full.lines = full.lines.map(l => ({ ...l, pass: 'full' }));
  assert.equal(readWatchFrame(full, data).cards.length, 2);
  // "%" as "0/0", a lock icon before a locked trait, a split number.
  const slips = resultFrame({ left: largeLeft('Braton Critatox', ['@ +222.70/0 Critical Chance', '+1 28.3% Multishot', '-39.0% Zoom']) });
  assert.deepEqual(rivenLines(readWatchFrame(slips, data).cards[0].riven), ['+222.7% Critical Chance', '+128.3% Multishot', '−39.0% Zoom']);
  // A lone card on the result screen (the dim one lost) is placed by its slot.
  const lone = readWatchFrame(resultFrame({ right: [] }), data);
  assert.equal(lone.cards.length, 1);
  assert.equal(lone.cards[0].side, 'left');
  const loneRight = readWatchFrame(resultFrame({ left: [] }), data);
  assert.equal(loneRight.cards[0].side, 'right');
  // Nothing on screen.
  assert.deepEqual(readWatchFrame(ocr(chrome()), data).cards, []);
  assert.equal(readWatchFrame(null, data).screen, 'none');
});

test('SHOW RANKED: ticked, empty or not read', { skip }, () => {
  const { data } = real();
  assert.equal(readWatchFrame(resultFrame({ ranked: 'SHOW RANKED ☐' }), data).showRanked, false);
  assert.equal(readWatchFrame(resultFrame({ ranked: 'SHOW RANKED' }), data).showRanked, null);
  assert.equal(readWatchFrame(resultFrame({ ranked: null }), data).showRanked, null);
});

// ---------- the session ----------

test('signature: family, keys, signs and shown values; stable across float noise', () => {
  const riven = { family: 'Braton', disposition: 1.2, rank: 8, stats: [{ name: 'Zoom', value: -0.39 / 1.2, unit: '%' }, { name: 'Critical Chance', value: 2.227 / 1.2, unit: '%' }] };
  assert.equal(rivenSignature(riven), 'Braton|Critical Chance+222.7,Zoom-39.0');
  const noisy = { ...riven, stats: riven.stats.map(s => ({ ...s, value: s.value * (1 + 1e-9) })) };
  assert.equal(rivenSignature(noisy), rivenSignature(riven));
  assert.equal(rivenSignature(null), '');
});

test('a session over a sequence of frames: cycles, kuva, old and new, what was kept', { skip }, () => {
  const { data } = real();
  const read = o => readWatchFrame(o, data);
  let s = emptySession();
  assert.equal(advanceSession(s, read(ocr(chrome())), { now: 1 }), s, 'nothing read changes nothing');

  // Before cycling: the current roll, and the next cycle's cost.
  s = advanceSession(s, read(cycleFrame('Braton Critatox', OLD, '1,400', { rerolls: 3 })), { now: 10 });
  assert.equal(s.cycles, 0);
  assert.deepEqual(rivenLines(s.before.riven), ['+222.7% Critical Chance', '+128.3% Multishot', '−39.0% Zoom']);
  assert.equal(s.after, null);
  assert.equal(s.lastSingle.cycleCost, 1400);

  // The result, with the new roll selected on the left: memory says which is old.
  const swapped = read(resultFrame({ left: largeLeft('Braton Acritis', NEW, { rerolls: 4 }), right: smallRight('Braton Critatox', OLD, { rerolls: 4 }) }));
  s = advanceSession(s, swapped, { now: 20 });
  assert.equal(s.cycles, 1);
  assert.equal(s.kuva, 1400);
  assert.deepEqual(rivenLines(s.before.riven), ['+222.7% Critical Chance', '+128.3% Multishot', '−39.0% Zoom']);
  assert.deepEqual(rivenLines(s.after.riven), ['+243.9% Critical Chance', '+147.0% Multishot', '−32.1% Zoom']);
  assert.equal(s.history.length, 1);
  assert.deepEqual([s.history[0].kept, s.history[0].kuva, s.history[0].kuvaFrom, s.history[0].weapon], [null, 1400, 'read', 'Braton']);
  assert.equal(s.pending, s.history[0].id);

  // The same screen again, even with the selection moved: nothing changes.
  const same = advanceSession(s, read(resultFrame({ right: smallRight('Braton Acritis', NEW, { rerolls: 4 }), left: largeLeft('Braton Critatox', OLD, { rerolls: 4 }) })), { now: 21 });
  assert.equal(same, s);

  // Confirmed the new roll: back to one card that matches it.
  s = advanceSession(s, read(cycleFrame('Braton Acritis', NEW, 'a,700', { rerolls: 4 })), { now: 30 });
  assert.equal(s.history[0].kept, true);
  assert.equal(s.pending, null);
  assert.equal(s.after, null);
  assert.equal(s.lastSingle.cycleCost, 1700);
  assert.equal(advanceSession(s, read(cycleFrame('Braton Acritis', NEW, 'a,700', { rerolls: 4 })), { now: 31 }), s, 'an identical frame');

  // Cycle again: the old card is the one just kept; then keep the old roll.
  s = advanceSession(s, read(resultFrame({ left: largeLeft('Braton Acritis', NEW, { rerolls: 5 }), right: smallRight('Braton Critatox', OTHER, { rerolls: 5 }) })), { now: 40 });
  assert.equal(s.cycles, 2);
  assert.equal(s.kuva, 3100);
  assert.deepEqual(rivenLines(s.after.riven), ['+210.4% Critical Chance', '+125.0% Multishot', '−35.5% Zoom']);
  s = advanceSession(s, read(cycleFrame('Braton Acritis', NEW, '2,000', { rerolls: 5 })), { now: 50 });
  assert.equal(s.history[0].kept, false);
  assert.equal(s.history[1].kept, true);
  assert.equal(s.history.length, 2);
});

test('session without memory: left is the old roll; without a CYCLE FOR read, the cost comes from the rerolls', () => {
  const riven = (cc, family = 'Braton') => ({ isRiven: true, family, disposition: 1.2, rank: 8, stats: [{ name: 'Critical Chance', value: cc, unit: '%' }, { name: 'Multishot', value: 1, unit: '%' }] });
  const card = (side, r, rerolls = null) => ({ side, riven: r, stats: [], title: '', mr: null, rerolls });
  const pair = (a, b, rerolls) => ({ screen: 'cycle-result', weapon: { name: 'Braton' }, cards: [card('left', a, rerolls), card('right', b, rerolls)], cycleCost: null });
  const single = r => ({ screen: 'cycle', weapon: { name: 'Braton' }, cards: [card('single', r)], cycleCost: null });
  const [a, b, c, d] = [1.5, 1.6, 1.7, 1.8].map(v => riven(v));

  let s = advanceSession(emptySession(), pair(a, b, 6), { now: 1 });
  assert.equal(s.before.riven, a);
  assert.equal(s.after.riven, b);
  assert.deepEqual([s.kuva, s.history[0].kuvaFrom], [2000, 'rerolls']);
  // A new pair with no single card between: the old card is the roll that was kept (b), so b's roll was kept.
  s = advanceSession(s, pair(c, b), { now: 2 });
  assert.equal(s.before.riven, b);
  assert.equal(s.after.riven, c);
  assert.equal(s.history[1].kept, true);
  assert.deepEqual([s.history[0].kuva, s.history[0].kuvaFrom], [1000, 'session'], 'the session count when nothing else was read');
  // A riven matching neither roll leaves the fate unknown.
  s = advanceSession(s, single(d), { now: 3 });
  assert.equal(s.history[0].kept, null);
  assert.equal(s.pending, null);
  // A single card on the result screen, or two on the cycle screen, change nothing.
  assert.equal(advanceSession(s, { ...pair(a, b), cards: [card('left', a)] }, { now: 4 }), s);
  assert.equal(advanceSession(s, { ...single(a), cards: [card('left', a), card('right', b)] }, { now: 5 }), s);
  assert.equal(advanceSession(s, null, { now: 6 }), s);
});

test('sameRoll: the same roll read twice, within OCR noise or one stat line short', () => {
  const riven = (stats, family = 'Braton') => ({ isRiven: true, family, disposition: 1.2, rank: 8, stats: stats.map(([name, value]) => ({ name, value, unit: '%' })) });
  const a = riven([['Critical Chance', 0.75], ['Multishot', 0.5], ['Zoom', -0.3]]);
  assert.equal(sameRoll(a, riven([['Critical Chance', 0.753], ['Multishot', 0.5], ['Zoom', -0.3]])), true, '90.0% read as 90.4%');
  assert.equal(sameRoll(a, riven([['Critical Chance', 0.75], ['Multishot', 0.5]])), true, 'a stat line missed');
  assert.equal(sameRoll(a, riven([['Critical Chance', 0.8], ['Multishot', 0.5], ['Zoom', -0.3]])), false, 'a different value');
  assert.equal(sameRoll(a, riven([['Critical Chance', 0.75], ['Multishot', 0.5], ['Zoom', 0.3]])), false, 'a different sign');
  assert.equal(sameRoll(a, riven([['Critical Chance', 0.75], ['Multishot', 0.5], ['Zoom', -0.3]], 'Lanka')), false, 'another family');
  assert.equal(sameRoll(riven([['Critical Chance', 0.75], ['Zoom', -0.3]]), riven([['Critical Chance', 0.75]])), false, 'one stat is too little to go on');
  assert.equal(sameRoll(a, null), false);
});

test('session: the pair read again a little differently is not a new cycle', () => {
  const riven = cc => ({ isRiven: true, family: 'Braton', disposition: 1.2, rank: 8, stats: [{ name: 'Critical Chance', value: cc, unit: '%' }, { name: 'Multishot', value: 0.5, unit: '%' }, { name: 'Zoom', value: -0.3, unit: '%' }] });
  const card = (side, r, rerolls = null) => ({ side, riven: r, stats: [], title: '', mr: null, rerolls });
  const pair = (l, r) => ({ screen: 'cycle-result', weapon: { name: 'Braton' }, cards: [card('left', l, 4), card('right', r, 4)], cycleCost: null });
  const [a, b] = [riven(0.6), riven(0.75)];
  const bJitter = riven(0.7542);
  let s = advanceSession(emptySession(), { screen: 'cycle', weapon: { name: 'Braton' }, cards: [card('single', a, 3)], cycleCost: 900 }, { now: 1 });
  s = advanceSession(s, pair(a, b), { now: 2 });
  assert.deepEqual([s.cycles, s.kuva], [1, 900]);
  // The selection moved to the new card, which now reads 90.5% for 90.0%.
  s = advanceSession(s, pair(a, bJitter), { now: 3 });
  assert.deepEqual([s.cycles, s.kuva, s.history.length], [1, 900, 1]);
  assert.equal(s.history[0].kept, null);
  assert.equal(s.after.riven, bJitter, 'the newest read replaces the roll');
  assert.equal(s.history[0].riven, bJitter);
  assert.equal(s.after.at, 2, 'the roll keeps the time it was first seen');
  // The old card read differently, the cards swapped: still the same pair.
  s = advanceSession(s, pair(b, riven(0.6025)), { now: 4 });
  assert.deepEqual([s.cycles, s.kuva, s.history.length], [1, 900, 1]);
  assert.equal(s.after.riven, b);
  // A different reroll count is a new roll, however close.
  const later = advanceSession(s, { ...pair(a, b), cards: [card('left', a, 4), card('right', bJitter, 5)] }, { now: 5 });
  assert.equal(later.cycles, 2);
});

test('session: the read CYCLE FOR cost only counts for the riven it was read on', () => {
  const riven = (cc, family) => ({ isRiven: true, family, disposition: 1.2, rank: 8, stats: [{ name: 'Critical Chance', value: cc, unit: '%' }, { name: 'Multishot', value: 0.5, unit: '%' }] });
  const card = (side, r, rerolls = null) => ({ side, riven: r, stats: [], title: '', mr: null, rerolls });
  // Riven X's cycle screen: CYCLE FOR 3,150 at 8 rerolls.
  let s = advanceSession(emptySession(), { screen: 'cycle', weapon: { name: 'Braton' }, cards: [card('single', riven(1.5, 'Braton'), 8)], cycleCost: 3150 }, { now: 1 });
  // Then riven Y cycled, its own one-card screen never read: its first cycle (rerolls 1) costs 900.
  s = advanceSession(s, { screen: 'cycle-result', weapon: { name: 'Lanka' }, cards: [card('left', riven(1.2, 'Lanka'), 0), card('right', riven(1.4, 'Lanka'), 1)], cycleCost: null }, { now: 2 });
  assert.deepEqual([s.kuva, s.history[0].kuvaFrom], [900, 'rerolls']);
});

test('restoreHistory: Undo of Clear keeps the rolls read since on top, numbered on', () => {
  const roll = (id, cycle, kuva) => ({ id, cycle, kuva, kept: null });
  const cleared = { ...emptySession(), history: [roll('b', 2, 1000), roll('a', 1, 900)], cycles: 2, kuva: 1900 };
  const now = { ...emptySession(), history: [roll('c', 1, 1200)], cycles: 1, kuva: 1200, pending: 'c' };
  const s = restoreHistory(now, cleared);
  assert.deepEqual(s.history.map(r => [r.id, r.cycle]), [['c', 3], ['b', 2], ['a', 1]]);
  assert.deepEqual([s.cycles, s.kuva, s.pending], [3, 3100, 'c']);
  // Nothing read since: the cleared session as it was.
  const back = restoreHistory({ ...emptySession() }, cleared);
  assert.deepEqual([back.history, back.cycles, back.kuva], [cleared.history, 2, 1900]);
});

// ---------- real captures (Windows OCR of the game, 2026-10-27) ----------

/** A recorded OCR fixture as a frame of `pass` lines. */
function recorded(name, pass = 'riven') {
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/riven-ocr/${name}`, import.meta.url)), 'utf8'));
  return { width: raw.width, height: raw.height, lines: raw.lines.map(l => ({ ...l, pass })) };
}

test('real cycle screen: one card with its toxin icon, the weapon from FITS IN, not a cycle result', { skip }, () => {
  const { data } = real();
  const frame = readWatchFrame(recorded('real-zarr-cycle.json'), data);
  assert.equal(frame.screen, 'cycle', 'FITS IN and SHOW RANKED are on this screen too');
  assert.equal(frame.weapon?.name, 'Kuva Zarr');
  assert.equal(frame.cards.length, 1);
  const [card] = frame.cards;
  assert.equal(card.title, 'Zarr Parci-toxidra');
  assert.deepEqual(card.stats.map(s => s.key), ['Fire Rate/Attack Speed', 'ToxinDamage', 'Ammo Efficiency', 'Damage vs.Infested'], '":e.\'Toxin" (the icon) still reads as Toxin');
  assert.deepEqual(card.unread, []);
  assert.equal(card.rerolls, 40, 'the reroll icon read as a leading 0 ("040")');
});

test('real cycle result: the dim card and the selected one are two rolls; the session pairs them', { skip }, () => {
  const { data } = real();
  const before = readWatchFrame(recorded('real-zarr-cycle.json'), data);
  const result = readWatchFrame(recorded('real-zarr-cycle-result.json'), data);
  assert.equal(result.screen, 'cycle-result');
  assert.deepEqual(result.cards.map(c => c.title), ['Zarr Parci-toxidra', 'Zarr Parci-hexaada']);
  assert.deepEqual(result.cards.map(c => c.unread), [[], []], 'the wrapped bow note is not an unread line');
  assert.equal(sameRoll(result.cards[0].riven, result.cards[1].riven), false, 'a shared locked trait does not make them one roll');
  let s = advanceSession(emptySession(), before, { now: 1 });
  s = advanceSession(s, result, { now: 2 });
  assert.deepEqual([s.before.title, s.after.title, s.cycles, s.kuva], ['Zarr Parci-toxidra', 'Zarr Parci-hexaada', 1, 3500]);
});

test('session: a pair whose two cards read as one roll (caught mid-animation) is not a cycle', () => {
  const riven = cc => ({ isRiven: true, family: 'Zarr', disposition: 1.2, rank: 8, stats: [{ name: 'Status Chance', value: cc, unit: '%' }, { name: 'Ammo Efficiency', value: 0.4, unit: '%' }] });
  const card = (side, r) => ({ side, riven: r, stats: [], title: '', mr: null, rerolls: null });
  const pair = (a, b) => ({ screen: 'cycle-result', weapon: { name: 'Zarr' }, cards: [card('left', a), card('right', b)], cycleCost: null });
  const s = emptySession();
  assert.equal(advanceSession(s, pair(riven(0.7), riven(0.7)), { now: 1 }), s);
  assert.equal(advanceSession(s, pair(riven(0.7), riven(0.701)), { now: 1 }), s, 'within OCR noise');
});
