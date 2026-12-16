// warframe.market for Riven watch (src/shared/riven-market.js, docs/riven-watch-spec.md 2.1): stat and weapon slugs,
// the auction search's key and web page, and the asking-price summary. Nothing here calls warframe.market: the
// catalogue and auction rows are trimmed from live responses (2026-10-27), seller names replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WM_STAT_SLUGS, auctionQuery, marketSearchUrl, queryKey, summarizeAuctions, wmWeaponSlug } from '../src/shared/riven-market.js';

const coreDir = fileURLToPath(new URL('../core/', import.meta.url));
const skip = existsSync(coreDir + 'data/data.json') ? false : 'core submodule not checked out';

/** Every attribute slug of the live /v2/riven/attributes (50). */
const WM_ATTRIBUTES = [
  'punch_through', 'slash_damage', 'impact_damage', 'toxin_damage', 'status_duration', 'ammo_maximum', 'recoil', 'zoom',
  'channeling_damage', 'channeling_efficiency', 'critical_chance', 'critical_damage', 'base_damage_/_melee_damage', 'heat_damage',
  'multishot', 'reload_speed', 'range', 'damage_vs_corpus', 'damage_vs_grineer', 'puncture_damage', 'damage_vs_infested',
  'electric_damage', 'finisher_damage', 'fire_rate_/_attack_speed', 'projectile_speed', 'magazine_capacity', 'status_chance',
  'cold_damage', 'combo_duration', 'critical_chance_on_slide_attack', 'chance_to_gain_extra_combo_count', 'chance_to_gain_combo_count',
  'ammo_efficiency', 'blast', 'corrosive', 'damage_to_orokin', 'damage_to_scaldra', 'damage_to_techrot', 'gas',
  'heavy_attack_wind_up_speed', 'magazine_reloaded_s_when_holstered', 'magnetic', 'melee_damage_on_heavy_attack', 'parry_angle',
  'radiation', 'slam_attack_damage', 'status_damage', 'viral', 'weak_point_critical_chance', 'weak_point_damage',
];

/** A slice of the live /v2/riven/weapons catalogue, as main trims it. */
const WEAPONS = [
  { slug: 'braton', name: 'Braton' }, { slug: 'kuva_bramma', name: 'Kuva Bramma' }, { slug: 'afuris', name: 'Afuris' },
  { slug: 'nukor', name: 'Nukor' }, { slug: 'catchmoon', name: 'Catchmoon' }, { slug: 'tenet_envoy', name: 'Tenet Envoy' },
  { slug: 'rubico', name: 'Rubico' }, { slug: 'lanka', name: 'Lanka' },
];

const riven = (family, stats) => ({ isRiven: true, family, disposition: 1.2, rank: 8, stats: stats.map(([name, value]) => ({ name, value, unit: '%' })) });

test('stat slugs: every one is a live attribute, and every riven stat of the core data has one', () => {
  assert.equal(WM_ATTRIBUTES.length, 50);
  for (const [key, slug] of Object.entries(WM_STAT_SLUGS)) assert.ok(WM_ATTRIBUTES.includes(slug), `${key} -> ${slug}`);
  assert.equal(new Set(Object.values(WM_STAT_SLUGS)).size, 50, 'all 50 attributes are reachable');
  assert.equal(WM_STAT_SLUGS.BaseDamage, 'base_damage_/_melee_damage');
  assert.equal(WM_STAT_SLUGS['Melee Damage'], 'base_damage_/_melee_damage');
  assert.equal(WM_STAT_SLUGS.ElectricityDamage, 'electric_damage');
  assert.equal(WM_STAT_SLUGS.ViralDamage, 'viral');
  assert.equal(WM_STAT_SLUGS['Damage vs.Orokin'], 'damage_to_orokin');
  assert.equal(WM_STAT_SLUGS['Magazine Reload While Holstered'], 'magazine_reloaded_s_when_holstered');
  assert.equal(WM_STAT_SLUGS['Initial Combo'], 'channeling_damage');
});

test('every key of the core data\'s riven stat tables has a slug', { skip }, () => {
  const data = JSON.parse(readFileSync(coreDir + 'data/data.json', 'utf8'));
  for (const [type, table] of Object.entries(data.riven_stats)) {
    for (const key of Object.keys(table)) assert.ok(WM_STAT_SLUGS[key], `${type}: ${key}`);
  }
});

