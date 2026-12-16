// The warframe.market client (src/main/market.js, docs/riven-watch-spec.md 2.2) against a fake fetch and clock:
// request spacing, back-off, caching (memory and disk), trimming, slug checks, and that nothing ever throws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AUCTION_GAP_MS, AUCTION_TTL_MS, CATALOG_CHECK_MS, MARKET_API, MARKET_CACHE_FILE, MIN_GAP_MS, auctionKey, auctionSearchPath,
  createMarket, fixtureFetch, marketUserAgent, offlineMarket, retryAfterMs, trimAuction, trimCatalog,
} from '../src/main/market.js';

const VERSIONS = { apiVersion: '0.25.0', data: { collections: { rivens: 'MjAyNi0xMC0yMVQxNjowMDoxMA==' } }, error: null };
const WEAPONS = {
  apiVersion: '0.25.0',
  data: [
    { id: '1', slug: 'braton', gameRef: '/Lotus/x', group: 'primary', rivenType: 'rifle', disposition: 1.25, i18n: { en: { name: 'Braton', icon: 'x.png' } } },
    { id: '2', slug: 'kuva_bramma', group: 'primary', rivenType: 'rifle', i18n: { en: { name: 'Kuva Bramma' } } },
    { id: '3', i18n: { en: { name: 'no slug' } } },
  ],
};
const ATTRIBUTES = {
  apiVersion: '0.25.0',
  data: [
    { slug: 'critical_chance', unit: 'percent', i18n: { en: { name: 'Critical Chance' } } },
    { slug: 'multishot', unit: 'percent', i18n: { en: { name: 'Multishot' } } },
    { slug: 'base_damage_/_melee_damage', unit: 'percent', i18n: { en: { name: 'Damage' } } },
    { slug: 'zoom', unit: 'percent', i18n: { en: { name: 'Zoom' } } },
    { slug: 'recoil', unit: 'percent', positiveIsNegative: true, i18n: { en: { name: 'Weapon Recoil' } } },
    { slug: 'viral', unit: 'percent', positiveOnly: true, i18n: { en: { name: 'Viral' } } },
    { slug: 'chance_to_gain_combo_count', negativeOnly: true, i18n: { en: { name: 'Chance to Gain Combo Count' } } },
  ],
};
/** An auction row as the v1 search returns it (live shape, 2026-10-27). */
const ROW = {
  visible: true, starting_price: 200, minimal_reputation: 0, buyout_price: 200, note: '', platform: 'pc', crossplay: true, closed: false,
  top_bid: null, created: '2026-09-19T15:16:22.000+00:00', updated: '2026-10-23T04:24:11.000+00:00', is_direct_sell: true, id: 'a1',
  owner: { reputation: 48, ingame_name: 'Atby', status: 'ingame', slug: 'atby', id: 'u1' },
  winner: null,
  item: {
    type: 'riven', re_rolls: 20, mod_rank: 8, weapon_url_name: 'braton', mastery_level: 9, polarity: 'naramon', name: 'acrican',
    attributes: [
      { value: 129.7, positive: true, url_name: 'critical_chance' },
      { value: 107.3, positive: true, url_name: 'multishot' },
      { value: -26.0, positive: false, url_name: 'zoom' },
    ],
  },
  private: false,
};
const AUCTIONS = { payload: { auctions: [ROW, { ...ROW, id: 'hidden', visible: false }, { ...ROW, id: 'closed', closed: true }, { ...ROW, id: 'private', private: true }] } };

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

/** Fake fetch over a route table, a fake clock whose sleep advances it, and a market on top. */
function setup({ dir = null, routes = {}, clock = { t: 1_000_000 } } = {}) {
  const calls = [];
  const sleeps = [];
  const table = {
    '/v2/versions': () => json(VERSIONS),
    '/v2/riven/weapons': () => json(WEAPONS),
    '/v2/riven/attributes': () => json(ATTRIBUTES),
    '/v1/auctions/search': () => json(AUCTIONS),
    ...routes,
  };
  const fetch = async (url, opts) => {
    calls.push({ url, opts, at: clock.t });
    const u = new URL(url);
    const route = table[u.pathname];
    if (!route) return json({ error: 'no route' }, 404);
    return route(u, calls.length);
  };
  const market = createMarket({
    fetch, userAgent: marketUserAgent('2026.10.25'), dir, now: () => clock.t,
    sleep: async ms => {
      sleeps.push(ms);
      clock.t += ms;
    },
  });
  const paths = () => calls.map(c => new URL(c.url).pathname);
  return { market, calls, sleeps, clock, paths };
}

