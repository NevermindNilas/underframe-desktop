// The warframe.market client for Riven watch's prices (docs/riven-watch-spec.md 2.2), in the main process because the
// page's CSP allows no outside connections. The riven catalogue comes from the v2 API and asking prices from the
// deprecated v1 auction search, the only riven price source there is. warframe.market's fair-use rules shape it:
// a descriptive User-Agent, one request at a time, at least 1 s between requests and 6 s between auction searches,
// backing off on 429/509, and a cache so a stat set is fetched once (searches in memory; the catalogue also in
// <userData>/market-cache.json). Searches still waiting for their turn can be cancelled when they are no longer wanted.
// Pure node: `fetch`, the clock and `sleep` are injected (net.fetch in main.js), so tests never touch the network.
// Every call resolves to a result or { error: { code, message } }; nothing throws.

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MARKET_API = 'https://api.warframe.market';
export const MARKET_CACHE_FILE = 'market-cache.json';
/** Spacing: any two requests, and two auction searches (10 per minute, under the documented 10-20). */
export const MIN_GAP_MS = 1000;
export const AUCTION_GAP_MS = 6000;
/** Back-off after a 429/509 without Retry-After, by how many came in a row; a Retry-After is honoured up to 30 min. */
export const BACKOFF_STEPS_MS = [10_000, 20_000, 40_000, 60_000];
const MAX_RETRY_AFTER_MS = 30 * 60_000;
/** A 5xx is retried once, after this long. */
export const SERVER_RETRY_MS = 5000;
export const REQUEST_TIMEOUT_MS = 10_000;
/** The catalogue's version is checked at most this often (and not again for 10 min after a failed check). */
export const CATALOG_CHECK_MS = 24 * 60 * 60_000;
const CATALOG_RETRY_MS = 10 * 60_000;
/** Auction searches are reused for 20 min (in memory only); a refresh refetches only an answer older than 60 s. */
export const AUCTION_TTL_MS = 20 * 60_000;
export const REFRESH_MIN_AGE_MS = 60_000;
export const MAX_CACHED_QUERIES = 200;
const CACHE_VERSION = 1;
const MAX_POSITIVES = 3;
const REPO_URL = 'https://github.com/NevermindNilas/underframe-desktop';

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const str = v => (typeof v === 'string' && v ? v : null);
const err = (code, message, extra = {}) => ({ error: { code, message, ...extra } });

/** The User-Agent warframe.market asks for: the app's name and version and where to reach its authors. */
export function marketUserAgent(version) {
  return `UnderframeDesktop/${version} (+${REPO_URL})`;
}

/** A Retry-After header (seconds or an HTTP date) as milliseconds from `nowMs`, or null when absent or unreadable. */
export function retryAfterMs(value, nowMs) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.min(MAX_RETRY_AFTER_MS, Math.round(Number(text) * 1000));
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, at - nowMs)) : null;
}

/**
 * One v1 auction in the shape the renderer uses, or null for a row that is not visible, closed or private:
 * { id, price (buyout_price), direct (is_direct_sell), status (owner.status), seller (owner.ingame_name),
 *   rank (item.mod_rank), rerolls (item.re_rolls), mr (item.mastery_level), polarity, name (item.name),
 *   attributes: [{ slug, value, positive }], updated }.
 */
export function trimAuction(a) {
  if (!isObj(a) || a.visible === false || a.closed === true || a.private === true) return null;
  const item = isObj(a.item) ? a.item : {};
  const owner = isObj(a.owner) ? a.owner : {};
  return {
    id: String(a.id ?? ''),
    price: num(a.buyout_price),
    direct: a.is_direct_sell === true,
    status: str(owner.status),
    seller: str(owner.ingame_name),
    rank: num(item.mod_rank),
    rerolls: num(item.re_rolls),
    mr: num(item.mastery_level),
    polarity: str(item.polarity),
    name: str(item.name),
    attributes: (Array.isArray(item.attributes) ? item.attributes : [])
      .filter(x => isObj(x) && str(x.url_name) && Number.isFinite(Number(x.value)))
      .map(x => ({ slug: x.url_name, value: Number(x.value), positive: x.positive !== false })),
    updated: str(a.updated),
  };
}

