// Riven watch's loop in the main process (docs/riven-watch-spec.md 2.2): while switched on, it polls a small
// thumbnail of the Warframe window, and when the Cycle screen's region has changed and then held still it captures
// the window once at full size, crops and scales the region, and reads it with the long-running OCR server. Each
// read goes to the renderer as a 'frame' event (word boxes in the full frame's pixels); the renderer does the
// riven recognition, grading and pricing. No Electron imports: capture, OCR, timers and the temp files are injected.

import { rmSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { mapBox } from './ocr/preprocess.js';
import { CHANGE_THRESHOLD, frameSignature, nextPollState, uiHeight, watchRegion } from './riven-watch-frame.js';

/** The renderer's event channel. */
export const WATCH_EVENT = 'uf:rivenWatch:event';
/** Change detection while the game window is there, and the slower check while it is not (or minimised). */
export const POLL_MS = 1000;
export const NO_GAME_POLL_MS = 3000;
/** Thumbnail width for change detection. */
export const THUMB_WIDTH = 640;
/** The read is scaled so the 16:9 UI area is about this tall (the card text then suits Windows OCR), 1x-3x. */
export const READ_UI_HEIGHT = 1700;
/** OCR failures in a row before the watch pauses ('error'). */
export const MAX_FAILURES = 3;
/** Per read; the OCR server's first read also starts the helper. */
export const READ_TIMEOUT_MS = 20_000;
/** Failures that another try won't fix: the watch pauses on the first one. */
const LASTING_ERRORS = new Set(['no-ocr-language', 'ocr-unavailable', 'ocr-start-failed', 'unsupported-platform']);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** How much the watch region of a frame this size is scaled up for OCR: 1700 px of UI height, at least 1x, at most 3x. */
export function readScale(width, height) {
  return clamp(READ_UI_HEIGHT / Math.max(1, uiHeight(width, height)), 1, 3);
}

/**
 * Temp PNGs for the OCR helper, in one private folder under `baseDir` made on first use: { write(png) -> path,
 * remove(path), close() }. Every image is removed straight after its read; close() removes the folder with what is
 * still in it (a read in flight), synchronously, as the app quits before an async removal would run.
 */
export function createTempImages(baseDir) {
  let dir = null;
  let n = 0;
  return {
    async write(png) {
      dir ??= await mkdtemp(path.join(baseDir, 'uf-watch-'));
      const file = path.join(dir, `${++n}.png`);
      await writeFile(file, png);
      return file;
    },
    async remove(file) {
      await rm(file, { force: true }).catch(() => {});
    },
    close() {
      const d = dir;
      dir = null;
      if (!d) return;
      try {
        rmSync(d, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
      } catch {
        // A file the OCR helper still holds open: it goes with the next clean-up of %TEMP%.
      }
    },
  };
}

const failure = (code, message) => ({ code, message });

/**
 * The watch. Injected:
 * - capture(width, { aspect, maxUiHeight }): the Warframe window as { status: 'ok', image } at `width` px wide, or
 *   for a read (width null) at the game's shape (`aspect`, from the last poll; null before one) and no bigger than a
 *   UI area of `maxUiHeight` (see readCaptureSize); or { status: 'no-game' } / { status: 'minimised' }. `image` is a
 *   nativeImage (getSize, toBitmap, crop, resize, toPNG).
 * - ocr: the OCR server ({ recognize(file, { timeoutMs }) }).
 * - send(channel, event): pushes { type: 'state', state } and { type: 'frame', frame } to the renderer.
 * - images: temp files ({ write(png) -> path, remove(path) }), see createTempImages.
 * - record({ png, result, frame }), optional: called after each read, for diagnostics (main.js's UF_WATCH_RECORD).
 * Returns { start(), stop(), readNow(), state() }: start, stop and state resolve to the state
 * { on, status: 'off'|'no-game'|'minimised'|'watching'|'reading'|'error', error, lastReadAt }; readNow to
 * { frame } or { error: { code, message } }. Nothing rejects.
 */
export function createRivenWatch({
  capture, ocr, send, images, now = Date.now, setTimeout: setTimer = globalThis.setTimeout,
  clearTimeout: clearTimer = globalThis.clearTimeout, log = () => {}, pollMs = POLL_MS, noGamePollMs = NO_GAME_POLL_MS,
  threshold = CHANGE_THRESHOLD, readTimeoutMs = READ_TIMEOUT_MS, record = null,
}) {
  let current = { on: false, status: 'off', error: null, lastReadAt: null };
  let sent = JSON.stringify(current);
  // Bumped by start() and stop(): a poll or read begun before then reports nothing.
  let gen = 0;
  let timer = null;
  let polling = false;
  let reading = null;
  let pollState = null;
  let failures = 0;
  let seq = 0;
  // The game window's width / height from the last poll: a read captures at that shape.
  let aspect = null;

  const snapshot = () => ({ ...current });

  function setState(patch) {
    current = { ...current, ...patch };
    const text = JSON.stringify(current);
    if (text === sent) return;
    sent = text;
    try {
      send(WATCH_EVENT, { type: 'state', state: snapshot() });
    } catch (e) {
      log(`riven-watch: ${e?.message ?? e}`);
    }
  }

  function schedule(ms) {
    clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      poll();
    }, ms);
  }

  function cancelPolls() {
    clearTimer(timer);
    timer = null;
  }

  async function grab(width) {
    try {
      return (await capture(width, width ? {} : { aspect, maxUiHeight: READ_UI_HEIGHT })) ?? { status: 'no-game' };
    } catch (e) {
      log(`riven-watch: capture failed: ${e?.message ?? e}`);
      return { status: 'no-game' };
    }
  }

  /** Waiting status for a capture that found no usable window. */
  const absent = shot => (shot.status === 'minimised' ? 'minimised' : 'no-game');

  async function poll() {
    if (!current.on || current.status === 'error' || polling) return;
    if (reading) {
      schedule(pollMs);
      return;
    }
    const g = gen;
    polling = true;
    try {
      const shot = await grab(THUMB_WIDTH);
      if (g !== gen) return;
      if (shot.status !== 'ok') {
        pollState = null;
        setState({ status: absent(shot) });
        return;
      }
      if (!reading) setState({ status: 'watching' });
      let stable = false;
      try {
        const { width, height } = shot.image.getSize();
        if (width > 0 && height > 0) aspect = width / height;
        pollState = nextPollState(pollState, frameSignature(shot.image.toBitmap(), width, height, watchRegion(width, height)), { threshold });
        stable = pollState.stable;
      } catch (e) {
        log(`riven-watch: signature failed: ${e?.message ?? e}`);
      }
      if (stable && !reading) await read();
    } finally {
      polling = false;
      // Whatever the generation: a stop() and start() while this poll ran found it busy and scheduled nothing, so a
      // watch that is on must never be left without a timer.
      if (current.on && current.status !== 'error' && (g === gen || !timer)) {
        schedule(current.status === 'no-game' || current.status === 'minimised' ? noGamePollMs : pollMs);
      }
    }
  }

  /** One read (a read already running is shared, never doubled). */
  function read() {
    reading ??= readFrame().finally(() => {
      reading = null;
    });
    return reading;
  }

  async function readFrame() {
    const g = gen;
    const started = now();
    const idle = () => (current.on ? 'watching' : 'off');
    setState({ status: 'reading' });
    let shot;
    let error = null;
    try {
      shot = await grab(null);
      if (shot.status !== 'ok') {
        if (g === gen) setState({ status: current.on ? absent(shot) : 'off' });
        return shot.status === 'minimised'
          ? { error: failure('game-minimized', 'The Warframe window is minimised. Bring it back on screen and try again.') }
          : { error: failure('game-not-found', 'No Warframe window is open.') };
      }
      const { width, height } = shot.image.getSize();
      const region = watchRegion(width, height);
      const scale = readScale(width, height);
      let img = shot.image.crop(region);
      if (scale !== 1) img = img.resize({ width: Math.round(region.width * scale), height: Math.round(region.height * scale), quality: 'best' });
      const png = img.toPNG();
      const file = await images.write(png);
      let result;
      try {
        result = await ocr.recognize(file, { timeoutMs: readTimeoutMs });
      } finally {
        await images.remove(file);
      }
      const pass = { region, scale };
      const lines = (result?.lines ?? []).map(line => ({
        text: String(line.text ?? ''),
        pass: 'riven',
        words: (line.words ?? []).map(word => mapBox(word, pass)),
      }));
      const frame = { seq: ++seq, at: now(), width, height, region, lines, ms: now() - started };
      // Diagnostics only (UF_WATCH_RECORD): the image that was read and what OCR made of it.
      if (record) await Promise.resolve().then(() => record({ png, result, frame })).catch(e => log(`riven-watch: record: ${e?.message ?? e}`));
      failures = 0;
      if (pollState) pollState = { ...pollState, pending: false };
      if (g === gen) {
        try {
          send(WATCH_EVENT, { type: 'frame', frame });
        } catch (e) {
          log(`riven-watch: ${e?.message ?? e}`);
        }
        setState({ status: idle(), error: null, lastReadAt: frame.at });
        // A read that worked while paused after errors resumes the watch.
        if (current.on && !timer && !polling) schedule(pollMs);
      }
      return { frame };
    } catch (e) {
      error = failure(String(e?.code ?? 'ocr-failed'), String(e?.message ?? e ?? 'Screenshot recognition failed.'));
      if (g === gen) {
        failures = LASTING_ERRORS.has(error.code) ? MAX_FAILURES : failures + 1;
        // The change is still unread: the next quiet poll tries again.
        if (pollState) pollState = { ...pollState, pending: true, quiet: 0 };
        if (current.on && failures >= MAX_FAILURES) {
          cancelPolls();
          setState({ status: 'error', error });
        } else {
          setState({ status: idle() });
        }
      }
      return { error };
    }
  }

  return {
    /** Switch watching on (or resume after errors); resolves to the state once the first poll has looked for the game. */
    async start() {
      if (current.on && current.status !== 'error') return snapshot();
      gen++;
      failures = 0;
      pollState = null;
      cancelPolls();
      // Set quietly: the first poll settles the status (often 'no-game') before anything is reported.
      current = { ...current, on: true, status: current.status === 'off' || current.status === 'error' ? 'watching' : current.status, error: null };
      await poll();
      // Report the switch even when the first poll left the status as it was.
      setState({});
      return snapshot();
    },
    /** Switch watching off: no more polls. A read in flight finishes but is not reported. */
    async stop() {
      gen++;
      cancelPolls();
      pollState = null;
      setState({ on: false, status: 'off', error: null });
      return snapshot();
    },
    /** Read the game window now, whatever changed; works while off too. */
    readNow: () => read(),
    state: async () => snapshot(),
  };
}