const QUERY = { weapon: 'braton', positives: ['multishot', 'critical_chance'], negative: 'zoom' };

test('requests carry the descriptive User-Agent and warframe.market\'s headers', async () => {
  const { market, calls } = setup();
  await market.catalog();
  assert.equal(calls[0].url, `${MARKET_API}/v2/versions`);
  assert.deepEqual(calls[0].opts.headers, {
    'User-Agent': 'UnderframeDesktop/2026.10.25 (+https://github.com/NevermindNilas/underframe-desktop)',
    Accept: 'application/json',
    Platform: 'pc',
    Language: 'en',
    Crossplay: 'true',
  });
  assert.equal(calls[0].opts.credentials, 'omit');
  assert.ok(calls[0].opts.signal, 'every request has a timeout');
});

test('the catalogue: trimmed, kept, and refetched only when the riven collection changes', async () => {
  const { market, paths, clock } = setup();
  const cat = await market.catalog();
  assert.deepEqual(paths(), ['/v2/versions', '/v2/riven/weapons', '/v2/riven/attributes']);
  assert.deepEqual(cat.weapons, [
    { slug: 'braton', name: 'Braton', group: 'primary', rivenType: 'rifle' },
    { slug: 'kuva_bramma', name: 'Kuva Bramma', group: 'primary', rivenType: 'rifle' },
  ]);
  assert.deepEqual(cat.attributes.find(a => a.slug === 'recoil'), {
    slug: 'recoil', name: 'Weapon Recoil', unit: 'percent', positiveOnly: false, negativeOnly: false, positiveIsNegative: true,
  });
  assert.equal(cat.fetchedAt, clock.t);
  // Within a day: no requests at all.
  clock.t += CATALOG_CHECK_MS - 1;
  await market.catalog();
  assert.equal(paths().length, 3);
  // A day later: the version is checked, and it has not changed.
  clock.t += 1;
  assert.deepEqual((await market.catalog()).weapons, cat.weapons);
  assert.deepEqual(paths(), ['/v2/versions', '/v2/riven/weapons', '/v2/riven/attributes', '/v2/versions']);
});

test('a changed riven collection refetches the catalogue', async () => {
  let version = 'v1';
  const { market, paths, clock } = setup({ routes: { '/v2/versions': () => json({ data: { collections: { rivens: version } } }) } });
  await market.catalog();
  version = 'v2';
  clock.t += CATALOG_CHECK_MS;
  await market.catalog();
  assert.deepEqual(paths().slice(3), ['/v2/versions', '/v2/riven/weapons', '/v2/riven/attributes']);
});

test('requests are spaced: 1 s apart, auction searches 6 s apart', async () => {
  const { market, calls } = setup();
  await market.rivenAuctions(QUERY);
  await market.rivenAuctions({ ...QUERY, negative: null });
  await market.rivenAuctions({ ...QUERY, positives: ['critical_chance'] });
  const at = calls.map(c => c.at);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= MIN_GAP_MS, `request ${i} came ${at[i] - at[i - 1]} ms after the last`);
  const searches = calls.filter(c => c.url.includes('/v1/auctions/search')).map(c => c.at);
  assert.equal(searches.length, 3);
  for (let i = 1; i < searches.length; i++) assert.ok(searches[i] - searches[i - 1] >= AUCTION_GAP_MS);
});

