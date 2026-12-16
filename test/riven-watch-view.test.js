// Riven watch's wording and small decisions (src/renderer/riven-watch-view.js, docs/riven-watch-spec.md 2.3): the
// rank in use, rolls at another rank, the status line, the price block, the verdict and the session line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseRank, frameKey, gradeTone, gradeWords, newRollSentence, normalizeRankPref, priceInfo, priceOf, rankUsedText, rankedRiven,
  rollStats, sentenceOf, sessionText, statsSummary, statusInfo, verdictInfo,
} from '../src/renderer/riven-watch-view.js';
import { effectiveValue } from '../src/shared/rivens.js';

const riven = {
  isRiven: true, id: 'r1', name: 'Braton Riven Mod', family: 'Braton', disposition: 1.2, rank: 8,
  stats: [
    { name: 'Critical Chance', value: 1.2, unit: '%' },
    { name: 'Multishot', value: 0.8, unit: '%' },
    { name: 'Zoom', value: -0.3, unit: '%' },
  ],
};

test('rank preference: auto or a whole rank 0-8', () => {
  assert.equal(normalizeRankPref('auto'), 'auto');
  assert.equal(normalizeRankPref(0), 0);
  assert.equal(normalizeRankPref('5'), 5);
  assert.equal(normalizeRankPref(9), 'auto');
  assert.equal(normalizeRankPref(2.5), 'auto');
  assert.equal(normalizeRankPref(null), 'auto');
});

test('rank in use: the user first, then Show ranked, then a rank both cards fit, else 8', () => {
  assert.deepEqual(chooseRank(3, { showRanked: true }), { rank: 3, from: 'user' });
  assert.deepEqual(chooseRank('auto', { showRanked: true }), { rank: 8, from: 'show-ranked' });
  assert.deepEqual(chooseRank('auto', { inferred: [{ rank: 8, candidates: [6, 7, 8] }, { rank: 7, candidates: [7, 8] }] }), { rank: 8, from: 'fit' });
  assert.deepEqual(chooseRank('auto', { inferred: [{ rank: 5, candidates: [4, 5] }, { rank: 4, candidates: [4] }] }), { rank: 4, from: 'fit' });
  // No rank both fit: the first card's guess.
  assert.deepEqual(chooseRank('auto', { inferred: [{ rank: 5, candidates: [5] }, { rank: 2, candidates: [2] }] }), { rank: 5, from: 'fit' });
  assert.deepEqual(chooseRank('auto', { inferred: [{ rank: null, candidates: [] }] }), { rank: 8, from: 'default' });
  assert.deepEqual(chooseRank('auto'), { rank: 8, from: 'default' });
  assert.equal(rankUsedText({ rank: 8, from: 'show-ranked' }), 'rank 8, from Show ranked');
  assert.equal(rankUsedText({ rank: 2, from: 'user' }), 'rank 2, chosen by you');
});

test('a roll at another rank keeps the values the card showed', () => {
  const at4 = rankedRiven(riven, 4);
  assert.equal(at4.rank, 4);
  at4.stats.forEach((s, i) => assert.ok(Math.abs(effectiveValue(s, at4) - effectiveValue(riven.stats[i], riven)) < 1e-12));
  assert.ok(at4.stats[0].value > riven.stats[0].value, 'a lower rank needs a bigger stored roll for the same value');
  assert.deepEqual(rollStats(riven).map(s => [s.key, s.negative]), [['Critical Chance', false], ['Multishot', false], ['Zoom', true]]);
  assert.equal(statsSummary(riven), 'Critical Chance, Multishot, −Zoom');
});

test('grade chips: tone by letter, words for screen readers', () => {
  assert.deepEqual(['S', 'A+', 'A-', 'B', 'C+', 'F', '?'].map(gradeTone), ['top', 'good', 'good', 'mid', 'low', 'bad', 'unknown']);
  assert.equal(gradeWords('A-'), 'A minus');
  assert.equal(gradeWords('B+'), 'B plus');
  assert.equal(gradeWords('?'), 'no grade');
});

