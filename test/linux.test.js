// The app on Linux: text recognition with Tesseract (the recorded readings of the screenshots in fixtures/ocr, the line
// and box clean-up, the worker's life cycle) and the game capture helper's client under Wayland. No Electron.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LAYOUT, createTesseractOcr, linesOf } from '../src/main/ocr/tesseract-ocr.js';
import { brightTextFilter, eraseArt } from '../src/main/ocr/preprocess.js';
import { REPLY_FD, createReplyReader, createX11Capture, encodeReply, helperEnv, needsX11Helper } from '../src/main/ocr/x11-capture.js';
import { recognizeBuild } from '../src/shared/build-recognition.js';

const here = p => fileURLToPath(new URL(p, import.meta.url));
const dataPath = here('../core/data/data.json');
const tick = () => new Promise(r => setImmediate(r));

// ---------- recorded screenshots ----------

test('Tesseract readings of the recorded screenshots give the right weapon and mods', { skip: existsSync(dataPath) ? false : 'core submodule not checked out' }, () => {
  const data = JSON.parse(readFileSync(dataPath, 'utf8'));
  const files = readdirSync(here('./fixtures/ocr-tesseract/'));
  assert.ok(files.length >= 10);
  let ranks = 0;
  let ranksRight = 0;
  for (const file of files) {
    const { expected } = JSON.parse(readFileSync(here(`./fixtures/ocr/${file}`), 'utf8'));
    const result = recognizeBuild(JSON.parse(readFileSync(here(`./fixtures/ocr-tesseract/${file}`), 'utf8')), data);
    if (expected.weapon) assert.equal(result.weapon?.name, expected.weapon, file);
    expected.slots.forEach((want, i) => {
      if (want === 'unknown') return;
      const name = want && want !== 'riven' ? want.name : null;
      assert.equal(result.slots[i].name ?? null, name, `${file}: slot ${i + 1}`);
      if (!name) return;
      ranks++;
      if (result.slots[i].rank === want.rank) ranksRight++;
    });
    assert.equal(result.exilus?.name ?? null, expected.exilus?.name ?? null, `${file}: exilus`);
  }
  assert.ok(ranksRight / ranks >= 0.97, `ranks ${ranksRight}/${ranks}`);
});

// ---------- clean-up ----------

const word = (text, x0, y0, x1, y1, confidence = 90) => ({ text, confidence, bbox: { x0, y0, x1, y1 }, baseline: { x0, y0: 40, x1, y1: 40 } });
const page = words => ({ blocks: [{ paragraphs: [{ lines: [{ words }] }] }] });

test('lines: noise dropped, two cards on one line split, a box stretched by a mark above put right', () => {
  const lines = linesOf(page([word('Primed', 10, 20, 70, 40), word('Ravage', 78, 20, 140, 40), word('|', 200, 0, 203, 60, 5), word('Blaze', 260, 20, 320, 40)]));
  assert.deepEqual(lines.map(l => l.text), ['Primed Ravage', 'Blaze']);
  assert.deepEqual(lines[0].words[0], { text: 'Primed', x: 10, w: 60, y: 20, h: 20 });
  const [tall] = linesOf(page([word('Serration', 10, 2, 90, 40)]), 20);
  assert.deepEqual(tall.words[0], { text: 'Serration', x: 10, w: 80, y: 22, h: 18 });
  assert.deepEqual(linesOf({ blocks: null }), []);
});

test('card art: frames and large shapes are erased, letters stay', () => {
  const W = 200, H = 100;
  const bgra = Buffer.alloc(W * H * 4);
  const fill = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) bgra.fill(255, (y * W + x) * 4, (y * W + x) * 4 + 4); };
  fill(10, 10, 190, 12); // the frame's top edge
  fill(10, 10, 12, 90); // and its side
  fill(150, 30, 190, 80); // weapon art
  fill(60, 40, 64, 60); // a letter
  const out = eraseArt(brightTextFilter(bgra), W, H, 20);
  const at = (x, y) => out[(y * W + x) * 4];
  assert.equal(at(100, 11), 255);
  assert.equal(at(11, 70), 255);
  assert.equal(at(170, 50), 255);
  assert.equal(at(62, 50), 0);
});

// ---------- the recogniser ----------

function fakeLibrary({ recognize = async () => ({ data: page([word('Serration', 0, 20, 90, 40)]) }) } = {}) {
  const calls = { created: 0, ended: 0, layouts: [] };
  return {
    calls,
    loadLibrary: async () => ({
      langPath: '/data',
      createWorker: async (lang, oem, options) => {
        calls.created++;
        calls.options = options;
        return { setParameters: async p => calls.layouts.push(p.tessedit_pageseg_mode), recognize, terminate: async () => { calls.ended++; } };
      },
    }),
  };
}

