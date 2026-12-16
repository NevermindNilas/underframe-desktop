// The long-running OCR helper (src/main/ocr/ocr-server.js, docs/riven-watch-spec.md 2.2) against a fake child
// process and fake timers. UF_TEST_REAL_OCR=1 also runs windows-ocr.ps1 -Serve for real on rendered text (Windows).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn as realSpawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOcrServer } from '../src/main/ocr/ocr-server.js';

const tick = () => new Promise(r => setImmediate(r));

/** A fake child process: records stdin lines; reply(obj) answers one line; exit() ends it. */
function fakeChild() {
  const child = new EventEmitter();
  child.lines = [];
  child.killed = false;
  child.stdinEnded = false;
  child.stdin = Object.assign(new EventEmitter(), {
    write: data => {
      child.lines.push(...String(data).split('\n').filter(Boolean));
      return true;
    },
    end: () => {
      child.stdinEnded = true;
    },
  });
  child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.reply = obj => child.stdout.emit('data', `${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n`);
  child.exit = (code = 1) => child.emit('exit', code, null);
  child.kill = () => {
    if (child.killed) return;
    child.killed = true;
    queueMicrotask(() => child.emit('exit', null, 'SIGTERM'));
  };
  return child;
}

function fakeTimers() {
  const timers = new Set();
  return {
    setTimeout: (fn, ms) => {
      const t = { fn, ms };
      timers.add(t);
      return t;
    },
    clearTimeout: t => timers.delete(t),
    /** Fire every live timer of this delay. */
    fire(ms) {
      for (const t of [...timers]) {
        if (t.ms !== ms) continue;
        timers.delete(t);
        t.fn();
      }
    },
    has: ms => [...timers].some(t => t.ms === ms),
  };
}

function setup(options = {}) {
  const children = [];
  const calls = [];
  const timers = fakeTimers();
  const server = createOcrServer({
    spawn: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      const c = fakeChild();
      children.push(c);
      return c;
    },
    scriptPath: 'C:\\app\\windows-ocr.ps1',
    powershell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    platform: 'win32',
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    ...options,
  });
  return { server, children, calls, timers };
}

const RESULT = { lines: [{ text: 'CONFIRM', words: [{ text: 'CONFIRM', x: 1, y: 2, w: 3, h: 4 }] }], width: 100, height: 50, language: 'en-US' };