/**
 * The riven catalogue from the v2 answers ({ data: [...] } each): { weapons: [{ slug, name, group, rivenType }],
 * attributes: [{ slug, name, unit, positiveOnly, negativeOnly, positiveIsNegative }] }. Names are the English ones.
 */
export function trimCatalog(weaponsBody, attributesBody) {
  const list = body => (Array.isArray(body?.data) ? body.data : []).filter(x => isObj(x) && str(x.slug));
  const name = x => str(x.i18n?.en?.name) ?? x.slug;
  return {
    weapons: list(weaponsBody).map(w => ({ slug: w.slug, name: name(w), group: str(w.group), rivenType: str(w.rivenType) })),
    attributes: list(attributesBody).map(a => ({
      slug: a.slug,
      name: name(a),
      unit: str(a.unit),
      positiveOnly: a.positiveOnly === true,
      negativeOnly: a.negativeOnly === true,
      positiveIsNegative: a.positiveIsNegative === true,
    })),
  };
}

/** A query's cache key, with the positives sorted: 'braton|critical_chance,multishot|zoom' ('' when no negative). */
export const auctionKey = q => `${q.weapon}|${[...q.positives].sort().join(',')}|${q.negative ?? ''}`;

/**
 * The v1 search path for a riven's stats: buyouts only, cheapest first (up to 100 rows). Slugs are encoded ('/' as
 * %2F). Without a negative the search is left open to any negative or none.
 */
export function auctionSearchPath({ weapon, positives, negative = null }) {
  const params = [
    'type=riven',
    `weapon_url_name=${encodeURIComponent(weapon)}`,
    `positive_stats=${positives.map(encodeURIComponent).join(',')}`,
    ...(negative ? [`negative_stats=${encodeURIComponent(negative)}`] : []),
    'buyout_policy=with',
    'sort_by=price_asc',
  ];
  return `/v1/auctions/search?${params.join('&')}`;
}

/** The query's shape checked and normalised ({ weapon, positives (unique, sorted), negative|null }), or an error. */
function cleanQuery(query) {
  if (!isObj(query)) return err('bad-request', 'No riven to price was given.');
  const weapon = str(query.weapon);
  const positives = Array.isArray(query.positives) ? [...new Set(query.positives.filter(s => str(s)))].sort() : [];
  const negative = query.negative == null || query.negative === '' ? null : str(query.negative);
  if (!weapon) return err('bad-request', 'The riven\'s weapon is missing.');
  if (positives.length < 1 || positives.length > MAX_POSITIVES || positives.length !== (query.positives?.length ?? 0)) {
    return err('bad-request', 'A riven is priced by one to three different positive stats.');
  }
  if (query.negative != null && query.negative !== '' && !negative) return err('bad-request', 'The negative stat is not a stat name.');
  if (negative && positives.includes(negative)) return err('bad-request', 'A stat cannot be both positive and negative.');
  return { weapon, positives, negative, refresh: query.refresh === true };
}

/** The slugs checked against the catalogue: null when they are all known and allowed on their side, else an error. */
function checkSlugs(q, catalog) {
  if (!catalog.weapons.some(w => w.slug === q.weapon)) return err('bad-request', `warframe.market has no riven weapon "${q.weapon}".`);
  const attrs = new Map(catalog.attributes.map(a => [a.slug, a]));
  for (const p of q.positives) {
    const a = attrs.get(p);
    if (!a || a.negativeOnly) return err('bad-request', `"${p}" is not a positive riven stat on warframe.market.`);
  }
  if (q.negative) {
    const a = attrs.get(q.negative);
    if (!a || a.positiveOnly) return err('bad-request', `"${q.negative}" is not a negative riven stat on warframe.market.`);
  }
  return null;
}

/**
 * fetch() over canned answers, for automated runs (UF_MARKET_FIXTURE). `fixture` maps a path with its query
 * ('/v1/auctions/search?type=riven&...') or a bare path ('/v2/riven/weapons') to the JSON body, or to
 * { $status, $headers, $body } for anything but a 200. Unknown paths answer 404.
 */
