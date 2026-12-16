// Riven watch in the app (docs/riven-watch-spec.md 2.3): turning the watcher on and off, the frames main reads from
// the Warframe window (or a screenshot) through readWatchFrame and the session reducer, the rank in use, prices
// from warframe.market through main, the polite "New roll" announcement, saving a roll to the user's rivens and
// testing both rolls in the open build. Grades are not stored: watchView() computes them, memoised.
//
// store.rivenWatch: { on, status: 'off'|'no-game'|'minimised'|'watching'|'reading'|'error', error, lastReadAt,
// frame: readWatchFrame result | null, frameAt, session: advanceSession state, rank: 'auto' | 0..8,
// rankUsed: { rank, from: 'show-ranked'|'fit'|'user'|'default' }, pricesOn, prices: { [queryKey]: { status:
// 'loading'|'done'|'error', summary, error, fetchedAt, url } }, catalog: { status: 'idle'|'loading'|'done'|'error',
// weapons, error, at }, imageBusy }.
import { gradeRiven, inferRivenRank, compareGraded } from '../shared/riven-grade.js';
import { auctionQuery, marketSearchUrl, queryKey, summarizeAuctions } from '../shared/riven-market.js';
import { advanceSession, emptySession, readWatchFrame, restoreHistory, rivenSignature } from '../shared/riven-watch.js';
import * as RV from '../shared/rivens.js';
import { uf } from './platform.js';
import { actions, announce, notify, setUi, store, storeRivenLibraryFor } from './controller.js';
import { ERRORS, prepareImage } from './ocr-import.js';
import { imageFrom } from './riven-tools-flow.js';
import {
  PRICE_FRESH_MS, chooseRank, frameKey, newRollSentence, normalizeRankPref, priceOf, rankedRiven, rollStats, verdictInfo,
} from './riven-watch-view.js';

const errorText = e => e?.message ?? String(e);
/** How long the "New roll" announcement waits for the new roll's price before it is said without one. */
const ANNOUNCE_WAIT_MS = 6000;
/** A failed catalogue fetch is tried again on the next frame after this long. */
const CATALOG_RETRY_MS = 60_000;

const rw = () => store.get().rivenWatch;
const patch = p => store.set(s => ({ rivenWatch: { ...s.rivenWatch, ...p } }));
const setPrice = (key, entry) => store.set(s => ({ rivenWatch: { ...s.rivenWatch, prices: { ...s.rivenWatch.prices, [key]: entry } } }));

/** The open build's weapon when it takes rivens: the hint readWatchFrame uses when the screen names no weapon. */
function hintWeapon(s) {
  const w = s.ctx?.weaponByName.get(s.build?.weaponName) ?? null;
  return RV.canTakeRiven(w) ? w : null;
}

// ---------- the view (grades computed here, not stored) ----------

/** A session's before/after/lastSingle as a roll-like object ({ riven, signature, ... }), whatever shape it has. */
function asRoll(x) {
  if (!x) return null;
  if (x.isRiven) return { riven: x, signature: rivenSignature(x) };
  if (!x.riven) return null;
  return x.signature ? x : { ...x, signature: rivenSignature(x.riven) };
}

/** The data weapon a roll is for: its own, the frame's, or the build's hint. */
function weaponOfRoll(ctx, roll, frame, hint) {
  const w = roll?.weapon ?? frame?.weapon ?? null;
  const named = typeof w === 'string' ? ctx.weaponByName.get(w) : w;
  if (named) return named;
  const family = roll?.riven?.family;
  if (hint && family && RV.rivenFamily(hint.name) === family) return hint;
  return family ? ctx.weapons.find(x => RV.rivenFamily(x.name) === family && RV.canTakeRiven(x)) ?? null : null;
}

const gradeCache = new Map();
/** gradeRiven, memoised on what it depends on (the stats, the weapon and the rank). Null when it can't grade. */
function gradeOf(ctx, roll, weapon, rank) {
  if (!roll?.riven || !weapon) return null;
  const key = `${roll.signature}|${weapon.name}|${rank}`;
  if (gradeCache.has(key)) return gradeCache.get(key);
  let graded = null;
  try {
    graded = gradeRiven(rollStats(roll.riven), ctx.data, weapon, { rank, disposition: RV.RIVEN_DEFAULT_DISPOSITION });
  } catch (e) {
    console.warn('riven watch: grading failed', e);
  }
  if (gradeCache.size > 300) gradeCache.clear();
  gradeCache.set(key, graded);
  return graded;
}

