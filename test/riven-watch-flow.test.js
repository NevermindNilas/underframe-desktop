// Riven watch's renderer flow (src/renderer/riven-watch-flow.js, docs/riven-watch-spec.md 2.3) in node, on the app
// controller with stand-ins for window.uf (the watcher and warframe.market in main) and the bits of DOM it touches:
// syncing a paused watch, Read now finding nothing, the OCR-language error clearing, prices off dropping queued
// searches, a rate-limited catalogue retried, and Undo of Clear keeping the rolls read since.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const coreDir = fileURLToPath(new URL('../core/', import.meta.url));
const haveCore = existsSync(coreDir + 'data/data.json') && existsSync(coreDir + 'manifest.json');
const opts = { skip: haveCore ? false : 'core/ (Underframe data) is not checked out' };

// ---------- stand-ins ----------

const ocr = { engine: null };
const watch = { starts: 0, state: null, readNow: null, onEvent: null };
const market = { catalog: [], cancels: [], auctions: 0 };
const fakeUf = {
  smoke: false,
  scenes: false,
  backdrop: 'solid',
  appInfo: async () => ({ version: 'test' }),
  checkUpstream: async () => ({ outdated: false }),
  builds: { list: async () => [], save: async b => ({ ...b, id: 'id-1' }), remove: async () => {} },
  openExternal: async () => true,
  onCloseRequest: () => {},
  closeAnswer: async () => {},
  ocr: { engines: ['windows', 'tesseract'], setEngine: async e => { ocr.engine = e; return e; } },
  rivenWatch: {
    start: async () => { watch.starts++; return { on: true, status: 'watching', error: null, lastReadAt: null }; },
    stop: async () => ({ on: false, status: 'off', error: null, lastReadAt: null }),
    readNow: async () => watch.readNow(),
    state: async () => watch.state,
    onEvent: fn => { watch.onEvent = fn; },
  },
  market: {
    catalog: async () => market.catalog.shift() ?? { error: { code: 'offline', message: 'offline' } },
    rivenAuctions: async () => { market.auctions++; return { error: { code: 'offline', message: 'offline' } }; },
    cancel: async options => { market.cancels.push(options); return { cancelled: 0 }; },
    status: async () => ({ backoffUntil: null, unavailable: false }),
  },
};

class FakeWorker {
  postMessage(msg) {
    setTimeout(() => this.onmessage?.({ data: { id: msg.id, ok: true, ...(msg.type === 'simulate' ? { results: msg.seeds.map(() => ({ avgDps: 1000, ttk: '2.50s', avgHit: 100, firstHitDamage: 90 })) } : {}) } }), 0);
  }
  terminate() {}
}

const body = { tagName: 'BODY' };
globalThis.window = { uf: fakeUf, addEventListener() {}, removeEventListener() {} };
globalThis.document = { body, activeElement: body, querySelector: () => null, querySelectorAll: () => [] };
globalThis.requestAnimationFrame = cb => setTimeout(cb, 0);
globalThis.CSS = { escape: s => s };
globalThis.Worker = FakeWorker;
globalThis.fetch = async url => {
  const file = url === '/core/manifest.json' ? 'manifest.json' : 'data/data.json';
  const buf = readFileSync(coreDir + file);
  return new Response(buf, { headers: { 'content-length': String(buf.length) } });
};

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

let C;
let F;
const toasts = [];
before(async () => {
  if (!haveCore) return;
  C = await import('../src/renderer/controller.js');
  F = await import('../src/renderer/riven-watch-flow.js');
  C.onToast(t => toasts.push(t));
  await C.boot({ onReady: async () => {} });
  assert.equal(C.store.get().phase, 'ready', C.store.get().error);
});

const rw = () => C.store.get().rivenWatch;
const patch = p => C.store.set(s => ({ rivenWatch: { ...s.rivenWatch, ...p } }));
const lastToast = () => toasts.filter(t => t.title).at(-1);

test('a watch paused after errors is shown as paused after a reload, not as off', opts, async () => {
  patch({ on: false, status: 'off', error: null });
  watch.state = { on: true, status: 'error', error: { code: 'ocr-failed', message: 'Windows OCR failed: boom' }, lastReadAt: null };
  await F.syncRivenWatch();
  assert.equal(rw().on, true);
  assert.equal(rw().status, 'error');
  assert.equal(rw().error.code, 'ocr-failed');
  // An IPC failure (an error alone) changes nothing.
  watch.state = { error: { code: 'watch-failed', message: 'x' } };
  await F.syncRivenWatch();
  assert.equal(rw().status, 'error');
  patch({ on: false, status: 'off', error: null });
});