export function fixtureFetch(fixture) {
  const table = isObj(fixture) ? fixture : {};
  return async url => {
    const u = new URL(String(url));
    const entry = table[u.pathname + u.search] ?? table[u.pathname];
    if (entry === undefined) return new Response(JSON.stringify({ error: 'not in the fixture' }), { status: 404 });
    if (isObj(entry) && '$status' in entry) {
      return new Response(JSON.stringify(entry.$body ?? null), { status: Number(entry.$status) || 200, headers: entry.$headers ?? {} });
    }
    return new Response(JSON.stringify(entry), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

/** The market in automated runs without a fixture: every lookup is 'offline', so smoke and scene runs stay off the network. */
export function offlineMarket(message = 'Prices are not looked up in automated runs.') {
  const offline = async () => err('offline', message);
  return { catalog: offline, rivenAuctions: offline, cancel: () => ({ cancelled: 0 }), status: () => ({ backoffUntil: null, unavailable: false }) };
}

/**
 * The client: { catalog(), rivenAuctions(query), cancel({ keep }), status() }.
 * - catalog() -> { weapons, attributes, fetchedAt } (fetchedAt in ms), refreshed when /v2/versions' riven collection
 *   changes, checked at most once a day; a failed check keeps the stored catalogue.
 * - rivenAuctions({ weapon, positives, negative, refresh }) -> { auctions (trimAuction rows), fetchedAt, cached }.
 * - cancel({ keep: [auctionKey] }) -> { cancelled }: drops the queued searches for other stat sets before they are sent.
 * - status() -> { backoffUntil (ms or null), unavailable }.
 * Error codes: 'rate-limited' (with retryAt, ms), 'unavailable' (the v1 search is gone for this session),
 * 'offline' (no connection or no answer within 10 s), 'bad-request', 'cancelled' (see cancel), 'failed'.
 */
export function createMarket({
  fetch, userAgent, dir, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), log = () => {},
  minGapMs = MIN_GAP_MS, auctionGapMs = AUCTION_GAP_MS, timeoutMs = REQUEST_TIMEOUT_MS,
}) {
  const headers = {
    'User-Agent': userAgent,
    Accept: 'application/json',
    Platform: 'pc',
    Language: 'en',
    Crossplay: 'true',
  };
  const file = dir ? path.join(dir, MARKET_CACHE_FILE) : null;
  let queue = Promise.resolve();
  let lastAt = -Infinity;
  let lastAuctionAt = -Infinity;
  let backoffUntil = 0;
  let backoffLevel = 0;
  let unavailable = false;
  let catalogState = null;
  let catalogRetryAt = 0;
  let catalogFlight = null;
  const auctions = new Map();
  const queries = new Map();
  // Auction searches waiting in the queue: { key, cancelled }, dropped by cancel() before they are sent.
  const waiting = new Set();
  let loaded = null;
  let writes = Promise.resolve();

  const inBackoff = () => now() < backoffUntil;
  const rateLimited = () => err('rate-limited', 'warframe.market asked us to slow down; prices are paused for now.', { retryAt: backoffUntil });
  const gone = () => err('unavailable', 'warframe.market\'s riven price search is not available any more.');
  const dropped = () => err('cancelled', 'The price search was cancelled before it was sent.');

  function prune() {
    const t = now();
    for (const [key, entry] of auctions) if (t - entry.fetchedAt >= AUCTION_TTL_MS) auctions.delete(key);
    while (auctions.size > MAX_CACHED_QUERIES) auctions.delete(auctions.keys().next().value);
  }

  function load() {
    loaded ??= (async () => {
      if (!file) return;
      try {
        const doc = JSON.parse(await readFile(file, 'utf8'));
        if (doc?.version !== CACHE_VERSION) return;
        const c = doc.catalog;
        if (isObj(c) && Array.isArray(c.weapons) && Array.isArray(c.attributes) && Number.isFinite(c.fetchedAt)) {
          catalogState = {
            weapons: c.weapons.filter(w => isObj(w) && str(w.slug)),
            attributes: c.attributes.filter(a => isObj(a) && str(a.slug)),
            fetchedAt: c.fetchedAt,
            checkedAt: Number.isFinite(c.checkedAt) ? c.checkedAt : 0,
            rivensVersion: str(c.rivensVersion),
          };
        }
        // An older file also kept the searches (with sellers' names): rewrite it without them.
        if (Array.isArray(doc.auctions) && doc.auctions.length) persist();
      } catch {
        // Missing or unreadable: start empty (the file is replaced on the next save).
      }
    })();
    return loaded;
  }

  /**
   * Write the cache file (atomically, one write at a time): the catalogue only, as searches are kept in memory.
   * Failures are logged, never thrown.
   */
  function persist() {
    if (!file) return writes;
    const doc = { version: CACHE_VERSION, catalog: catalogState };
    writes = writes.then(async () => {
      try {
        await mkdir(dir, { recursive: true });
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(tmp, JSON.stringify(doc), 'utf8');
        try {
          await rename(tmp, file);
        } catch (e) {
          await unlink(tmp).catch(() => {});
          throw e;
        }
      } catch (e) {
        log(`market: could not save the cache: ${e?.message ?? e}`);
      }
    });
    return writes;
  }

  /** One HTTP GET: { status, body } or { status, retryAfter } for a non-2xx, or an 'offline'/'failed' error. */
  async function get(p) {
    let res;
    try {
      res = await fetch(MARKET_API + p, { headers, signal: AbortSignal.timeout(timeoutMs), credentials: 'omit', cache: 'no-store' });
    } catch (e) {
      const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      return err('offline', timedOut
        ? `warframe.market did not answer within ${Math.round(timeoutMs / 1000)} s.`
        : `warframe.market could not be reached: ${String(e?.message ?? e).slice(0, 200)}`);
    }
    const status = Number(res?.status) || 0;
    if (status < 200 || status > 299) return { status, retryAfter: res.headers?.get?.('retry-after') ?? null };
    try {
      return { status, body: await res.json() };
    } catch {
      return err('failed', 'warframe.market sent an answer that could not be read.');
    }
  }

  /** Wait out the spacing for the next request. */
  async function space(auction) {
    const t = now();
    let wait = Math.max(0, lastAt + minGapMs - t);
    if (auction) wait = Math.max(wait, lastAuctionAt + auctionGapMs - t);
    if (wait > 0) await sleep(wait);
  }

  /** Claim the slot of a request about to be sent. */
  function claim(auction) {
    lastAt = now();
    if (auction) lastAuctionAt = lastAt;
  }

  /**
   * A request through the one serial queue: { body } or an error. While backing off it answers 'rate-limited' at
   * once without queueing (and so does a queued request whose turn comes during a back-off). A `ticket` cancelled
   * before its request is sent answers 'cancelled'.
   */
  function request(p, { auction = false, ticket = null } = {}) {
    if (inBackoff()) return Promise.resolve(rateLimited());
    const run = queue.then(async () => {
      for (let attempt = 0; ; attempt++) {
        if (ticket?.cancelled) return dropped();
        if (inBackoff()) return rateLimited();
        if (auction && unavailable) return gone();
        await space(auction);
        if (ticket?.cancelled) return dropped();
        claim(auction);
        // Sent: too late to cancel.
        if (ticket) waiting.delete(ticket);
        const res = await get(p);
        if (res.error) return res;
        if (res.status >= 200 && res.status <= 299) {
          backoffLevel = 0;
          return { body: res.body };
        }
        if (res.status === 429 || res.status === 509) {
          const ms = retryAfterMs(res.retryAfter, now()) ?? BACKOFF_STEPS_MS[Math.min(backoffLevel, BACKOFF_STEPS_MS.length - 1)];
          backoffLevel++;
          backoffUntil = now() + ms;
          log(`market: HTTP ${res.status}, pausing for ${Math.round(ms / 1000)} s`);
          return rateLimited();
        }
        if (res.status >= 500 && attempt === 0) {
          await sleep(SERVER_RETRY_MS);
          continue;
        }
        if (auction && (res.status === 403 || res.status === 404)) {
          unavailable = true;
          log(`market: the v1 auction search answered HTTP ${res.status}; prices are off for this session`);
          return gone();
        }
        return err('failed', `warframe.market answered HTTP ${res.status}.`);
      }
    });
    queue = run.catch(() => {});
    return run;
  }

  const catalogView = c => ({ weapons: c.weapons, attributes: c.attributes, fetchedAt: c.fetchedAt });

  async function fetchCatalog() {
    await load();
    const t = now();
    if (catalogState && (t - catalogState.checkedAt < CATALOG_CHECK_MS || t < catalogRetryAt)) return catalogView(catalogState);
    const fallback = res => {
      catalogRetryAt = now() + CATALOG_RETRY_MS;
      return catalogState ? catalogView(catalogState) : res;
    };
    const versions = await request('/v2/versions');
    if (versions.error) return fallback(versions);
    const rivensVersion = str(versions.body?.data?.collections?.rivens);
    if (catalogState && rivensVersion && rivensVersion === catalogState.rivensVersion) {
      catalogState = { ...catalogState, checkedAt: now() };
      persist();
      return catalogView(catalogState);
    }
    const weapons = await request('/v2/riven/weapons');
    if (weapons.error) return fallback(weapons);
    const attributes = await request('/v2/riven/attributes');
    if (attributes.error) return fallback(attributes);
    const trimmed = trimCatalog(weapons.body, attributes.body);
    if (!trimmed.weapons.length || !trimmed.attributes.length) return fallback(err('failed', 'warframe.market sent an empty riven catalogue.'));
    catalogState = { ...trimmed, fetchedAt: now(), checkedAt: now(), rivensVersion };
    persist();
    return catalogView(catalogState);
  }

  async function catalog() {
    try {
      catalogFlight ??= fetchCatalog().finally(() => {
        catalogFlight = null;
      });
      return await catalogFlight;
    } catch (e) {
      return err('failed', `The riven catalogue could not be loaded: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }

  async function searchAuctions(q, key, ticket) {
    waiting.add(ticket);
    let res;
    try {
      const c = await catalog();
      if (c.error) return c;
      const bad = checkSlugs(q, c);
      if (bad) return bad;
      res = await request(auctionSearchPath(q), { auction: true, ticket });
    } finally {
      waiting.delete(ticket);
    }
    if (res.error) return res;
    const rows = Array.isArray(res.body?.payload?.auctions) ? res.body.payload.auctions : null;
    if (!rows) return err('failed', 'warframe.market sent an auction list that could not be read.');
    const entry = { auctions: rows.map(trimAuction).filter(Boolean), fetchedAt: now() };
    auctions.delete(key);
    auctions.set(key, entry);
    prune();
    return { ...entry, cached: false };
  }

  async function rivenAuctions(query) {
    try {
      const q = cleanQuery(query);
      if (q.error) return q;
      if (unavailable) return gone();
      await load();
      const key = auctionKey(q);
      const hit = auctions.get(key);
      const age = hit ? now() - hit.fetchedAt : Infinity;
      if (hit && age < AUCTION_TTL_MS && !(q.refresh && age >= REFRESH_MIN_AGE_MS)) {
        return { auctions: hit.auctions, fetchedAt: hit.fetchedAt, cached: true };
      }
      if (inBackoff()) return rateLimited();
      // The same stat set asked twice at once (the old and the new roll often share one) is fetched once; a search
      // that was cancelled is started again.
      let flight = queries.get(key);
      if (!flight || flight.ticket.cancelled) {
        const ticket = { key, cancelled: false };
        const own = { ticket, promise: null };
        own.promise = searchAuctions(q, key, ticket).finally(() => {
          if (queries.get(key) === own) queries.delete(key);
        });
        queries.set(key, own);
        flight = own;
      }
      return await flight.promise;
    } catch (e) {
      return err('failed', `Prices could not be looked up: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }

  /**
   * Drop the auction searches still waiting for their turn, except those for the query keys in `keep` (auctionKey);
   * they resolve to { error: { code: 'cancelled' } }. A search already sent finishes. Returns how many were dropped.
   */
  function cancel({ keep = [] } = {}) {
    const kept = new Set(Array.isArray(keep) ? keep.filter(k => typeof k === 'string') : []);
    let n = 0;
    for (const ticket of waiting) {
      if (ticket.cancelled || kept.has(ticket.key)) continue;
      ticket.cancelled = true;
      n++;
    }
    if (n) log(`market: ${n} queued price search${n === 1 ? '' : 'es'} cancelled`);
    return { cancelled: n };
  }

  return {
    catalog,
    rivenAuctions,
    cancel,
    status: () => ({ backoffUntil: inBackoff() ? backoffUntil : null, unavailable }),
    /** Testing: resolves once pending cache writes are done. */
    flush: () => writes,
  };
}
