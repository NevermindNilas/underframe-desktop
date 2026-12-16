// Riven watch's view of the game frame (docs/riven-watch-spec.md 2.2): the part of the screen that is read, and the
// cheap change detection that decides when to read it. Pure (no Electron), so it is tested on synthetic bitmaps.
// The watcher compares tiny greyscale signatures of small thumbnails every second and only runs OCR once the
// region has changed and then held still, so an idle Cycle screen costs nothing but the thumbnail.

import { uiWidth } from './ocr/preprocess.js';

/** Signature grid: 32x18 cell means, the 16:9 shape of the UI at a size that ignores noise and small animations. */
export const SIGNATURE_COLS = 32;
export const SIGNATURE_ROWS = 18;
/**
 * Mean absolute difference (0-255 grey levels, over all cells) above which the region counts as changed. The cycle
 * swaps whole cards (one card to two and back), which moves many cells at once; small animations move a few cells
 * a little, which the mean over 576 cells flattens. A starting value, to be tuned on real frames.
 */
export const CHANGE_THRESHOLD = 2;
/** At most this many samples per cell side, so the cost stays flat however large the frame is. */
const SAMPLES_PER_CELL = 8;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The part of the game frame the watcher reads, in the frame's pixels: { x, y, width, height }. It is the 16:9 UI
 * area's x 0.2-1.0, y 0.30-0.97 (the cards, CONFIRM, FITS IN, SHOW RANKED and CYCLE FOR). Ultrawide frames centre
 * the 16:9 area horizontally; frames taller than 16:9 centre it vertically.
 */
export function watchRegion(width, height) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const ui = uiWidth(w, h);
  const vh = Math.min(h, Math.round((ui * 9) / 16));
  const left = (w - ui) / 2;
  const top = (h - vh) / 2;
  const x = clamp(Math.round(left + ui * 0.2), 0, w - 1);
  const y = clamp(Math.round(top + vh * 0.3), 0, h - 1);
  const right = clamp(Math.round(left + ui), x + 1, w);
  const bottom = clamp(Math.round(top + vh * 0.97), y + 1, h);
  return { x, y, width: right - x, height: bottom - y };
}

/** The height of the 16:9 UI area in a frame of this size (the scale the read is sized by). */
export function uiHeight(width, height) {
  return Math.min(Math.round(height), Math.round((uiWidth(width, height) * 9) / 16));
}

/**
 * The thumbnail size to ask desktopCapturer for at a read. Every open window is captured at this size (Chromium fits
 * each one into it, scaling small ones up), so it is kept as small as the read allows: the game window's shape
 * (`aspect`, width / height, from the last poll) fitted into the largest `display`, and no bigger than a 16:9 UI
 * area of `maxUiHeight` (the read would not use more). Without an aspect: the display.
 */
export function readCaptureSize(display, aspect, maxUiHeight) {
  let width = Math.max(1, Math.round(display?.width || 1920));
  let height = Math.max(1, Math.round(display?.height || 1080));
  if (Number.isFinite(aspect) && aspect > 0) {
    if (width / height > aspect) width = height * aspect;
    else height = width / aspect;
  }
  const ui = Math.min(height, (Math.min(width, (height * 16) / 9) * 9) / 16);
  if (Number.isFinite(maxUiHeight) && maxUiHeight > 0 && ui > maxUiHeight) {
    width *= maxUiHeight / ui;
    height *= maxUiHeight / ui;
  }
  return { width: Math.max(64, Math.round(width)), height: Math.max(64, Math.round(height)) };
}

/**
 * A tiny greyscale signature of a BGRA bitmap's region: SIGNATURE_COLS x SIGNATURE_ROWS cell means (0-255, row by
 * row) as a plain array. Each cell is sampled on an even grid of at most 8x8 pixels. `region` defaults to the
 * whole bitmap and is clipped to it.
 */
export function frameSignature(bgra, width, height, region = { x: 0, y: 0, width, height }, { cols = SIGNATURE_COLS, rows = SIGNATURE_ROWS } = {}) {
  const x0 = clamp(Math.round(region.x), 0, width);
  const y0 = clamp(Math.round(region.y), 0, height);
  const x1 = clamp(Math.round(region.x + region.width), x0, width);
  const y1 = clamp(Math.round(region.y + region.height), y0, height);
  const rw = x1 - x0;
  const rh = y1 - y0;
  const out = new Array(cols * rows).fill(0);
  if (!bgra || rw <= 0 || rh <= 0) return out;
  for (let r = 0; r < rows; r++) {
    const cy0 = y0 + Math.floor((r * rh) / rows);
    const cy1 = Math.max(cy0 + 1, y0 + Math.floor(((r + 1) * rh) / rows));
    const stepY = Math.max(1, Math.floor((cy1 - cy0) / SAMPLES_PER_CELL));
    for (let c = 0; c < cols; c++) {
      const cx0 = x0 + Math.floor((c * rw) / cols);
      const cx1 = Math.max(cx0 + 1, x0 + Math.floor(((c + 1) * rw) / cols));
      const stepX = Math.max(1, Math.floor((cx1 - cx0) / SAMPLES_PER_CELL));
      let sum = 0;
      let n = 0;
      for (let y = cy0; y < cy1 && y < height; y += stepY) {
        for (let x = cx0; x < cx1 && x < width; x += stepX) {
          const i = (y * width + x) * 4;
          // BGRA: Rec. 601 luma.
          sum += 0.114 * bgra[i] + 0.587 * bgra[i + 1] + 0.299 * bgra[i + 2];
          n++;
        }
      }
      out[r * cols + c] = n ? Math.round((sum / n) * 10) / 10 : 0;
    }
  }
  return out;
}

/** The mean absolute difference of two signatures (0-255); Infinity when either is missing or they differ in size. */
export function signatureDistance(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

/**
 * The poll decision. `state` is the previous result (null at the start); returns the next state
 * { last, quiet, pending, changed, stable }:
 * - changed: the signature moved more than `threshold` from the last poll's (the first poll counts as a change, so
 *   the screen already showing when watching starts is read);
 * - stable: true once, when the region has stayed unchanged for `settle` polls after a change: time to read.
 * `pending` is a change not yet read and `quiet` the unchanged polls since it.
 */
export function nextPollState(state, signature, { threshold = CHANGE_THRESHOLD, settle = 1 } = {}) {
  const changed = !state?.last || signatureDistance(state.last, signature) > threshold;
  if (changed) return { last: signature, quiet: 0, pending: true, changed: true, stable: false };
  const quiet = (state.quiet ?? 0) + 1;
  const stable = Boolean(state.pending) && quiet >= settle;
  return { last: signature, quiet, pending: Boolean(state.pending) && !stable, changed: false, stable };
}