/**
 * What the card of a roll showed: the frame on screen's card when it is there (with what wasn't read), else what the
 * session kept of it ({ title, mr, rerolls }).
 */
function cardOf(frame, roll) {
  const onScreen = (frame?.cards ?? []).find(c => c.riven && rivenSignature(c.riven) === roll.signature);
  return onScreen ?? { title: roll.title ?? '', mr: roll.mr ?? null, rerolls: roll.rerolls ?? null, unread: [] };
}

let viewMemo = { args: [], value: null };
/**
 * Everything the tab shows, from the store: { current, next, verdict, history, session, rankUsed } where current and
 * next are { side: 'before'|'after', roll, riven, card, weapon, graded, query, key, entry, url, price } or null.
 * Memoised on the store slices it reads, so a selector can call it on every render.
 */
export function watchView(s = store.get()) {
  const w = s.rivenWatch;
  const args = [s.ctx, s.build?.weaponName, s.rivenTool?.status, w.session, w.frame, w.rankUsed, w.prices, w.catalog, w.pricesOn];
  if (viewMemo.value && args.every((a, i) => a === viewMemo.args[i])) return viewMemo.value;
  const value = s.ctx ? buildView(s, w) : null;
  viewMemo = { args, value };
  return value;
}

function sideView(s, w, roll, side, hint) {
  if (!roll) return null;
  const ctx = s.ctx;
  const rank = w.rankUsed?.rank ?? RV.RIVEN_MAX_RANK;
  const weapon = weaponOfRoll(ctx, roll, w.frame, hint);
  const graded = gradeOf(ctx, roll, weapon, rank);
  let query = null;
  if (w.catalog?.status === 'done') {
    try { query = auctionQuery(roll.riven, w.catalog.weapons); } catch { query = null; }
  }
  const key = query ? queryKey(query) : null;
  const entry = key ? w.prices[key] : undefined;
  return {
    side, roll, riven: roll.riven, card: cardOf(w.frame, roll), weapon, graded, rank, query, key, entry,
    url: entry?.url ?? (query ? marketSearchUrl(query) : null),
    price: entry?.summary ? priceOf(entry.summary) : null,
  };
}

function buildView(s, w) {
  const session = w.session ?? emptySession();
  const hint = hintWeapon(s);
  const before = asRoll(session.before);
  const after = asRoll(session.after);
  const single = asRoll(session.lastSingle);
  // A cycle result: the old and the new roll. One card (the cycle was confirmed, or a riven seen before cycling):
  // the session makes it `before`, and the new roll waits for the next cycle.
  const current = sideView(s, w, before ?? single, 'before', hint);
  const next = before && after ? sideView(s, w, after, 'after', hint) : null;
  let verdict = null;
  if (current?.graded && next?.graded) {
    let cmp = null;
    try { cmp = compareGraded(current.graded, next.graded, { priceA: current.price, priceB: next.price }); } catch { cmp = null; }
    verdict = verdictInfo(cmp);
    if (verdict) verdict = { ...verdict, ...testBlockOf(s, current) };
  }
  const history = (session.history ?? []).map((r, i, all) => {
    const roll = asRoll(r);
    const view = sideView(s, w, roll, 'history', hint);
    // The kuva of that cycle: the session's estimate, else the cost table by its place in the session.
    return { ...view, id: r.id ?? `${i}`, at: r.at, kept: r.kept ?? null, kuva: r.kuva ?? null, index: r.cycle ?? all.length - i };
  });
  return { current, next, verdict, history, session, rankUsed: w.rankUsed };
}

/** Whether "Test both in my build" can run: { canTest, testBlock } (the open build must be the riven's family). */
function testBlockOf(s, current) {
  const weapon = s.ctx.weaponByName.get(s.build?.weaponName);
  const family = current?.riven?.family;
  if (!s.build || !weapon) return { canTest: false, testBlock: 'Open a build first.' };
  if (!RV.canTakeRiven(weapon)) return { canTest: false, testBlock: `${weapon.name} takes no riven.` };
  if (family && RV.rivenFamily(weapon.name) !== family) return { canTest: false, testBlock: `The open build is ${weapon.name}. Open a ${family} build to test these rolls in it.` };
  if (s.rivenTool?.status === 'running') return { canTest: false, testBlock: 'A riven tool is running on the build.' };
  return { canTest: true, testBlock: null };
}