test('auction searches: the v1 query, trimmed rows, cached 20 min, refresh only after 60 s', async () => {
  const { market, calls, clock } = setup();
  const first = await market.rivenAuctions({ ...QUERY, positives: ['multishot', 'base_damage_/_melee_damage'] });
  const search = calls.find(c => c.url.includes('/v1/'));
  assert.equal(search.url, `${MARKET_API}/v1/auctions/search?type=riven&weapon_url_name=braton&positive_stats=base_damage_%2F_melee_damage,multishot&negative_stats=zoom&buyout_policy=with&sort_by=price_asc`);
  assert.equal(first.cached, false);
  assert.deepEqual(first.auctions, [{
    id: 'a1', price: 200, direct: true, status: 'ingame', seller: 'Atby', rank: 8, rerolls: 20, mr: 9, polarity: 'naramon', name: 'acrican',
    attributes: [
      { slug: 'critical_chance', value: 129.7, positive: true },
      { slug: 'multishot', value: 107.3, positive: true },
      { slug: 'zoom', value: -26, positive: false },
    ],
    updated: '2026-10-23T04:24:11.000+00:00',
  }], 'hidden, closed and private rows are dropped');

  const searches = () => calls.filter(c => c.url.includes('/v1/')).length;
  await market.rivenAuctions(QUERY);
  assert.equal(searches(), 2, 'a different stat set is a new search');
  // The same stats in another order hit the cache.
  const again = await market.rivenAuctions({ weapon: 'braton', positives: ['critical_chance', 'multishot'], negative: 'zoom' });
  assert.equal(again.cached, true);
  assert.equal(searches(), 2);
  // A refresh within 60 s is served from the cache too.
  assert.equal((await market.rivenAuctions({ ...QUERY, refresh: true })).cached, true);
  clock.t += 60_000;
  assert.equal((await market.rivenAuctions({ ...QUERY, refresh: true })).cached, false);
  assert.equal(searches(), 3);
  clock.t += AUCTION_TTL_MS - 1;
  assert.equal((await market.rivenAuctions(QUERY)).cached, true);
  clock.t += 1;
  assert.equal((await market.rivenAuctions(QUERY)).cached, false);
});

test('the old and the new roll asking at once share one search', async () => {
  const { market, calls } = setup();
  const [a, b] = await Promise.all([market.rivenAuctions(QUERY), market.rivenAuctions({ ...QUERY, positives: ['critical_chance', 'multishot'] })]);
  assert.equal(calls.filter(c => c.url.includes('/v1/')).length, 1);
  assert.deepEqual(a, b);
});

test('slugs are checked against the catalogue before any search', async () => {
  const { market, calls } = setup();
  const bad = [
    { ...QUERY, weapon: 'not_a_weapon' },
    { ...QUERY, positives: ['critical_chance', 'made_up'] },
    { ...QUERY, positives: ['critical_chance', 'chance_to_gain_combo_count'] },
    { ...QUERY, negative: 'viral' },
    { ...QUERY, negative: 'made_up' },
  ];
  for (const q of bad) assert.equal((await market.rivenAuctions(q)).error?.code, 'bad-request', JSON.stringify(q));
  const shape = [
    null, 'braton', {}, { weapon: 'braton' }, { weapon: 'braton', positives: [] },
    { weapon: 'braton', positives: ['critical_chance', 'multishot', 'zoom', 'recoil'] },
    { weapon: 'braton', positives: ['multishot', 'multishot'] },
    { weapon: 'braton', positives: ['multishot', 'zoom'], negative: 'zoom' },
    { weapon: 'braton', positives: ['multishot', 7] },
    { weapon: 'braton', positives: ['multishot'], negative: 5 },
  ];
  for (const q of shape) assert.equal((await market.rivenAuctions(q)).error?.code, 'bad-request', JSON.stringify(q));
  assert.equal(calls.filter(c => c.url.includes('/v1/')).length, 0);
  // Recoil as a positive and three positives are fine.
  assert.ok((await market.rivenAuctions({ weapon: 'braton', positives: ['critical_chance', 'multishot', 'recoil'] })).auctions);
});