test('status line: off, waiting, reading, read, errors', () => {
  assert.equal(statusInfo({ on: false, status: 'off' }).tone, 'off');
  assert.match(statusInfo({ on: false, status: 'off', frame: { screen: 'cycle' } }).text, /^Off\. Showing the last read \(cycle screen\)/);
  assert.match(statusInfo({ on: true, status: 'no-game' }).text, /^Waiting for Warframe/);
  assert.match(statusInfo({ on: true, status: 'minimised' }).text, /minimised/);
  assert.equal(statusInfo({ on: true, status: 'reading' }).text, 'Reading…');
  assert.match(statusInfo({ on: true, status: 'watching' }).text, /^Watching: open a riven's Cycle screen/);
  assert.match(statusInfo({ on: true, status: 'watching', frame: { screen: 'cycle-result' } }).text, /^Riven read: cycle result/);
  const paused = statusInfo({ on: true, status: 'error', error: { code: 'timeout', message: 'Too slow' } });
  assert.equal(paused.action, 'retry');
  assert.match(paused.text, /^Paused after errors/);
  const lang = statusInfo({ on: true, status: 'error', error: { code: 'no-ocr-language' } });
  assert.equal(lang.action, 'language');
  assert.match(lang.text, /^OCR language missing/);
  assert.equal(statusInfo({ on: false, imageBusy: true }).tone, 'busy');
});

test('price block: off, loading, a summary, nothing listed, paused, unavailable', () => {
  const catalog = { status: 'done' };
  const query = { weapon: 'braton', positives: ['critical_chance'], negative: null };
  assert.equal(priceInfo({ pricesOn: false }).state, 'off');
  assert.equal(priceInfo({ pricesOn: true, catalog: { status: 'loading' }, query: null }).state, 'loading');
  assert.equal(priceInfo({ pricesOn: true, catalog, query: null }).state, 'none');
  assert.equal(priceInfo({ pricesOn: true, catalog, query }).state, 'loading');
  const done = priceInfo({ pricesOn: true, catalog, query, entry: { status: 'done', summary: { count: 8, median: 120, low: 95, lowOnline: 95 } } });
  assert.equal(done.text, '~ 120p');
  assert.equal(done.detail, '8 listings, lowest 95p (seller online)');
  assert.equal(priceInfo({ pricesOn: true, catalog, query, entry: { status: 'done', summary: { count: 0 } } }).state, 'empty');
  const paused = priceInfo({ pricesOn: true, catalog, query, entry: { status: 'error', error: { code: 'rate-limited', retryAt: Date.UTC(2026, 9, 27, 14, 2) } } });
  assert.equal(paused.state, 'paused');
  assert.match(paused.text, /^Prices paused, retrying at /);
  assert.equal(priceInfo({ pricesOn: true, catalog, query, entry: { status: 'error', error: { code: 'unavailable' } } }).state, 'error');
  // A failed refresh keeps the last summary.
  assert.equal(priceInfo({ pricesOn: true, catalog, query, entry: { status: 'error', error: { code: 'offline' }, summary: { count: 2, median: 50, low: 50 } } }).state, 'done');
  assert.equal(priceOf({ count: 3, median: 300, low: 250 }), 300);
  assert.equal(priceOf({ count: 0 }), null);
});

test('verdict and announcements read as sentences', () => {
  const v = verdictInfo({ better: 'b', reasons: ['better stats (A- vs B+)', 'worth more (~300p vs ~120p)'] });
  assert.equal(v.better, 'after');
  assert.equal(v.title, 'Keep the new roll.');
  assert.equal(v.text, 'Better stats (A- vs B+) and worth more (~300p vs ~120p).');
  assert.equal(verdictInfo({ better: 'a', reasons: [] }).better, 'before');
  assert.equal(verdictInfo({ better: 'same', reasons: ['similar stats (B vs B)'] }).intent, 'info');
  assert.equal(verdictInfo(null), null);
  assert.equal(sentenceOf(['a', 'b', 'c']), 'A, b and c.');
  assert.equal(newRollSentence({ family: 'Braton', grade: 'A-', price: 300 }), 'New roll: Braton, grade A-, about 300 platinum');
  assert.equal(newRollSentence({ family: 'Braton', grade: 'B' }), 'New roll: Braton, grade B');
  assert.equal(sessionText({ cycles: 7, kuva: 9150 }), 'This session: 7 cycles · about 9,150 kuva');
  assert.equal(sessionText({ cycles: 0 }), 'This session: no cycles yet.');
});

test('frame key: changes with what the cards show, not with the object', () => {
  const sig = r => r.stats.map(s => s.name).join(',');
  const frame = { screen: 'cycle-result', weapon: { name: 'Braton' }, showRanked: true, cycleCost: null, cards: [{ side: 'left', riven }, { side: 'right', riven: null }] };
  assert.equal(frameKey(frame, sig), frameKey({ ...frame, cards: frame.cards.map(c => ({ ...c })) }, sig));
  assert.notEqual(frameKey(frame, sig), frameKey({ ...frame, showRanked: false }, sig));
  assert.equal(frameKey(null, sig), '');
});
