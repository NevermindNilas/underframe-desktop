// Which text recognition reads (src/main/ocr/engine.js): both engines on Windows, Tesseract alone elsewhere, and the
// same list in the preload, which can't import it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createEngines, enginesFor, resolveEngine } from '../src/main/ocr/engine.js';

/** Fake recognisers that log what they read. */
function fakes() {
  const log = [];
  const make = name => () => {
    log.push(`start ${name}`);
    return { recognize: async file => { log.push(`${name} ${file}`); return { lines: [] }; }, close: () => log.push(`close ${name}`) };
  };
  return { log, create: { windows: make('windows'), tesseract: make('tesseract') } };
}

test('Windows has both engines, Windows OCR first; other systems only Tesseract', () => {
  assert.deepEqual(enginesFor('win32'), ['windows', 'tesseract']);
  assert.deepEqual(enginesFor('linux'), ['tesseract']);
  assert.equal(resolveEngine(null, 'win32'), 'windows');
  assert.equal(resolveEngine('tesseract', 'win32'), 'tesseract');
  assert.equal(resolveEngine('windows', 'linux'), 'tesseract');
  assert.equal(resolveEngine('nonsense', 'win32', 'tesseract'), 'tesseract');
});

test('Riven watch follows the picked engine; each starts on first use and all are closed', async () => {
  const { log, create } = fakes();
  const engines = createEngines({ create, platform: 'win32' });
  await engines.recognize('a');
  assert.equal(engines.set('tesseract'), 'tesseract');
  await engines.recognize('b');
  await engines.recognize('c');
  // One image with the other engine leaves the picked one; an unknown engine changes nothing.
  assert.equal(engines.resolve('windows'), 'windows');
  assert.equal(engines.resolve(null), 'tesseract');
  assert.equal(engines.set('nonsense'), 'tesseract');
  engines.close();
  assert.deepEqual(log, ['start windows', 'windows a', 'start tesseract', 'tesseract b', 'tesseract c', 'close windows', 'close tesseract']);
});

test('Linux never starts Windows OCR', async () => {
  const { log, create } = fakes();
  const engines = createEngines({ create, platform: 'linux' });
  assert.equal(engines.set('windows'), 'tesseract');
  await engines.recognize('a');
  assert.deepEqual(log, ['start tesseract', 'tesseract a']);
});

test('the preload offers the same engines', () => {
  const code = readFileSync(new URL('../src/main/preload.cjs', import.meta.url), 'utf8');
  for (const platform of ['win32', 'linux']) {
    let uf = null;
    const electron = { contextBridge: { exposeInMainWorld: (_name, api) => { uf = api; } }, ipcRenderer: { invoke() {}, on() {}, removeAllListeners() {} } };
    vm.runInNewContext(code, { require: () => electron, process: { platform, argv: [], env: {} } });
    assert.deepEqual([...uf.ocr.engines], enginesFor(platform), platform);
  }
});