test('429 with Retry-After: calls answer rate-limited at once, without queueing, until it has passed', async () => {
  let limited = true;
  const { market, calls, clock } = setup({
    routes: { '/v1/auctions/search': () => (limited ? json({}, 429, { 'Retry-After': '30' }) : json(AUCTIONS)) },
  });
  const res = await market.rivenAuctions(QUERY);
  assert.equal(res.error.code, 'rate-limited');
  assert.equal(res.error.retryAt, clock.t + 30_000);
  assert.deepEqual(market.status(), { backoffUntil: clock.t + 30_000, unavailable: false });
  const before = calls.length;
  limited = false;
  const again = await market.rivenAuctions({ ...QUERY, negative: null });
  assert.equal(again.error.code, 'rate-limited');
  assert.equal((await market.catalog()).weapons.length, 2, 'the stored catalogue still answers');
  assert.equal(calls.length, before, 'nothing was sent while backing off');
  clock.t += 30_000;
  assert.equal(market.status().backoffUntil, null);
  assert.ok((await market.rivenAuctions(QUERY)).auctions);
});

test('429/509 without Retry-After back off 10, 20, 40, 60 s; a success resets it', async () => {
  let status = 429;
  const { market, clock } = setup({ routes: { '/v1/auctions/search': () => (status ? json({}, status) : json(AUCTIONS)) } });
  await market.catalog();
  const waits = [];
  for (const s of [429, 509, 429, 429, 429]) {
    status = s;
    const res = await market.rivenAuctions(QUERY);
    waits.push(res.error.retryAt - clock.t);
    clock.t = res.error.retryAt;
  }
  assert.deepEqual(waits, [10_000, 20_000, 40_000, 60_000, 60_000]);
  status = 0;
  assert.ok((await market.rivenAuctions(QUERY)).auctions);
  status = 429;
  const res = await market.rivenAuctions({ ...QUERY, negative: null });
  assert.equal(res.error.retryAt - clock.t, 10_000);
});

test('a 5xx is retried once after 5 s; a second one fails', async () => {
  let fails = 1;
  const { market, sleeps } = setup({ routes: { '/v1/auctions/search': () => (fails-- > 0 ? json({}, 502) : json(AUCTIONS)) } });
  assert.ok((await market.rivenAuctions(QUERY)).auctions);
  assert.ok(sleeps.includes(5000));
  fails = 2;
  const res = await market.rivenAuctions({ ...QUERY, negative: null });
  assert.equal(res.error.code, 'failed');
  assert.match(res.error.message, /502/);
});

test('403/404 from the v1 search: unavailable for the rest of the session', async () => {
  const { market, calls } = setup({ routes: { '/v1/auctions/search': () => json({}, 404) } });
  assert.equal((await market.rivenAuctions(QUERY)).error.code, 'unavailable');
  const before = calls.length;
  assert.equal((await market.rivenAuctions({ ...QUERY, negative: null })).error.code, 'unavailable');
  assert.equal(calls.length, before);
  assert.equal(market.status().unavailable, true);
});

test('no network, a timeout or a garbled answer resolve to errors, never throw', async () => {
  const offline = setup({ routes: { '/v2/versions': () => { throw new TypeError('fetch failed'); } } });
  assert.equal((await offline.market.catalog()).error.code, 'offline');
  assert.equal((await offline.market.rivenAuctions(QUERY)).error.code, 'offline');

  const slow = setup({ routes: { '/v2/versions': () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); } } });
  const timedOut = await slow.market.catalog();
  assert.equal(timedOut.error.code, 'offline');
  assert.match(timedOut.error.message, /10 s/);

  const garbled = setup({ routes: { '/v1/auctions/search': () => new Response('<html>', { status: 200 }) } });
  assert.equal((await garbled.market.rivenAuctions(QUERY)).error.code, 'failed');
  const noList = setup({ routes: { '/v1/auctions/search': () => json({ payload: {} }) } });
  assert.equal((await noList.market.rivenAuctions(QUERY)).error.code, 'failed');

  const broken = createMarket({ fetch: null, userAgent: 'x', dir: null, sleep: async () => {} });
  assert.ok((await broken.catalog()).error);
  assert.ok((await broken.rivenAuctions(QUERY)).error);
});