test('recogniser: one worker for many images, the layout set only when it changes, closed on request', async () => {
  const lib = fakeLibrary();
  const ocr = createTesseractOcr({ loadLibrary: lib.loadLibrary });
  const [a] = await Promise.all([ocr.recognize('a.png'), ocr.recognize('b.png'), ocr.recognize('c.png', { layout: LAYOUT.block })]);
  assert.equal(a.lines[0].text, 'Serration');
  assert.equal(lib.calls.created, 1);
  assert.deepEqual(lib.calls.layouts, [LAYOUT.sparse, LAYOUT.block]);
  assert.equal(lib.calls.options.cacheMethod, 'none', 'nothing is downloaded or cached');
  assert.equal(lib.calls.options.langPath, '/data');
  ocr.close();
  await tick();
  assert.equal(lib.calls.ended, 1);
});

test('recogniser: a timeout, a failure and a start-up failure each have their code, and the next request starts afresh', async () => {
  let hang = true;
  const lib = fakeLibrary({ recognize: () => (hang ? new Promise(() => {}) : Promise.reject(new Error('broken image'))) });
  const ocr = createTesseractOcr({ loadLibrary: lib.loadLibrary });
  await assert.rejects(ocr.recognize('a.png', { timeoutMs: 20 }), e => e.code === 'timeout');
  hang = false;
  await assert.rejects(ocr.recognize('a.png'), e => e.code === 'ocr-failed' && /broken image/.test(e.message));
  assert.equal(lib.calls.created, 2);
  await assert.rejects(ocr.recognize(''), e => e.code === 'bad-image');
  const missing = createTesseractOcr({ loadLibrary: async () => { throw new Error('no data'); } });
  await assert.rejects(missing.recognize('a.png'), e => e.code === 'ocr-start-failed');
});

// ---------- the capture helper ----------

test('the helper is used only by a Wayland window on Linux, and runs without the Wayland session', () => {
  const env = { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':1' };
  assert.equal(needsX11Helper({ platform: 'linux', env, ozone: 'wayland' }), true);
  assert.equal(needsX11Helper({ platform: 'linux', env, ozone: 'x11' }), false);
  assert.equal(needsX11Helper({ platform: 'linux', env: { DISPLAY: ':0' } }), false);
  assert.equal(needsX11Helper({ platform: 'win32', env }), false);
  assert.deepEqual(helperEnv(env), { DISPLAY: ':1', XDG_SESSION_TYPE: 'x11' });
});

test('replies survive being cut anywhere', () => {
  const bytes = Buffer.concat([encodeReply({ found: true, width: 2, height: 1 }, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])), encodeReply({ found: false })]);
  for (const size of [1, 3, 7, bytes.length]) {
    const reader = createReplyReader();
    const got = [];
    for (let i = 0; i < bytes.length; i += size) got.push(...reader.push(bytes.subarray(i, i + size)));
    assert.equal(got.length, 2, `cut every ${size}`);
    assert.deepEqual([...got[0].pixels], [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual([got[1].head.found, got[1].pixels], [false, null]);
  }
});

function fakeHelper() {
  const started = [];
  const spawn = (command, args, options) => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdio = [proc.stdin, null, null, new PassThrough()];
    proc.kill = () => { proc.killed = true; };
    proc.asked = [];
    proc.stdin.on('data', d => proc.asked.push(JSON.parse(String(d))));
    proc.answer = (head, pixels) => proc.stdio[REPLY_FD].write(encodeReply(head, pixels));
    started.push({ proc, command, args, options });
    return proc;
  };
  return { spawn, started };
}

test('client: one helper for many captures, one at a time; a crash fails the capture and the next starts a new helper', async () => {
  const { spawn, started } = fakeHelper();
  const x = createX11Capture({ spawn, command: '/app', args: ['--uf-capture-helper'] });
  const first = x.capture({ width: 0, height: 0 });
  const second = x.capture({ width: 320, height: 320 });
  await tick();
  const { proc, options } = started[0];
  assert.equal(options.env.XDG_SESSION_TYPE, 'x11');
  assert.deepEqual(proc.asked, [{ width: 0, height: 0 }]);
  proc.answer({ found: true, width: 0, height: 0 });
  assert.equal((await first).found, true);
  await tick();
  proc.answer({ found: true, width: 1, height: 1 }, Buffer.from([9, 9, 9, 255]));
  assert.deepEqual([...(await second).pixels], [9, 9, 9, 255]);
  assert.equal(started.length, 1);
  const third = x.capture({ width: 320, height: 320 });
  await tick();
  proc.emit('exit', 1);
  await assert.rejects(third, /stopped/);
  const fourth = x.capture({ width: 0, height: 0 });
  await tick();
  assert.equal(started.length, 2);
  x.close();
  await assert.rejects(fourth, /closed/);
});