// ---------- watching ----------

let listening = false;
/** The last frame from main that went through handleFrame, by its seq, and what it read (readNow's reply reuses it). */
let lastMainFrame = { seq: null, result: null };

/** A frame from main (an event, or readNow's reply) through handleFrame once: the same seq again gives the same result. */
function mainFrame(frame) {
  if (frame.seq != null && frame.seq === lastMainFrame.seq) return lastMainFrame.result;
  const result = handleFrame(frame);
  lastMainFrame = { seq: frame.seq ?? null, result };
  return result;
}

/** Follow main's watcher events (once). Watching is off at every start; this only listens. */
export function ensureListening() {
  if (listening || !uf.rivenWatch?.onEvent) return;
  listening = true;
  uf.rivenWatch.onEvent(e => {
    if (e?.type === 'state') applyState(e.state);
    else if (e?.type === 'frame' && e.frame) mainFrame(e.frame);
  });
}

/** A watch state from main, as opposed to an IPC failure ({ error } alone): the state has its own `error` field. */
const isWatchState = st => Boolean(st) && typeof st === 'object' && ('on' in st || 'status' in st);

/** Whether the status line's error is a missing OCR language (or OCR), which the next successful read disproves. */
const ocrSetupError = e => ['no-ocr-language', 'ocr-unavailable'].includes(e?.code);

/** After a read that worked: forget a missing-OCR-language error, unless main is paused on it (its state says). */
function clearOcrSetupError() {
  const w = rw();
  if (ocrSetupError(w.error) && w.status !== 'error') patch({ error: null });
}

function applyState(st) {
  if (!st || typeof st !== 'object') return;
  const on = Boolean(st.on);
  patch({ on, status: st.status ?? (on ? 'watching' : 'off'), error: st.error ?? null, lastReadAt: st.lastReadAt ?? rw().lastReadAt });
}

/** Sync with main once the tab shows (after a reload of the window main may still be watching). */
export async function syncRivenWatch() {
  ensureListening();
  try {
    const st = await uf.rivenWatch?.state?.();
    const state = st?.state ?? st;
    if (isWatchState(state)) applyState(state);
  } catch { /* the state comes with the next event */ }
}

/** Turn watching on: main polls the Warframe window and sends a frame for each riven screen it reads. */
export async function startWatch() {
  if (!uf.rivenWatch?.start) {
    notify({ intent: 'info', title: 'Riven watch needs the desktop app.' });
    return false;
  }
  ensureListening();
  patch({ on: true, status: 'watching', error: null });
  if (rw().pricesOn) ensureCatalog();
  let r;
  try { r = await uf.rivenWatch.start(); } catch (e) { r = { error: { code: 'failed', message: errorText(e) } }; }
  if (r?.error) {
    patch({ on: false, status: 'off', error: r.error });
    notify({ intent: 'error', title: "Couldn't start watching Warframe.", body: r.error.message ?? null });
    return false;
  }
  if (isWatchState(r?.state ?? r)) applyState(r.state ?? r);
  announce("Watching Warframe. Open a riven's Cycle screen.");
  return true;
}

/** Another text recognition was picked: errors of the old one no longer count, and a watch paused on them resumes. */
export function engineChanged() {
  const w = rw();
  if (w.on && w.status === 'error') startWatch();
  else if (w.error) patch({ error: null });
}

/** Turn watching off. The rolls and the history stay; price searches queued for rolls no longer on screen are dropped. */
export async function stopWatch() {
  patch({ on: false, status: 'off', error: null });
  cancelPrices({ keepOnScreen: true });
  try { await uf.rivenWatch?.stop?.(); } catch { /* it stops with the app anyway */ }
  announce('Stopped watching Warframe.');
  return true;
}

