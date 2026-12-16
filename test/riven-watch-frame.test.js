// Riven watch's region and change detection (src/main/riven-watch-frame.js, docs/riven-watch-spec.md 2.2), on
// synthetic BGRA bitmaps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHANGE_THRESHOLD, SIGNATURE_COLS, SIGNATURE_ROWS, frameSignature, nextPollState, readCaptureSize, signatureDistance, uiHeight, watchRegion,
} from '../src/main/riven-watch-frame.js';
import { readScale } from '../src/main/riven-watch.js';

/** A BGRA bitmap filled by `grey(x, y)` (0-255). */
function bitmap(width, height, grey) {
  const b = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const v = grey(x, y);
      b[i] = v;
      b[i + 1] = v;
      b[i + 2] = v;
      b[i + 3] = 255;
    }
  }
  return b;
}

test('the watch region is the 16:9 UI area\'s x 0.2-1.0, y 0.30-0.97', () => {
  assert.deepEqual(watchRegion(1920, 1080), { x: 384, y: 324, width: 1536, height: 724 });
  assert.deepEqual(watchRegion(3840, 2160), { x: 768, y: 648, width: 3072, height: 1447 });
  // The small thumbnail used for change detection.
  assert.deepEqual(watchRegion(640, 360), { x: 128, y: 108, width: 512, height: 241 });
});

test('ultrawide frames centre the 16:9 area; 16:10 frames centre it vertically', () => {
  // 3440x1440: the UI is 2560 wide from x 440.
  assert.deepEqual(watchRegion(3440, 1440), { x: 952, y: 432, width: 2048, height: 965 });
  // 1920x1200: the UI is 1920x1080 from y 60.
  assert.deepEqual(watchRegion(1920, 1200), { x: 384, y: 384, width: 1536, height: 724 });
  assert.equal(uiHeight(1920, 1200), 1080);
  assert.equal(uiHeight(3440, 1440), 1440);
});

test('the region always lies inside the frame, even for tiny or odd sizes', () => {
  for (const [w, h] of [[1, 1], [64, 64], [100, 1000], [5000, 100], [1366, 768]]) {
    const r = watchRegion(w, h);
    assert.ok(r.x >= 0 && r.y >= 0 && r.width >= 1 && r.height >= 1, `${w}x${h}`);
    assert.ok(r.x + r.width <= w && r.y + r.height <= h, `${w}x${h}`);
  }
});

test('reads are scaled to about 1700 px of UI height, between 1x and 3x', () => {
  assert.ok(Math.abs(readScale(1920, 1080) - 1700 / 1080) < 1e-9);
  assert.equal(readScale(3840, 2160), 1);
  assert.equal(readScale(2560, 1440), 1700 / 1440);
  assert.equal(readScale(800, 450), 3);
  assert.equal(readScale(3440, 1440), 1700 / 1440);
});

test('the read capture is the game\'s shape within the display, and no bigger than the read needs', () => {
  // A 16:9 game on an ultrawide display: 2560x1440, not 3440x1440 (every window is captured at this size).
  assert.deepEqual(readCaptureSize({ width: 3440, height: 1440 }, 16 / 9, 1700), { width: 2560, height: 1440 });
  // A 21:9 game there: the display.
  assert.deepEqual(readCaptureSize({ width: 3440, height: 1440 }, 3440 / 1440, 1700), { width: 3440, height: 1440 });
  // 4K: a UI area of 1700 px is enough.
  assert.deepEqual(readCaptureSize({ width: 3840, height: 2160 }, 16 / 9, 1700), { width: 3022, height: 1700 });
  // 1080p: as before, the display.
  assert.deepEqual(readCaptureSize({ width: 1920, height: 1080 }, 16 / 9, 1700), { width: 1920, height: 1080 });
  // 16:10 game: the UI height is the width's 16:9 height.
  assert.deepEqual(readCaptureSize({ width: 2560, height: 1600 }, 1.6, 1700), { width: 2560, height: 1600 });
  // No poll yet: the display.
  assert.deepEqual(readCaptureSize({ width: 2560, height: 1440 }, null, 1700), { width: 2560, height: 1440 });
  assert.deepEqual(readCaptureSize(null, NaN), { width: 1920, height: 1080 });
});