test('weapon slugs: exact name, normalised name, then the family a catalogue name stands for', () => {
  assert.equal(wmWeaponSlug('Braton', WEAPONS), 'braton');
  assert.equal(wmWeaponSlug('BRATON', WEAPONS), 'braton');
  assert.equal(wmWeaponSlug('Bramma', WEAPONS), 'kuva_bramma', 'a Kuva weapon with no plain version');
  assert.equal(wmWeaponSlug('Envoy', WEAPONS), 'tenet_envoy');
  assert.equal(wmWeaponSlug('Afuris', WEAPONS), 'afuris');
  assert.equal(wmWeaponSlug('Catchmoon (Primary)', WEAPONS), 'catchmoon');
  assert.equal(wmWeaponSlug('Nukor', WEAPONS), 'nukor');
  assert.equal(wmWeaponSlug('Soma', WEAPONS), null);
  assert.equal(wmWeaponSlug('', WEAPONS), null);
  assert.equal(wmWeaponSlug('Braton', null), null);
});

test('auction query: positives in order, the negative, recoil as WM has it, null when a slug is missing', () => {
  const q = auctionQuery(riven('Braton', [['Critical Chance', 1.86], ['Multishot', 1.11], ['Zoom', -0.3]]), WEAPONS);
  assert.deepEqual(q, { weapon: 'braton', positives: ['critical_chance', 'multishot'], negative: 'zoom' });
  // A good recoil roll is stored positive and searched as a positive (WM's positiveIsNegative).
  assert.deepEqual(auctionQuery(riven('Lanka', [['BaseDamage', 1.2], ['Recoil', 0.5]]), WEAPONS), { weapon: 'lanka', positives: ['base_damage_/_melee_damage', 'recoil'], negative: null });
  assert.equal(auctionQuery(riven('Braton', [['Critical Chance', 1], ['Wobble', 1]]), WEAPONS), null);
  assert.equal(auctionQuery(riven('Soma', [['Critical Chance', 1], ['Multishot', 1]]), WEAPONS), null);
  assert.equal(auctionQuery(null, WEAPONS), null);
});

test('query key and the warframe.market page for the same search', () => {
  const q = { weapon: 'braton', positives: ['multishot', 'critical_chance'], negative: 'zoom' };
  assert.equal(queryKey(q), 'braton|critical_chance,multishot|zoom');
  assert.equal(queryKey({ ...q, positives: ['critical_chance', 'multishot'] }), queryKey(q), 'order does not matter');
  assert.equal(queryKey({ weapon: 'braton', positives: ['multishot'], negative: null }), 'braton|multishot|');
  assert.equal(
    marketSearchUrl({ weapon: 'lanka', positives: ['base_damage_/_melee_damage', 'critical_chance'], negative: null }),
    'https://warframe.market/auctions/search?type=riven&weapon_url_name=lanka&positive_stats=base_damage_%2F_melee_damage,critical_chance&negative_stats=&polarity=any&buyout_policy=with&sort_by=price_asc',
  );
  assert.ok(marketSearchUrl(q).includes('negative_stats=zoom'));
});

/** Auction rows in main's trimmed shape, from a live Rubico critical_damage + multishot - zoom search. */
const ROWS = [
  { id: 'a1', price: 200, direct: true, status: 'ingame', seller: 'seller1', rank: 8, rerolls: 20, mr: 9, polarity: 'naramon', name: 'acrican', attributes: [], updated: '2026-10-23T04:24:11.000+00:00' },
  { id: 'a2', price: 350, direct: true, status: 'offline', seller: 'seller2', rank: 8, rerolls: 26, mr: 10, polarity: 'madurai', name: 'toxi-acrican', attributes: [] },
  { id: 'a3', price: 400, direct: true, status: 'offline', seller: 'seller3', rank: 0, rerolls: 0, mr: 13, polarity: 'naramon', name: 'acri-saticon', attributes: [] },
  { id: 'a4', price: 400, direct: true, status: 'ingame', seller: 'seller4', rank: 8, rerolls: 66, mr: 15, polarity: 'madurai', name: 'satitis', attributes: [] },
  { id: 'a5', price: 490, direct: true, status: 'offline', seller: 'seller5', rank: 8, rerolls: 7, mr: 13, polarity: 'madurai', name: 'acrican', attributes: [] },
  { id: 'a6', price: 600, direct: true, status: 'offline', seller: 'seller6', rank: 8, rerolls: 19, mr: 13, polarity: 'vazarin', name: 'acrican', attributes: [] },
  { id: 'a7', price: 999, direct: true, status: 'online', seller: 'seller7', rank: 8, rerolls: 64, mr: 16, polarity: 'madurai', name: 'acri-satidra', attributes: [] },
  { id: 'a8', price: 75590, direct: true, status: 'offline', seller: 'seller8', rank: 8, rerolls: 3, mr: 16, polarity: 'naramon', name: 'acri-tis', attributes: [] },
  { id: 'a9', price: null, direct: false, status: 'online', seller: 'seller9', rank: 8, rerolls: 1, mr: 8, polarity: 'naramon', name: 'acritis', attributes: [] },
  { id: 'a10', price: 50, direct: true, status: 'online', seller: 'seller10', rank: 8, rerolls: 1, mr: 8, polarity: 'naramon', name: 'acritis', attributes: [], closed: true },
];