/** Read the Warframe window now, whether or not it changed. */
export async function readNow() {
  if (!uf.rivenWatch?.readNow) {
    notify({ intent: 'info', title: 'Reading the game window needs the desktop app.', body: 'Use Read a screenshot instead.' });
    return false;
  }
  ensureListening();
  let r;
  try { r = await uf.rivenWatch.readNow(); } catch (e) { r = { error: { code: 'failed', message: errorText(e) } }; }
  if (r?.error) {
    const code = r.error.code ?? '';
    const copy = ERRORS[code];
    const body = code.startsWith('game-') ? "Open a riven's Cycle screen in Warframe and try again." : copy?.body ?? r.error.message ?? null;
    notify({ intent: copy ? 'warning' : 'error', title: copy?.title ?? "Couldn't read the game window.", body });
    if (['no-ocr-language', 'ocr-unavailable'].includes(code)) patch({ error: r.error });
    return false;
  }
  clearOcrSetupError();
  // The frame also comes as an event (handled once, by its seq); what it read decides what to say.
  const result = r?.frame ? mainFrame(r.frame) : { read: false };
  if (!result.read) {
    const text = (r?.frame?.lines ?? []).map(l => l.text).join(' · ').slice(0, 240);
    notify({
      intent: 'warning', title: 'No riven was found on the game screen.',
      body: `Open a riven's Cycle screen with the English client, and play in borderless or windowed mode (exclusive full screen captures black).${text ? ` Read: ${text}` : ' No text was found.'}`,
    });
    return false;
  }
  return true;
}

/**
 * Read a screenshot the same way (docs/riven-watch-spec.md 1: "Read a screenshot"): a file from the dialog, the
 * clipboard's image, a dropped `blob`, or given `bytes` (smoke). Says in a toast when no riven was found.
 */
export async function readImage({ source = 'file', bytes = null, blob = null } = {}) {
  if (rw().imageBusy) return false;
  const image = blob ?? await imageFrom(source, bytes);
  if (!image) return false;
  patch({ imageBusy: true });
  announce('Reading the riven…');
  try {
    let ocr;
    try {
      const prepared = await prepareImage(image);
      ocr = await uf.ocr.recognize(prepared.bytes);
    } catch (e) {
      ocr = { error: { code: e?.code ?? 'bad-image', message: errorText(e) } };
    }
    if (!ocr || ocr.error) {
      const copy = ERRORS[ocr?.error?.code];
      if (['no-ocr-language', 'ocr-unavailable'].includes(ocr?.error?.code)) patch({ error: ocr.error });
      notify({ intent: 'error', title: copy?.title ?? "Couldn't read the screenshot.", body: copy?.body ?? ocr?.error?.message ?? 'Text recognition failed.' });
      return false;
    }
    clearOcrSetupError();
    // Only the full-image pass: the detail passes are cut for arsenal mod cards.
    const lines = (ocr.lines ?? []).filter(l => (l.pass ?? 'full') === 'full');
    const { read } = handleFrame({ width: ocr.width, height: ocr.height, lines, at: Date.now() }, { fromImage: true });
    if (!read) {
      const text = lines.map(l => l.text).join(' · ').slice(0, 240);
      notify({
        intent: 'warning', title: 'No riven was found in this screenshot.',
        body: text ? `Read: ${text}` : "No text was found. Use a screenshot of a riven card or of the riven's Cycle screen.",
      });
      return false;
    }
    return true;
  } finally {
    patch({ imageBusy: false });
  }
}

/**
 * One OCR frame ({ width, height, lines, at }) into the session: read the screen, advance the session, choose the
 * rank, look prices up and say a new roll. A frame with no riven read changes nothing. Returns { read }.
 */
