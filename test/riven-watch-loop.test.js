// Riven watch's loop (src/main/riven-watch.js, docs/riven-watch-spec.md 2.2) with a fake game window, OCR server,
// temp files and clock: when it polls, when it reads, what it sends, and how it pauses after errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NO_GAME_POLL_MS, POLL_MS, READ_UI_HEIGHT, THUMB_WIDTH, WATCH_EVENT, createRivenWatch, createTempImages } from '../src/main/riven-watch.js';

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r));
};

/** A fake clock with timers: advance(ms) fires due timers in order, letting promises settle after each. */
function fakeClock() {
  let t = 0;
  let timers = [];
  return {
    now: () => t,
    setTimeout: (fn, ms) => {
      const timer = { fn, at: t + ms };
      timers.push(timer);
      return timer;
    },
    clearTimeout: timer => {
      timers = timers.filter(x => x !== timer);
    },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await flush();
        const next = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter(x => x !== next);
        t = next.at;
        next.fn();
      }
      t = end;
      await flush();
    },
    pending: () => timers.length,
  };
}

/** A fake nativeImage of a flat grey frame, recording crops and resizes. */
function fakeImage(width, height, grey, log) {
  return {
    getSize: () => ({ width, height }),
    toBitmap: () => Buffer.alloc(width * height * 4, grey),
    crop: rect => {
      log.push({ crop: rect });
      return fakeImage(rect.width, rect.height, grey, log);
    },
    resize: size => {
      log.push({ resize: size });
      return fakeImage(size.width, size.height, grey, log);
    },
    toPNG: () => Buffer.from(`png ${width}x${height}`),
  };
}

function setup({ game = 'no-game', record = null } = {}) {
  const clock = fakeClock();
  const screen = { status: game, grey: 30, throws: false };
  const captures = [];
  const captureOptions = [];
  const imageLog = [];
  const events = [];
  const files = { written: [], removed: [] };
  const ocrCalls = [];
  const ocr = {
    // Each call takes the next scripted answer: a result object, an Error (rejects) or 'hang'.
    script: [],
    recognize(file, options) {
      ocrCalls.push({ file, options });
      const next = ocr.script.shift() ?? { lines: [] };
      if (next === 'hang') return new Promise((resolve, reject) => { ocr.release = { resolve, reject }; });
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
  const watch = createRivenWatch({
    capture: async (width, options) => {
      captures.push(width);
      captureOptions.push(options);
      if (screen.hang) await new Promise(resolve => { screen.release = resolve; });
      if (screen.throws) throw new Error('capture broke');
      if (screen.status !== 'ok') return { status: screen.status };
      return { status: 'ok', image: width ? fakeImage(THUMB_WIDTH, 360, screen.grey, imageLog) : fakeImage(1920, 1080, screen.grey, imageLog) };
    },
    ocr,
    send: (channel, event) => {
      assert.equal(channel, WATCH_EVENT);
      events.push(event);
    },
    images: {
      write: async png => {
        const file = `C:\\tmp\\${files.written.length + 1}.png`;
        files.written.push({ file, png: String(png) });
        return file;
      },
      remove: async file => {
        files.removed.push(file);
      },
    },
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    record,
  });
  const states = () => events.filter(e => e.type === 'state').map(e => e.state.status);
  const frames = () => events.filter(e => e.type === 'frame').map(e => e.frame);
  return { clock, screen, captures, captureOptions, imageLog, events, files, ocr, ocrCalls, watch, states, frames };
}

const err = (code, message = code) => Object.assign(new Error(message), { code });

test('off until start(); without the game it checks every 3 s', async () => {
  const s = setup();
  await s.clock.advance(10_000);
  assert.equal(s.captures.length, 0);
  assert.deepEqual(await s.watch.state(), { on: false, status: 'off', error: null, lastReadAt: null });

  const state = await s.watch.start();
  assert.deepEqual(state, { on: true, status: 'no-game', error: null, lastReadAt: null });
  assert.deepEqual(s.states(), ['no-game'], 'one state event, already settled');
  assert.deepEqual(s.captures, [THUMB_WIDTH]);
  await s.clock.advance(NO_GAME_POLL_MS - 1);
  assert.equal(s.captures.length, 1);
  await s.clock.advance(1);
  assert.equal(s.captures.length, 2);
  assert.deepEqual(await s.watch.start(), { on: true, status: 'no-game', error: null, lastReadAt: null }, 'start twice is harmless');
  assert.equal(s.captures.length, 2);
});

test('a screen that changed and held still is read once at full size, boxes mapped to the frame', async () => {
  const s = setup({ game: 'ok' });
  s.ocr.script.push({ lines: [{ text: 'CONFIRM', words: [{ text: 'CONFIRM', x: 0, y: 0, w: 1700 / 1080 * 100, h: 1700 / 1080 * 20 }] }] });
  await s.watch.start();
  assert.deepEqual(s.states(), ['watching']);
  assert.equal(s.ocrCalls.length, 0, 'the first look only takes a signature');
  await s.clock.advance(POLL_MS);
  // Unchanged for one poll: read.
  assert.deepEqual(s.captures, [THUMB_WIDTH, THUMB_WIDTH, null]);
  assert.deepEqual(s.captureOptions[2], { aspect: THUMB_WIDTH / 360, maxUiHeight: READ_UI_HEIGHT }, 'the read is captured at the game\'s shape');
  assert.equal(s.ocrCalls.length, 1);
  assert.deepEqual(s.imageLog[0], { crop: { x: 384, y: 324, width: 1536, height: 724 } });
  assert.deepEqual(s.imageLog[1], { resize: { width: Math.round(1536 * 1700 / 1080), height: Math.round(724 * 1700 / 1080), quality: 'best' } });
  assert.equal(s.files.written[0].png, `png ${Math.round(1536 * 1700 / 1080)}x${Math.round(724 * 1700 / 1080)}`);
  assert.deepEqual(s.files.removed, [s.files.written[0].file], 'the temp image is removed after the read');
  assert.ok(s.ocrCalls[0].options.timeoutMs > 0);

  const [frame] = s.frames();
  assert.equal(frame.seq, 1);
  assert.equal(frame.width, 1920);
  assert.equal(frame.height, 1080);
  assert.deepEqual(frame.region, { x: 384, y: 324, width: 1536, height: 724 });
  assert.deepEqual(frame.lines, [{ text: 'CONFIRM', pass: 'riven', words: [{ text: 'CONFIRM', x: 384, y: 324, w: 100, h: 20 }] }]);
  assert.equal(typeof frame.ms, 'number');
  assert.deepEqual(s.states(), ['watching', 'reading', 'watching']);
  assert.equal((await s.watch.state()).lastReadAt, frame.at);

  // Nothing changes: no more reads.
  await s.clock.advance(5 * POLL_MS);
  assert.equal(s.ocrCalls.length, 1);
  // The screen changes (the cycle result appears), then holds: one more read.
  s.screen.grey = 120;
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 1, 'still moving');
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 2);
  assert.equal(s.frames()[1].seq, 2);
});