test('asking prices: no bids without a buyout, no rank 0, no outliers; the median of the lowest asks', () => {
  const s = summarizeAuctions(ROWS);
  assert.equal(s.count, 6, 'the closed row, the bid, the rank-0 row and the 75590p outlier are gone');
  assert.equal(s.low, 200);
  assert.equal(s.median, 445);
  assert.equal(s.lowOnline, 200);
  assert.equal(s.onlineCount, 3);
  assert.deepEqual(s.listings.map(l => l.price), [200, 350, 400, 490, 600]);
  assert.deepEqual(s.listings[0], { price: 200, status: 'ingame', rank: 8, rerolls: 20, name: 'acrican', seller: 'seller1' });
  // Rank-0 rows count when nothing else is left.
  assert.deepEqual(summarizeAuctions([ROWS[2]]).listings.map(l => l.rank), [0]);
  // warframe.market's own row shape reads too.
  const raw = { buyout_price: 300, is_direct_sell: true, closed: false, private: false, visible: true, owner: { status: 'ingame', ingame_name: 'seller11' }, item: { mod_rank: 8, re_rolls: 4, name: 'critacron' } };
  assert.deepEqual(summarizeAuctions([raw]), { count: 1, median: 300, low: 300, lowOnline: 300, onlineCount: 1, listings: [{ price: 300, status: 'ingame', rank: 8, rerolls: 4, name: 'critacron', seller: 'seller11' }] });
  assert.deepEqual(summarizeAuctions([{ ...raw, visible: false }]), { count: 0 });
  assert.deepEqual(summarizeAuctions([]), { count: 0 });
  assert.deepEqual(summarizeAuctions(null), { count: 0 });
});

test('asking prices with the query: only the exact stat set when 3 or more listings have it', () => {
  const attrs = (pos, neg) => [...pos.map(slug => ({ slug, value: 100, positive: true })), ...(neg ? [{ slug: neg, value: -30, positive: false }] : [])];
  const row = (price, pos, neg = 'zoom') => ({ id: `p${price}`, price, direct: true, status: 'offline', seller: 's', rank: 8, rerolls: 1, name: 'x', attributes: attrs(pos, neg) });
  const two = ['critical_damage', 'multishot'];
  const rows = [row(200, two), row(400, ['multishot', 'critical_damage']), row(490, two), row(1300, [...two, 'heat_damage']), row(2500, [...two, 'heat_damage'])];
  const query = { weapon: 'rubico', positives: two, negative: 'zoom' };
  const s = summarizeAuctions(rows, { query });
  assert.equal(s.match, 'exact');
  assert.equal(s.count, 3, 'the rivens with a third positive are left out');
  assert.equal(s.median, 400);
  // Fewer than 3 exact listings: every listing counts, and the summary says the match is only similar.
  const few = summarizeAuctions(rows.slice(1), { query });
  assert.equal(few.match, 'similar');
  assert.equal(few.count, 4);
  // A query without a negative wants rows without one.
  assert.equal(summarizeAuctions(rows, { query: { ...query, negative: null } }).match, 'similar');
  // warframe.market's own rows (url_name) read the same.
  const raw = rows.map(r => ({ buyout_price: r.price, owner: { status: 'offline' }, item: { mod_rank: 8, attributes: r.attributes.map(a => ({ url_name: a.slug, value: a.value, positive: a.positive })) } }));
  assert.equal(summarizeAuctions(raw, { query }).median, 400);
  assert.equal('match' in summarizeAuctions(rows), false, 'no query, no match field');
});