export function handleFrame(raw, { fromImage = false } = {}) {
  const s = store.get();
  if (s.phase !== 'ready' || !s.ctx) return { read: false };
  let frame;
  try {
    frame = readWatchFrame({ width: raw.width, height: raw.height, lines: raw.lines ?? [] }, s.ctx.data, { weaponHint: hintWeapon(s) });
  } catch (e) {
    console.warn('riven watch: reading the frame failed', e);
    return { read: false };
  }
  if (!frame?.cards?.some(c => c.riven)) return { read: false };
  const w = s.rivenWatch;
  const session = advanceSession(w.session, frame, { now: raw.at ?? Date.now() });
  const rankUsed = rankFor(w.rank, frame, s.ctx.data);
  const same = session === w.session && frameKey(frame, rivenSignature) === frameKey(w.frame, rivenSignature)
    && rankUsed.rank === w.rankUsed?.rank && rankUsed.from === w.rankUsed?.from;
  if (same) return { read: true };
  const prevTop = w.session?.history?.[0] ?? null;
  const top = session.history?.[0] ?? null;
  patch({ frame, frameAt: raw.at ?? Date.now(), session, rankUsed, ...(fromImage ? {} : { lastReadAt: raw.at ?? Date.now() }) });
  if (w.pricesOn) requestPrices();
  if (top && top.id !== prevTop?.id) queueAnnounce(top.id);
  else if (top && prevTop && top.id === prevTop.id && prevTop.kept == null && top.kept != null) {
    announce(top.kept ? 'You kept the new roll.' : 'You kept the old roll.');
  }
  return { read: true };
}

/** The rank in use for a frame: the user's, else from SHOW RANKED or the values (see chooseRank). */
function rankFor(pref, frame, data) {
  if (normalizeRankPref(pref) !== 'auto') return chooseRank(pref);
  const inferred = frame.weapon ? (frame.cards ?? []).filter(c => c.riven).map(c => {
    try { return inferRivenRank(rollStats(c.riven), data, frame.weapon, { disposition: RV.RIVEN_DEFAULT_DISPOSITION }); } catch { return null; }
  }) : [];
  return chooseRank('auto', { showRanked: frame.showRanked ?? null, inferred });
}

// ---------- the announcement ----------

let pending = null;
/** Say the new roll once, with its price when that arrives within a few seconds. */
function queueAnnounce(id) {
  if (pending) clearTimeout(pending.timer);
  pending = { id, timer: setTimeout(() => flushAnnounce(true), ANNOUNCE_WAIT_MS) };
  flushAnnounce(false);
}

function flushAnnounce(force) {
  if (!pending) return;
  const v = watchView();
  const next = v?.next ?? v?.current;
  if (!force && rw().pricesOn && next && priceStillComing(next, rw().catalog)) return;
  clearTimeout(pending.timer);
  pending = null;
  if (!next) return;
  announce(newRollSentence({ family: next.riven?.family, grade: next.graded?.grade, price: next.price }));
}

/** Whether a card's price is still on its way: the catalogue or its lookup is loading, or it hasn't started. */
function priceStillComing(card, catalog) {
  if (!card.query) return catalog?.status === 'idle' || catalog?.status === 'loading';
  return !card.entry || card.entry.status === 'loading';
}

// ---------- prices ----------

let marketStandIn = null;
/** warframe.market through main (uf.market), or the stand-in a scene gave (setMarketStandIn). */
const market = () => marketStandIn ?? uf.market;

/**
 * Scenes and smoke: answer price lookups from `stub` ({ catalog(), rivenAuctions(query) }, the shapes main gives)
 * instead of main, so prices show with no network; null goes back to main. Forgets the catalogue and the prices
 * fetched so far, then looks the rolls on screen up again.
 */
export function setMarketStandIn(stub) {
  marketStandIn = stub ?? null;
  catalogPromise = null;
  patch({ catalog: { status: 'idle', weapons: [], error: null, at: 0 }, prices: {} });
  if (rw().pricesOn) requestPrices();
}

let catalogPromise = null;
/** The warframe.market weapon list (once per session; a failure is tried again a minute later, or on a refresh). */
async function ensureCatalog({ force = false } = {}) {
  const c = rw().catalog;
  if (c?.status === 'done') return c.weapons;
  if (!force && c?.status === 'error' && Date.now() - (c.at ?? 0) < CATALOG_RETRY_MS) return null;
  if (!market()?.catalog) {
    patch({ catalog: { status: 'error', weapons: [], error: { code: 'offline', message: 'Prices need the desktop app.' }, at: Date.now() } });
    return null;
  }
  if (!catalogPromise) {
    catalogPromise = (async () => {
      patch({ catalog: { ...rw().catalog, status: 'loading' } });
      let r;
      try { r = await market().catalog(); } catch (e) { r = { error: { code: 'offline', message: errorText(e) } }; }
      if (!r || r.error || !Array.isArray(r.weapons)) {
        const error = r?.error ?? { code: 'offline' };
        patch({ catalog: { status: 'error', weapons: [], error, at: Date.now() } });
        // "Prices paused, retrying at 14:02" has to come true: try again then.
        if (error.code === 'rate-limited') scheduleRetry(error.retryAt);
        return null;
      }
      patch({ catalog: { status: 'done', weapons: r.weapons, error: null, at: Date.now() } });
      return r.weapons;
    })().finally(() => { catalogPromise = null; });
  }
  return catalogPromise;
}