test('never two reads at once: polls wait while reading, readNow shares the read in flight', async () => {
  const s = setup({ game: 'ok' });
  s.ocr.script.push('hang');
  await s.watch.start();
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 1);
  const captured = s.captures.length;
  const now = s.watch.readNow();
  await s.clock.advance(10 * POLL_MS);
  assert.equal(s.captures.length, captured, 'no polls while reading');
  assert.equal(s.ocrCalls.length, 1);
  s.ocr.release.resolve({ lines: [] });
  const result = await now;
  assert.equal(result.frame.seq, 1);
  assert.equal(s.frames().length, 1, 'one frame for the shared read');
  await s.clock.advance(POLL_MS);
  assert.ok(s.captures.length > captured, 'polling goes on after the read');
});

test('readNow reads at once, whatever changed, and works while off', async () => {
  const s = setup({ game: 'ok' });
  const result = await s.watch.readNow();
  assert.equal(result.frame.seq, 1);
  assert.deepEqual(s.captures, [null]);
  assert.deepEqual(s.states(), ['reading', 'off']);
  assert.equal(s.frames().length, 1);
  await s.clock.advance(10 * POLL_MS);
  assert.deepEqual(s.captures, [null], 'reading now does not start the watch');

  s.screen.status = 'no-game';
  const missing = await s.watch.readNow();
  assert.equal(missing.error.code, 'game-not-found');
  s.screen.status = 'minimised';
  assert.equal((await s.watch.readNow()).error.code, 'game-minimized');
});

test('three OCR failures in a row pause the watch until start()', async () => {
  const s = setup({ game: 'ok' });
  s.ocr.script.push(err('ocr-failed'), err('timeout'), err('ocr-failed', 'Windows OCR failed: boom'));
  await s.watch.start();
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 1);
  // A failed read leaves the change pending: the next stable poll tries again.
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 2);
  assert.equal((await s.watch.state()).status, 'watching');
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 3);
  const paused = await s.watch.state();
  assert.deepEqual(paused, { on: true, status: 'error', error: { code: 'ocr-failed', message: 'Windows OCR failed: boom' }, lastReadAt: null });
  const captured = s.captures.length;
  await s.clock.advance(30 * POLL_MS);
  assert.equal(s.captures.length, captured, 'polling stopped');

  const resumed = await s.watch.start();
  assert.equal(resumed.status, 'watching');
  assert.equal(resumed.error, null);
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 4, 'reading again after Retry');
  assert.equal(s.frames().length, 1);
});