test('a failed version check keeps the stored catalogue and waits before checking again', async () => {
  let down = false;
  const { market, clock, paths } = setup({
    routes: { '/v2/versions': () => (down ? json({}, 500) : json(VERSIONS)) },
  });
  await market.catalog();
  down = true;
  clock.t += CATALOG_CHECK_MS;
  assert.equal((await market.catalog()).weapons.length, 2);
  const n = paths().length;
  await market.catalog();
  assert.equal(paths().length, n, 'not checked again straight away');
});

test('the catalogue is kept on disk for the next start; searches only in memory', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'uf-market-'));
  try {
    const clock = { t: 5_000_000 };
    const first = setup({ dir, clock });
    await first.market.rivenAuctions(QUERY);
    await first.market.flush();
    const doc = JSON.parse(await readFile(path.join(dir, MARKET_CACHE_FILE), 'utf8'));
    assert.equal(doc.version, 1);
    assert.equal(doc.catalog.weapons.length, 2);
    assert.equal(doc.auctions, undefined, 'no listings (or sellers) on disk');
    assert.equal((await first.market.rivenAuctions(QUERY)).cached, true, 'cached in memory');

    const second = setup({ dir, clock });
    assert.equal((await second.market.catalog()).weapons.length, 2);
    assert.deepEqual(second.paths(), [], 'the catalogue is not fetched on the next start');
    assert.equal((await second.market.rivenAuctions(QUERY)).cached, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an older cache file with searches in it is rewritten without them', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'uf-market-'));
  try {
    const { writeFile } = await import('node:fs/promises');
    const clock = { t: 5_000_000 };
    const catalog = { weapons: [{ slug: 'braton', name: 'Braton' }], attributes: [{ slug: 'multishot' }], fetchedAt: clock.t, checkedAt: clock.t, rivensVersion: 'v' };
    const key = auctionKey({ weapon: 'braton', positives: ['multishot'], negative: null });
    await writeFile(path.join(dir, MARKET_CACHE_FILE), JSON.stringify({ version: 1, catalog, auctions: [[key, { auctions: [], fetchedAt: clock.t }]] }));
    const { market } = setup({ dir, clock });
    assert.equal((await market.catalog()).weapons.length, 1);
    await market.flush();
    const doc = JSON.parse(await readFile(path.join(dir, MARKET_CACHE_FILE), 'utf8'));
    assert.equal(doc.auctions, undefined);
    assert.equal(doc.catalog.weapons.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('queued searches can be cancelled before they are sent; the kept ones and the one in flight go on', async () => {
  // A clock whose sleeps wait until released, so searches pile up in the queue as they would while cycling fast.
  const clock = { t: 1_000_000 };
  const sleeping = [];
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    const p = new URL(url).pathname;
    return json(p === '/v2/versions' ? VERSIONS : p === '/v2/riven/weapons' ? WEAPONS : p === '/v2/riven/attributes' ? ATTRIBUTES : AUCTIONS);
  };
  const market = createMarket({
    fetch, userAgent: 'x', dir: null, now: () => clock.t,
    sleep: ms => new Promise(resolve => sleeping.push(() => { clock.t += ms; resolve(); })),
  });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
  const wake = async () => {
    for (let i = 0; i < 50; i++) {
      await settle();
      if (!sleeping.length) return;
      sleeping.shift()();
    }
  };
  const done = market.catalog();
  await wake();
  await done;
  clock.t += 10_000;
  const searches = () => calls.filter(u => u.includes('/v1/')).map(u => new URL(u).searchParams.get('positive_stats'));
  const ask = positives => market.rivenAuctions({ weapon: 'braton', positives });
  // Cycling fast: four stat sets asked for in a row; the first is sent, the others wait their 6 s turns.
  const asks = [['critical_chance'], ['multishot'], ['critical_chance', 'multishot'], ['base_damage_/_melee_damage']].map(ask);
  await settle();
  assert.deepEqual(searches(), ['critical_chance']);
  const keep = auctionKey({ weapon: 'braton', positives: ['base_damage_/_melee_damage'], negative: null });
  assert.deepEqual(market.cancel({ keep: [keep] }), { cancelled: 2 }, 'the one sent is not counted');
  await wake();
  const results = await Promise.all(asks);
  assert.ok(results[0].auctions);
  assert.equal(results[1].error.code, 'cancelled');
  assert.equal(results[2].error.code, 'cancelled');
  assert.ok(results[3].auctions);
  assert.deepEqual(searches(), ['critical_chance', 'base_damage_/_melee_damage']);
  // Asked again after a cancel: searched again.
  const again = ask(['multishot']);
  await wake();
  assert.ok((await again).auctions);
  assert.equal(searches().length, 3);
  // Prices off: everything still waiting is dropped.
  const waitingAsk = ask(['critical_chance', 'base_damage_/_melee_damage']);
  await settle();
  assert.deepEqual(market.cancel(), { cancelled: 1 });
  await wake();
  assert.equal((await waitingAsk).error.code, 'cancelled');
  assert.equal(searches().length, 3, 'nothing more was sent');
  assert.deepEqual(offlineMarket().cancel(), { cancelled: 0 });
});

test('a broken cache file is ignored', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'uf-market-'));
  try {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(dir, MARKET_CACHE_FILE), '{ not json');
    const { market } = setup({ dir });
    assert.equal((await market.catalog()).weapons.length, 2);
    await market.flush();
    assert.equal(JSON.parse(await readFile(path.join(dir, MARKET_CACHE_FILE), 'utf8')).version, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('helpers: Retry-After, trimming, keys and paths', () => {
  assert.equal(retryAfterMs('12', 0), 12_000);
  assert.equal(retryAfterMs('', 0), null);
  assert.equal(retryAfterMs('soon', 0), null);
  assert.equal(retryAfterMs(new Date(60_000).toUTCString(), 0), 60_000);
  assert.equal(retryAfterMs('999999', 0), 30 * 60_000, 'capped at 30 min');
  assert.equal(trimAuction({ ...ROW, visible: false }), null);
  assert.equal(trimAuction(null), null);
  assert.equal(trimAuction({ ...ROW, buyout_price: null, is_direct_sell: false }).price, null);
  assert.deepEqual(trimCatalog(null, { data: 'x' }), { weapons: [], attributes: [] });
  assert.equal(auctionKey({ weapon: 'braton', positives: ['multishot', 'critical_chance'], negative: null }), 'braton|critical_chance,multishot|');
  assert.equal(auctionSearchPath({ weapon: 'braton', positives: ['multishot'] }),
    '/v1/auctions/search?type=riven&weapon_url_name=braton&positive_stats=multishot&buyout_policy=with&sort_by=price_asc');
});

test('automated runs: canned answers from a fixture, or offline', async () => {
  const fetch = fixtureFetch({
    '/v2/versions': VERSIONS,
    '/v2/riven/weapons': WEAPONS,
    '/v2/riven/attributes': ATTRIBUTES,
    '/v1/auctions/search': AUCTIONS,
    '/v1/auctions/search?type=riven&weapon_url_name=kuva_bramma&positive_stats=multishot&buyout_policy=with&sort_by=price_asc': { $status: 429, $headers: { 'Retry-After': '5' } },
  });
  const market = createMarket({ fetch, userAgent: 'x', dir: null, minGapMs: 0, auctionGapMs: 0, sleep: async () => {} });
  assert.equal((await market.rivenAuctions(QUERY)).auctions.length, 1);
  const limited = await market.rivenAuctions({ weapon: 'kuva_bramma', positives: ['multishot'] });
  assert.equal(limited.error.code, 'rate-limited');
  assert.equal((await fetch(`${MARKET_API}/v2/unknown`)).status, 404);

  const off = offlineMarket();
  assert.equal((await off.catalog()).error.code, 'offline');
  assert.equal((await off.rivenAuctions(QUERY)).error.code, 'offline');
  assert.deepEqual(off.status(), { backoffUntil: null, unavailable: false });
});