const fresh = (e, now) => e && (e.status === 'loading' || e.status === 'error' || (e.status === 'done' && now - (e.fetchedAt ?? 0) < PRICE_FRESH_MS));

/**
 * Look up the prices of the rolls on screen that have no fresh entry (the new roll first). One automatic lookup per
 * stat set: errors stay until a refresh, except a rate limit, which retries at the time main gives.
 */
async function requestPrices() {
  if (!rw().pricesOn) return;
  if (!(await ensureCatalog())) { flushAnnounce(false); return; }
  const v = watchView();
  const now = Date.now();
  const seen = new Set();
  // Searches still queued in main for rolls cycled past are dropped: only the rolls on screen are worth asking for.
  cancelPrices({ keepOnScreen: true });
  for (const side of [v?.next, v?.current]) {
    if (!side?.key || seen.has(side.key)) continue;
    seen.add(side.key);
    if (!fresh(rw().prices[side.key], now)) lookup(side.query, side.key);
  }
  flushAnnounce(false);
}

let retryTimer = null;
async function lookup(query, key, { refresh = false } = {}) {
  const prev = rw().prices[key];
  const url = marketSearchUrl(query);
  setPrice(key, { status: 'loading', summary: prev?.summary ?? null, error: null, fetchedAt: prev?.fetchedAt ?? null, url });
  let r;
  try { r = await market().rivenAuctions({ ...query, refresh }); } catch (e) { r = { error: { code: 'offline', message: errorText(e) } }; }
  if (r?.error?.code === 'cancelled') {
    // Dropped before it was sent: back to what there was, so the roll is asked for again when it shows.
    store.set(st => {
      const { [key]: _dropped, ...rest } = st.rivenWatch.prices;
      return { rivenWatch: { ...st.rivenWatch, prices: prev && prev.status !== 'loading' ? { ...rest, [key]: prev } : rest } };
    });
  } else if (!r || r.error) {
    const error = r?.error ?? { code: 'offline' };
    setPrice(key, { status: 'error', summary: prev?.summary ?? null, error, fetchedAt: prev?.fetchedAt ?? null, url });
    if (error.code === 'rate-limited') scheduleRetry(error.retryAt);
  } else {
    let summary;
    try { summary = summarizeAuctions(r.auctions ?? [], { query }); } catch { summary = { count: 0 }; }
    setPrice(key, { status: 'done', summary, error: null, fetchedAt: r.fetchedAt ?? Date.now(), url });
  }
  flushAnnounce(false);
}

/**
 * After a rate limit: forget the paused entries (and a catalogue paused the same way) at `retryAt` and look the
 * rolls on screen up again.
 */
function scheduleRetry(retryAt) {
  const at = new Date(retryAt ?? Date.now() + 60_000).getTime();
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    store.set(s => {
      const prices = Object.fromEntries(Object.entries(s.rivenWatch.prices).filter(([, e]) => e.error?.code !== 'rate-limited'));
      const c = s.rivenWatch.catalog;
      const catalog = c?.status === 'error' && c.error?.code === 'rate-limited' ? { ...c, status: 'idle', error: null } : c;
      return { rivenWatch: { ...s.rivenWatch, prices, catalog } };
    });
    requestPrices();
  }, Math.max(1000, (Number.isFinite(at) ? at : Date.now() + 60_000) - Date.now() + 500));
}

/** Look one card's price up again ('before' or 'after'), past the cache when it is older than a minute. */
export async function refreshPrice(side) {
  if (!rw().pricesOn) return false;
  if (!(await ensureCatalog({ force: true }))) {
    notify({ intent: 'warning', title: "Couldn't reach warframe.market.", body: 'Check the connection and try again.' });
    return false;
  }
  const v = watchView();
  const card = side === 'after' ? v?.next : v?.current;
  if (!card?.query) { requestPrices(); return false; }
  await lookup(card.query, card.key, { refresh: true });
  return true;
}