test('the helper starts on the first request, in serve mode, hidden', async () => {
  const { server, children, calls } = setup();
  assert.equal(calls.length, 0, 'nothing runs before the first request');
  const p = server.recognize('C:\\tmp\\1.png');
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(calls[0].args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\app\\windows-ocr.ps1', '-Language', 'en-US', '-Serve']);
  assert.equal(calls[0].opts.windowsHide, true);
  assert.deepEqual(children[0].lines, ['C:\\tmp\\1.png']);
  children[0].reply(RESULT);
  assert.deepEqual(await p, RESULT);
  server.close();
});

test('one request at a time, all through one helper', async () => {
  const { server, children, calls } = setup();
  const a = server.recognize('a.png');
  const b = server.recognize('b.png');
  await tick();
  assert.deepEqual(children[0].lines, ['a.png'], 'b waits for a');
  // An answer may arrive in pieces, with a byte-order mark first.
  children[0].stdout.emit('data', '\uFEFF{"lines":[],"width":1,');
  children[0].stdout.emit('data', '"height":2,"language":"en-US"}\r\n');
  assert.deepEqual(await a, { lines: [], width: 1, height: 2, language: 'en-US' });
  await tick();
  assert.deepEqual(children[0].lines, ['a.png', 'b.png']);
  children[0].reply(RESULT);
  assert.deepEqual(await b, RESULT);
  assert.equal(calls.length, 1);
  server.close();
});

test('a failed image rejects with its code and keeps the helper', async () => {
  const { server, children, calls } = setup();
  const a = server.recognize('missing.png');
  await tick();
  children[0].reply({ error: 'bad-image', message: 'The image could not be read.' });
  await assert.rejects(a, e => e.code === 'bad-image' && e.message === 'The image could not be read.');
  const b = server.recognize('b.png');
  await tick();
  children[0].reply(RESULT);
  assert.deepEqual(await b, RESULT);
  assert.equal(calls.length, 1);
  assert.equal(children[0].killed, false);
  server.close();
});

test('a timeout kills the helper; the next request starts a new one', async () => {
  const { server, children, calls, timers } = setup();
  const a = server.recognize('a.png', { timeoutMs: 5000 });
  await tick();
  timers.fire(5000);
  await assert.rejects(a, e => e.code === 'timeout' && /5 s/.test(e.message));
  assert.equal(children[0].killed, true);
  // A late answer from the dead helper is ignored.
  children[0].reply(RESULT);
  const b = server.recognize('b.png');
  await tick();
  assert.equal(calls.length, 2);
  children[1].reply(RESULT);
  assert.deepEqual(await b, RESULT);
  server.close();
});

test('a crash fails the request in flight with what the helper said; the next request restarts it', async () => {
  const { server, children, calls } = setup();
  const a = server.recognize('a.png');
  await tick();
  children[0].stderr.emit('data', 'Something broke\r\n');
  children[0].exit(1);
  await assert.rejects(a, e => e.code === 'ocr-failed' && /Something broke/.test(e.message));
  const b = server.recognize('b.png');
  await tick();
  assert.equal(calls.length, 2);
  children[1].reply(RESULT);
  assert.deepEqual(await b, RESULT);
  server.close();
});

test('a start-up failure keeps its code (no OCR language)', async () => {
  const { server, children } = setup();
  const a = server.recognize('a.png');
  await tick();
  // Written the one-shot way: no newline, then the helper exits.
  children[0].stdout.emit('data', '{"error":"no-ocr-language","message":"Add English (United States)."}');
  children[0].exit(2);
  await assert.rejects(a, e => e.code === 'no-ocr-language' && /English/.test(e.message));
});

test('no PowerShell: ocr-unavailable, from the error event or a throwing spawn', async () => {
  const { server, children } = setup();
  const a = server.recognize('a.png');
  await tick();
  children[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
  await assert.rejects(a, e => e.code === 'ocr-unavailable');

  const throwing = createOcrServer({
    spawn: () => {
      throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
    },
    scriptPath: 'x.ps1', powershell: 'powershell.exe', platform: 'win32',
  });
  await assert.rejects(throwing.recognize('a.png'), e => e.code === 'ocr-unavailable');
});

test('a garbled answer ends the helper (out of step) and fails the request', async () => {
  const { server, children, calls } = setup();
  const a = server.recognize('a.png');
  await tick();
  children[0].reply('WARNING: something that is not JSON');
  await assert.rejects(a, e => e.code === 'ocr-failed');
  assert.equal(children[0].killed, true);
  const b = server.recognize('b.png');
  await tick();
  assert.equal(calls.length, 2);
  children[1].reply(RESULT);
  await b;
  server.close();
});

test('the helper closes after idleMs unused; a request in between keeps it', async () => {
  const { server, children, calls, timers } = setup({ idleMs: 60_000 });
  const a = server.recognize('a.png');
  await tick();
  assert.equal(timers.has(60_000), false, 'no idle timer while busy');
  children[0].reply(RESULT);
  await a;
  assert.equal(timers.has(60_000), true);
  const b = server.recognize('b.png');
  await tick();
  assert.equal(timers.has(60_000), false, 'a request clears the idle timer');
  children[0].reply(RESULT);
  await b;
  timers.fire(60_000);
  assert.equal(children[0].killed, true);
  assert.equal(children[0].stdinEnded, true);
  const c = server.recognize('c.png');
  await tick();
  assert.equal(calls.length, 2, 'started again on demand');
  children[1].reply(RESULT);
  await c;
  server.close();
});

test('close() ends the helper and fails a request in flight', async () => {
  const { server, children } = setup();
  const a = server.recognize('a.png');
  await tick();
  server.close();
  await assert.rejects(a, e => e.code === 'ocr-failed');
  assert.equal(children[0].killed, true);
  server.close();
});

test('bad requests and other platforms are refused without a helper', async () => {
  const { server, calls } = setup();
  await assert.rejects(server.recognize(''), e => e.code === 'bad-image');
  await assert.rejects(server.recognize('a.png\nb.png'), e => e.code === 'bad-image');
  assert.equal(calls.length, 0);
  const { server: linux, calls: linuxCalls } = setup({ platform: 'linux' });
  await assert.rejects(linux.recognize('a.png'), e => e.code === 'unsupported-platform');
  assert.equal(linuxCalls.length, 0);
});

// Real Windows OCR: opt-in, because it needs Windows, an English OCR language and sharp.
const real = process.platform === 'win32' && process.env.UF_TEST_REAL_OCR === '1';
test('windows-ocr.ps1 -Serve answers two images with two results (real OCR)', { skip: !real && 'set UF_TEST_REAL_OCR=1 on Windows' }, async () => {
  const sharp = (await import('sharp')).default;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'uf-ocr-server-'));
  const here = path.dirname(fileURLToPath(import.meta.url));
  const server = createOcrServer({
    spawn: realSpawn,
    scriptPath: path.join(here, '..', 'src', 'main', 'ocr', 'windows-ocr.ps1'),
    powershell: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  });
  try {
    const files = [];
    for (const [i, text] of ['CONFIRM', 'SHOW RANKED'].entries()) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="200"><rect width="100%" height="100%" fill="#101418"/><text x="40" y="130" font-family="Segoe UI, Arial" font-size="72" fill="#f0e6d0">${text}</text></svg>`;
      const file = path.join(dir, `${i}.png`);
      await sharp(Buffer.from(svg)).png().toFile(file);
      files.push(file);
    }
    const first = await server.recognize(files[0]);
    const second = await server.recognize(files[1]);
    assert.equal(first.lines.map(l => l.text).join(' '), 'CONFIRM');
    assert.equal(second.lines.map(l => l.text).join(' '), 'SHOW RANKED');
    assert.equal(first.width, 900);
    await assert.rejects(server.recognize(path.join(dir, 'missing.png')), e => e.code === 'bad-image');
    assert.equal((await server.recognize(files[0])).lines[0].text, 'CONFIRM', 'still serving after a failed image');
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