test('a missing OCR language pauses at once; a successful read resumes', async () => {
  const s = setup({ game: 'ok' });
  s.ocr.script.push(err('no-ocr-language', 'Add English'));
  await s.watch.start();
  await s.clock.advance(POLL_MS);
  assert.deepEqual(await s.watch.state(), { on: true, status: 'error', error: { code: 'no-ocr-language', message: 'Add English' }, lastReadAt: null });
  const captured = s.captures.length;
  await s.clock.advance(5 * POLL_MS);
  assert.equal(s.captures.length, captured);
  // The user added the language and pressed Read now.
  const result = await s.watch.readNow();
  assert.ok(result.frame);
  assert.equal((await s.watch.state()).status, 'watching');
  await s.clock.advance(POLL_MS);
  assert.ok(s.captures.length > captured + 1, 'polling resumed');
});

test('stop() stops polling; a read in flight is not reported', async () => {
  const s = setup({ game: 'ok' });
  s.ocr.script.push('hang');
  await s.watch.start();
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 1);
  assert.deepEqual(await s.watch.stop(), { on: false, status: 'off', error: null, lastReadAt: null });
  s.ocr.release.resolve({ lines: [] });
  await s.clock.advance(10 * POLL_MS);
  assert.equal(s.frames().length, 0);
  assert.equal(s.states().at(-1), 'off');
  const captured = s.captures.length;
  await s.clock.advance(10 * POLL_MS);
  assert.equal(s.captures.length, captured);
  assert.equal(s.clock.pending(), 0, 'no timers left behind');
});

test('off and straight back on while a poll is still reading: polling goes on', async () => {
  const s = setup({ game: 'ok' });
  s.ocr.script.push('hang');
  await s.watch.start();
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 1, 'a poll is awaiting its read');
  await s.watch.stop();
  const restarted = s.watch.start();
  s.ocr.release.resolve({ lines: [] });
  assert.equal((await restarted).on, true);
  await s.clock.advance(POLL_MS);
  assert.ok(s.clock.pending() > 0, 'a poll is scheduled');
  const captured = s.captures.length;
  s.screen.grey = 120;
  await s.clock.advance(3 * POLL_MS);
  assert.ok(s.captures.length > captured, 'polling resumed');
  assert.equal(s.ocrCalls.length, 2, 'and the next change is read');
  assert.equal((await s.watch.state()).status, 'watching');
});

test('off and straight back on while a poll is still capturing: polling goes on', async () => {
  const s = setup({ game: 'ok' });
  await s.watch.start();
  s.screen.hang = true;
  await s.clock.advance(POLL_MS);
  assert.ok(s.screen.release, 'a capture is in flight');
  await s.watch.stop();
  const restarted = s.watch.start();
  s.screen.hang = false;
  s.screen.release();
  await restarted;
  const captured = s.captures.length;
  await s.clock.advance(3 * POLL_MS);
  assert.ok(s.captures.length >= captured + 2, 'polling resumed');
  assert.equal(s.clock.pending(), 1, 'one poll timer, never two');
});

test('minimised and broken captures wait 3 s; the game coming back is read', async () => {
  const s = setup({ game: 'minimised' });
  await s.watch.start();
  assert.equal((await s.watch.state()).status, 'minimised');
  s.screen.status = 'ok';
  s.screen.throws = true;
  await s.clock.advance(NO_GAME_POLL_MS);
  assert.equal((await s.watch.state()).status, 'no-game', 'a capture that throws counts as no game');
  s.screen.throws = false;
  await s.clock.advance(NO_GAME_POLL_MS);
  assert.equal((await s.watch.state()).status, 'watching');
  await s.clock.advance(POLL_MS);
  assert.equal(s.ocrCalls.length, 1, 'the screen showing when the game came back is read');
});

test('temp images live in one private folder and are removed', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'uf-watch-test-'));
  try {
    const images = createTempImages(base);
    const a = await images.write(Buffer.from('a'));
    const b = await images.write(Buffer.from('b'));
    assert.equal(path.dirname(a), path.dirname(b));
    assert.notEqual(a, b);
    await images.remove(a);
    await assert.rejects(stat(a));
    await images.close();
    assert.deepEqual(await readdir(base), []);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('UF_WATCH_RECORD: each read hands over its image, the OCR result and the frame; a failing recorder changes nothing', async () => {
  const saved = [];
  const s = setup({ game: 'ok', record: async r => saved.push(r) });
  s.ocr.script.push({ lines: [{ text: 'CONFIRM', words: [] }], width: 10, height: 10 });
  const { frame } = await s.watch.readNow();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].frame, frame);
  assert.equal(saved[0].result.lines[0].text, 'CONFIRM');
  assert.ok(saved[0].png);
  const broken = setup({ game: 'ok', record: () => { throw new Error('disk full'); } });
  assert.equal((await broken.watch.readNow()).frame.seq, 1);
});
