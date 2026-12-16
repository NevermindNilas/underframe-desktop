// The Windows OCR helper kept running for Riven watch (docs/riven-watch-spec.md 2.2). `windows-ocr.ps1 -Serve` loads
// WinRT and the recogniser once and then answers one image path per stdin line with one JSON line, so a read costs
// the recognition alone (tens of ms) instead of a PowerShell start-up (about 0.35 s) every time. One request at a
// time; the helper starts on the first request, is restarted after a crash or a timeout, and is closed after
// `idleMs` unused and on app quit. No Electron imports: `spawn` is injected, so tests drive a fake child process.

import { OcrError } from './ocr-error.js';

/** Per image, including the helper's start-up on the first one. */
export const SERVER_TIMEOUT_MS = 30_000;
/** The helper is closed after this long without a request. */
export const SERVER_IDLE_MS = 60_000;

const STDERR_KEEP = 2000;

/** The JSON of one helper line, or null (a byte-order mark and surrounding space are ignored). */
function parseLine(text) {
  try {
    return JSON.parse(String(text).replace(/^﻿/, '').trim());
  } catch {
    return null;
  }
}

/**
 * The OCR server: { recognize(file, { timeoutMs }) -> Promise<{ lines, width, height, language }>, close() }.
 * `spawn` is child_process.spawn (or a fake), `scriptPath` windows-ocr.ps1 on disk (unpacked from the asar),
 * `powershell` Windows PowerShell 5.1's path. recognize() rejects with an OcrError whose code is one of
 * unsupported-platform, bad-image, image-too-large, ocr-unavailable, no-ocr-language, ocr-failed or timeout, the
 * same codes as recognizeScreenshot. A failed image leaves the helper running; a crash, a garbled answer or a
 * timeout ends it and the next request starts a new one. close() ends the helper (a later request starts it again).
 */
export function createOcrServer({
  spawn, scriptPath, powershell, language = 'en-US', idleMs = SERVER_IDLE_MS, platform = process.platform,
  setTimeout: setTimer = globalThis.setTimeout, clearTimeout: clearTimer = globalThis.clearTimeout, log = () => {},
}) {
  let helper = null;
  let idle = null;
  let queue = Promise.resolve();

  /** Settle the request in flight (if any) exactly once. */
  function settle(h, fn) {
    const request = h.current;
    if (!request) return;
    h.current = null;
    clearTimer(request.timer);
    fn(request);
  }

  /** End a helper: it answers nothing more, and the request in flight (if any) fails with `error`. */
  function end(h, error = null) {
    if (h.dead) return;
    h.dead = true;
    if (helper === h) helper = null;
    if (error) settle(h, r => r.reject(error));
    try {
      h.proc.stdin?.end?.();
    } catch {}
    try {
      h.proc.kill?.();
    } catch {}
  }

  function onLine(h, text) {
    if (h.dead) return;
    if (!h.current) {
      log(`ocr-server: unexpected line from the helper: ${text.slice(0, 120)}`);
      return;
    }
    const parsed = parseLine(text);
    if (!parsed || typeof parsed !== 'object') {
      // Out of step with the helper: start a fresh one next time.
      end(h, new OcrError('ocr-failed', 'Windows OCR returned an unreadable result.'));
      return;
    }
    if (parsed.error) {
      settle(h, r => r.reject(new OcrError(String(parsed.error), String(parsed.message || 'Windows OCR failed.'))));
      return;
    }
    settle(h, r => r.resolve({
      lines: Array.isArray(parsed.lines) ? parsed.lines : [],
      width: parsed.width,
      height: parsed.height,
      language: parsed.language ?? null,
    }));
  }

  /** The helper ended on its own (or could not start): explain why to the request in flight. */
  function onExit(h, err) {
    if (h.dead) return;
    // A start-up failure (no WinRT, no OCR language) is written the one-shot way, without a newline.
    const parsed = parseLine(h.buffer);
    let error;
    if (parsed?.error) error = new OcrError(String(parsed.error), String(parsed.message || 'Windows OCR failed.'));
    else if (err?.code === 'ENOENT') error = new OcrError('ocr-unavailable', 'Windows PowerShell was not found, so Windows OCR cannot run.');
    else error = new OcrError('ocr-failed', `Windows OCR stopped: ${String(h.stderr || err?.message || 'the helper exited').trim().slice(0, 300)}`);
    end(h, error);
  }

  function start() {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Language', language, '-Serve'];
    const proc = spawn(powershell, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const h = { proc, buffer: '', stderr: '', current: null, dead: false };
    proc.stdout.setEncoding?.('utf8');
    proc.stdout.on('data', chunk => {
      h.buffer += String(chunk);
      let i;
      while ((i = h.buffer.indexOf('\n')) >= 0) {
        const line = h.buffer.slice(0, i);
        h.buffer = h.buffer.slice(i + 1);
        if (line.trim()) onLine(h, line);
      }
    });
    proc.stderr?.setEncoding?.('utf8');
    proc.stderr?.on('data', chunk => {
      h.stderr = (h.stderr + String(chunk)).slice(-STDERR_KEEP);
    });
    // A write after the helper died fails with EPIPE; the exit handler reports that.
    proc.stdin?.on?.('error', () => {});
    proc.on('error', e => onExit(h, e));
    proc.on('exit', () => onExit(h, null));
    return h;
  }

  function armIdle() {
    clearTimer(idle);
    idle = null;
    if (!helper || !(idleMs > 0)) return;
    idle = setTimer(() => {
      idle = null;
      if (helper && !helper.current) end(helper);
    }, idleMs);
  }

  async function recognizeNow(file, { timeoutMs = SERVER_TIMEOUT_MS } = {}) {
    if (platform !== 'win32') throw new OcrError('unsupported-platform', 'Screenshot recognition uses Windows OCR and only works on Windows.');
    const name = String(file ?? '');
    if (!name.trim() || /[\r\n]/.test(name)) throw new OcrError('bad-image', 'No image was given.');
    clearTimer(idle);
    idle = null;
    if (!helper) {
      try {
        helper = start();
      } catch (e) {
        throw e?.code === 'ENOENT'
          ? new OcrError('ocr-unavailable', 'Windows PowerShell was not found, so Windows OCR cannot run.')
          : new OcrError('ocr-failed', `Windows OCR could not start: ${String(e?.message ?? e).slice(0, 300)}`);
      }
    }
    const h = helper;
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimer(() => {
          end(h, new OcrError('timeout', `Windows OCR did not finish within ${Math.round(timeoutMs / 1000)} s.`));
        }, timeoutMs);
        h.current = { resolve, reject, timer };
        try {
          h.proc.stdin.write(`${name}\n`, 'utf8');
        } catch (e) {
          end(h, new OcrError('ocr-failed', `Windows OCR could not be reached: ${String(e?.message ?? e).slice(0, 300)}`));
        }
      });
    } finally {
      armIdle();
    }
  }

  return {
    /** Recognise one PNG or JPEG file: { lines: [{ text, words: [{ text, x, y, w, h }] }], width, height, language }. */
    recognize(file, options = {}) {
      const run = queue.then(() => recognizeNow(file, options));
      queue = run.catch(() => {});
      return run;
    },
    /** End the helper now (app quit); a request in flight fails with 'ocr-failed'. */
    close() {
      clearTimer(idle);
      idle = null;
      if (helper) end(helper, new OcrError('ocr-failed', 'Windows OCR was closed.'));
    },
  };
}
