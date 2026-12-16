// Text recognition outside Windows: Tesseract compiled to WebAssembly (tesseract.js), running in a worker thread with
// its English data shipped in the app, so it needs nothing installed and nothing leaves the PC. It answers in the
// shape windows-ocr.ps1 does, so the rest of screenshot import and Riven watch is the same on both.
// No Electron imports: `loadLibrary` is injected, so tests drive a fake.

import { createRequire } from 'node:module';
import path from 'node:path';
import { OcrError } from './ocr-error.js';

export const TESSERACT_TIMEOUT_MS = 60_000;
/** The worker (about 100 MB) is closed after this long without a request. */
export const TESSERACT_IDLE_MS = 60_000;

/** Page layouts: sparse text in no order (a screen, the mod cards), or one block of lines. */
export const LAYOUT = Object.freeze({ sparse: '11', block: '6' });
const LSTM_ONLY = 1;

/** tesseract.js and the English data, loaded on the first recognition only. */
async function loadBundled() {
  const require = createRequire(import.meta.url);
  const { createWorker } = require('tesseract.js');
  // The folder, not the bytes: given the data itself, tesseract.js 7 loads it but then looks for it by the wrong name.
  return { createWorker, langPath: path.dirname(require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')) };
}

/** Tesseract's page as [{ text, words: [{ text, x, y, w, h }] }], one per line, without empty or noise words. */
export function linesOf(page, textHeight = null) {
  const out = [];
  for (const line of (page?.blocks ?? []).flatMap(b => b.paragraphs ?? []).flatMap(p => p.lines ?? [])) {
    const words = (line.words ?? [])
      .filter(w => String(w.text ?? '').trim() && w.confidence >= MIN_CONFIDENCE)
      .map(w => ({ text: w.text.trim(), x: w.bbox.x0, w: w.bbox.x1 - w.bbox.x0, ...heightOf(w, textHeight) }));
    // Two cards side by side can come as one line: a gap wider than the text is tall starts a new one.
    let part = [];
    const flush = () => {
      if (part.length) out.push({ text: part.map(w => w.text).join(' '), words: part });
      part = [];
    };
    for (const w of words) {
      const last = part.at(-1);
      if (last && w.x - (last.x + last.w) > 1.2 * Math.max(last.h, w.h)) flush();
      part.push(w);
    }
    flush();
  }
  return out;
}

/** A word's top and height. A mark above it can stretch its box: then they come from the line the letters stand on. */
function heightOf({ bbox, baseline }, textHeight) {
  const h = bbox.y1 - bbox.y0;
  if (!textHeight || h <= textHeight * 1.3 || !baseline) return { y: bbox.y0, h };
  const tall = textHeight * 0.9;
  return { y: (baseline.y0 + baseline.y1) / 2 - tall, h: tall };
}

/** Words under this confidence (0 to 100) are card art and icons read as text. */
const MIN_CONFIDENCE = 25;

/**
 * The recogniser: { recognize(file, { timeoutMs, layout, textHeight }) -> Promise<{ lines, width, height, language }>, close() },
 * the interface of createOcrServer (ocr-server.js). `textHeight` is a text line's height in the image, when known. One request at a time. It starts on the first request, and starts
 * again after a timeout, a crash or `idleMs` unused. Rejects with an OcrError: bad-image, ocr-start-failed, ocr-failed
 * or timeout.
 */
export function createTesseractOcr({
  loadLibrary = loadBundled, idleMs = TESSERACT_IDLE_MS, log = () => {},
  setTimeout: setTimer = globalThis.setTimeout, clearTimeout: clearTimer = globalThis.clearTimeout,
} = {}) {
  let worker = null;
  let layoutSet = null;
  let idle = null;
  let queue = Promise.resolve();
  let abort = null;

  function end() {
    const w = worker;
    worker = null;
    layoutSet = null;
    w?.then(x => x.terminate()).catch(() => {});
  }

  async function start() {
    const { createWorker, langPath } = await loadLibrary();
    return createWorker('eng', LSTM_ONLY, {
      langPath, cacheMethod: 'none', errorHandler: e => log(`tesseract: ${e?.message ?? e}`),
    });
  }

  async function read(file, layout, textHeight) {
    worker ??= start();
    let w;
    try {
      w = await worker;
    } catch (e) {
      throw new OcrError('ocr-start-failed', `Text recognition could not start: ${String(e?.message ?? e).slice(0, 300)}`);
    }
    if (layoutSet !== layout) {
      await w.setParameters({ tessedit_pageseg_mode: layout });
      layoutSet = layout;
    }
    const { data } = await w.recognize(file, {}, { text: false, blocks: true });
    return { lines: linesOf(data, textHeight), language: 'en' };
  }

  async function recognizeNow(file, { timeoutMs = TESSERACT_TIMEOUT_MS, layout = LAYOUT.sparse, textHeight = null } = {}) {
    const name = String(file ?? '');
    if (!name.trim()) throw new OcrError('bad-image', 'No image was given.');
    clearTimer(idle);
    let timer = null;
    const stopped = new Promise((_, reject) => {
      abort = reject;
      timer = setTimer(() => reject(new OcrError('timeout', `Text recognition did not finish within ${Math.round(timeoutMs / 1000)} s.`)), timeoutMs);
    });
    try {
      return await Promise.race([read(name, layout, textHeight), stopped]);
    } catch (e) {
      // The worker may still be busy with this image, or broken: the next request gets a new one.
      end();
      throw e instanceof OcrError ? e : new OcrError('ocr-failed', `Text recognition failed: ${String(e?.message ?? e).slice(0, 300)}`);
    } finally {
      clearTimer(timer);
      abort = null;
      if (worker && idleMs > 0) {
        idle = setTimer(end, idleMs);
        idle?.unref?.();
      }
    }
  }

  return {
    recognize(file, options = {}) {
      const run = queue.then(() => recognizeNow(file, options));
      queue = run.catch(() => {});
      return run;
    },
    /** End the worker now (app quit); a request in flight fails with 'ocr-failed'. */
    close() {
      clearTimer(idle);
      if (abort) abort(new OcrError('ocr-failed', 'Text recognition was closed.'));
      else end();
    },
  };
}