test('the signature is a 32x18 grid of cell means over the region', () => {
  const w = 64;
  const h = 36;
  const half = bitmap(w, h, x => (x < 32 ? 255 : 0));
  const sig = frameSignature(half, w, h);
  assert.equal(sig.length, SIGNATURE_COLS * SIGNATURE_ROWS);
  for (let r = 0; r < SIGNATURE_ROWS; r++) {
    for (let c = 0; c < SIGNATURE_COLS; c++) assert.equal(sig[r * SIGNATURE_COLS + c], c < 16 ? 255 : 0, `${c},${r}`);
  }
  // Only the region counts: the right half alone is all black.
  assert.ok(frameSignature(half, w, h, { x: 32, y: 0, width: 32, height: 36 }).every(v => v === 0));
  // A region past the edge is clipped, not read out of bounds.
  assert.equal(frameSignature(half, w, h, { x: 48, y: 18, width: 100, height: 100 }).length, SIGNATURE_COLS * SIGNATURE_ROWS);
});

test('signatures sample large frames without reading every pixel, and stay exact on flat areas', () => {
  const big = bitmap(1920, 1080, () => 100);
  const sig = frameSignature(big, 1920, 1080, watchRegion(1920, 1080));
  assert.ok(sig.every(v => v === 100));
});

test('signature distance: the mean absolute difference, Infinity when not comparable', () => {
  assert.equal(signatureDistance([0, 10, 20, 30], [0, 10, 20, 30]), 0);
  assert.equal(signatureDistance([0, 10, 20, 30], [4, 6, 20, 30]), 2);
  assert.equal(signatureDistance(null, [1]), Infinity);
  assert.equal(signatureDistance([1, 2], [1]), Infinity);
});

test('a changed card shows up, a little noise does not', () => {
  const w = 640;
  const h = 360;
  const region = watchRegion(w, h);
  const base = frameSignature(bitmap(w, h, (x, y) => ((x >> 3) + (y >> 3)) % 2 ? 40 : 60), w, h, region);
  // Noise: one grey level everywhere.
  const noisy = frameSignature(bitmap(w, h, (x, y) => (((x >> 3) + (y >> 3)) % 2 ? 41 : 61)), w, h, region);
  assert.ok(signatureDistance(base, noisy) <= CHANGE_THRESHOLD);
  // A second card (a bright block a sixth of the region) appears.
  const card = frameSignature(bitmap(w, h, (x, y) => (x > 450 && x < 560 && y > 150 && y < 300 ? 220
    : ((x >> 3) + (y >> 3)) % 2 ? 40 : 60)), w, h, region);
  assert.ok(signatureDistance(base, card) > CHANGE_THRESHOLD);
});

test('poll decisions: read once after a change has held still for `settle` polls', () => {
  const a = [0, 0, 0, 0];
  const b = [50, 50, 50, 50];
  let s = nextPollState(null, a, { threshold: 2 });
  assert.equal(s.changed, true, 'the first poll counts as a change');
  assert.equal(s.stable, false);
  s = nextPollState(s, a, { threshold: 2 });
  assert.equal(s.stable, true, 'unchanged for one poll: read');
  s = nextPollState(s, a, { threshold: 2 });
  assert.equal(s.stable, false, 'nothing new: no second read');
  assert.equal(s.changed, false);
  s = nextPollState(s, b, { threshold: 2 });
  assert.deepEqual([s.changed, s.stable], [true, false]);
  // Still moving: no read until it holds.
  s = nextPollState(s, a, { threshold: 2 });
  assert.deepEqual([s.changed, s.stable], [true, false]);
  s = nextPollState(s, [1, 1, 1, 1], { threshold: 2 });
  assert.deepEqual([s.changed, s.stable], [false, true], 'within the threshold counts as unchanged');
});

test('poll decisions with a longer settle', () => {
  const a = [0];
  let s = nextPollState(null, a, { settle: 2 });
  s = nextPollState(s, a, { settle: 2 });
  assert.equal(s.stable, false);
  s = nextPollState(s, a, { settle: 2 });
  assert.equal(s.stable, true);
  s = nextPollState(s, a, { settle: 2 });
  assert.equal(s.stable, false);
});