/**
 * Drop the price searches main still has queued (warframe.market sees only what is sent): all of them, or with
 * `keepOnScreen` all but those of the rolls on screen.
 */
function cancelPrices({ keepOnScreen = false } = {}) {
  const m = market();
  if (!m?.cancel) return;
  const v = keepOnScreen ? watchView() : null;
  const keep = [v?.next?.key, v?.current?.key].filter(Boolean);
  try {
    Promise.resolve(m.cancel({ keep })).catch(() => {});
  } catch { /* nothing to drop */ }
}

/** Prices from warframe.market on or off (a per-user preference). Off drops every search still queued. */
export function setPricesOn(on) {
  const value = Boolean(on);
  patch({ pricesOn: value });
  setUi({ rivenWatchPrices: value });
  if (value) requestPrices();
  else cancelPrices();
  announce(value ? 'Prices from warframe.market on.' : 'Prices off.');
}

/** The rank the cards are graded at: 'auto' or 0-8 (a per-user preference). */
export function setRank(rank) {
  const pref = normalizeRankPref(rank);
  const s = store.get();
  const rankUsed = s.rivenWatch.frame && s.ctx ? rankFor(pref, s.rivenWatch.frame, s.ctx.data) : chooseRank(pref);
  patch({ rank: pref, rankUsed });
  setUi({ rivenWatchRank: pref });
}

// ---------- actions on the rolls ----------

/** The roll of a card at the rank in use ('before' or 'after'), as a clean riven with an id, or null. */
function rivenFor(side) {
  const v = watchView();
  const card = side === 'after' ? v?.next : v?.current;
  if (!card?.riven) return null;
  return RV.normalizeRiven({ ...rankedRiven(card.riven, card.rank), id: RV.newRivenId() });
}

/** Save a card's roll to the user's rivens (at the rank in use). */
export async function saveToLibrary(side) {
  const riven = rivenFor(side);
  if (!riven) return false;
  const lib = store.get().rivenLibrary;
  if (lib.rivens.some(r => RV.sameRivenContent(r, riven))) {
    notify({ intent: 'info', title: `This ${RV.rivenShortName(riven)} is already in your rivens.` });
    return false;
  }
  try {
    await storeRivenLibraryFor(RV.upsertLibraryRiven(lib, riven));
  } catch (e) {
    notify({ intent: 'error', title: "Couldn't save the riven to your rivens.", body: errorText(e) });
    return false;
  }
  announce(`${RV.rivenShortName(riven)} saved to your rivens.`);
  notify({ intent: 'success', title: `Saved ${RV.rivenShortName(riven)} to your rivens.`, body: `At rank ${riven.rank}. Equip it from the Picker's Riven menu on a ${riven.family} build.` });
  return true;
}

/** Switch to Builds and open the riven compare on the open build with both rolls. */
export function testInBuild() {
  const s = store.get();
  const v = watchView(s);
  if (!v?.verdict?.canTest) {
    if (v?.verdict?.testBlock) notify({ intent: 'info', title: v.verdict.testBlock });
    return false;
  }
  const rivens = [rivenFor('before'), rivenFor('after')];
  if (rivens.some(r => !r)) return false;
  actions.setAppTab('builds');
  const ok = actions.openRivenTool('compare', {
    compare: { rivens, notes: [`The current roll, read by Riven watch at rank ${rivens[0].rank}.`, `The new roll, read by Riven watch at rank ${rivens[1].rank}.`] },
  });
  if (ok) announce('Both rolls are in the riven compare. Compare to see which is better in this build.');
  return ok;
}

/**
 * Empty the roll history and the session's counts (the cards on screen stay), with Undo. Undo puts the cleared rolls
 * back under any read since (restoreHistory), so those are not lost.
 */
export function clearHistory() {
  const before = rw().session;
  if (!before?.history?.length && !before?.cycles) return false;
  patch({ session: { ...before, history: [], cycles: 0, kuva: 0 } });
  announce('Roll history cleared.');
  notify({
    intent: 'info', title: 'Roll history cleared.',
    action: { label: 'Undo', run: () => store.set(s => ({ rivenWatch: { ...s.rivenWatch, session: restoreHistory(s.rivenWatch.session, before) } })) },
  });
  return true;
}