test('picking Tesseract resumes a watch paused because Windows OCR lacks its language', opts, async () => {
  assert.equal(C.store.get().ui.ocrEngine, 'windows');
  assert.equal(ocr.engine, 'windows', 'main is told the engine at start');
  patch({ on: true, status: 'error', error: { code: 'no-ocr-language', message: 'x' } });
  const { starts } = watch;
  await C.actions.setOcrEngine('tesseract');
  await tick(5);
  assert.equal(ocr.engine, 'tesseract');
  assert.equal(C.store.get().ui.ocrEngine, 'tesseract');
  assert.equal(watch.starts, starts + 1);
  assert.equal(rw().error, null);
  assert.equal(rw().status, 'watching');
  // Not an engine here: nothing changes.
  await C.actions.setOcrEngine('other');
  assert.equal(ocr.engine, 'tesseract');
  await C.actions.setOcrEngine('windows');
  patch({ on: false, status: 'off', error: null });
});

test('Read now on a screen with no riven says so, with what was read', opts, async () => {
  const frame = { seq: 41, at: Date.now(), width: 1920, height: 1080, region: { x: 0, y: 0, width: 1920, height: 1080 }, ms: 5, lines: [{ text: 'ARSENAL', pass: 'riven', words: [{ text: 'ARSENAL', x: 100, y: 100, w: 120, h: 20 }] }] };
  watch.readNow = async () => {
    // Main sends the frame as an event before it answers.
    watch.onEvent?.({ type: 'frame', frame });
    return { frame };
  };
  const before = toasts.length;
  assert.equal(await F.readNow(), false);
  assert.equal(toasts.length, before + 1, 'one toast');
  assert.equal(lastToast().title, 'No riven was found on the game screen.');
  assert.match(lastToast().body, /ARSENAL/);
});

test('a read that works clears a missing-OCR-language error, unless main is paused on it', opts, async () => {
  const frame = { seq: 42, at: Date.now(), width: 1920, height: 1080, region: { x: 0, y: 0, width: 1920, height: 1080 }, ms: 5, lines: [] };
  watch.readNow = async () => ({ frame });
  patch({ on: false, status: 'off', error: { code: 'no-ocr-language', message: 'Add English' } });
  await F.readNow();
  assert.equal(rw().error, null);
  patch({ on: true, status: 'error', error: { code: 'no-ocr-language', message: 'Add English' } });
  await F.readNow();
  assert.equal(rw().error.code, 'no-ocr-language', 'main says when it resumes');
  patch({ on: false, status: 'off', error: null });
});

test('prices off drops every search still queued in main', opts, async () => {
  market.cancels.length = 0;
  F.setPricesOn(false);
  assert.deepEqual(market.cancels, [{ keep: [] }]);
  F.setPricesOn(true);
  await tick(10);
});

test('a rate-limited catalogue is fetched again at the time given', opts, async () => {
  patch({ catalog: { status: 'idle', weapons: [], error: null, at: 0 } });
  market.catalog = [{ error: { code: 'rate-limited', message: 'slow down', retryAt: Date.now() } }, { weapons: [{ slug: 'braton', name: 'Braton' }], attributes: [], fetchedAt: Date.now() }];
  F.setPricesOn(false);
  F.setPricesOn(true);
  await tick(50);
  assert.equal(rw().catalog.status, 'error');
  assert.equal(rw().catalog.error.code, 'rate-limited');
  await tick(1700);
  assert.equal(rw().catalog.status, 'done', 'retried at retryAt');
  assert.equal(market.catalog.length, 0);
});

test('Undo of Clear puts the cleared rolls back under the rolls read since', opts, async () => {
  const roll = (id, cycle, kuva) => ({ id, at: cycle, riven: null, signature: id, weapon: 'Braton', kept: null, kuva, kuvaFrom: 'session', cycle });
  patch({ session: { before: null, after: null, history: [roll('b', 2, 1000), roll('a', 1, 900)], cycles: 2, kuva: 1900, lastSingle: null, pending: null } });
  assert.equal(F.clearHistory(), true);
  const undo = lastToast().action;
  assert.equal(undo.label, 'Undo');
  assert.deepEqual([rw().session.history.length, rw().session.cycles, rw().session.kuva], [0, 0, 0]);
  // One more cycle is read after the clear.
  patch({ session: { ...rw().session, history: [roll('c', 1, 1200)], cycles: 1, kuva: 1200 } });
  undo.run();
  const s = rw().session;
  assert.deepEqual(s.history.map(r => r.id), ['c', 'b', 'a']);
  assert.equal(s.history[0].cycle, 3, 'numbered on from the cleared rolls');
  assert.deepEqual([s.cycles, s.kuva], [3, 3100]);
});
