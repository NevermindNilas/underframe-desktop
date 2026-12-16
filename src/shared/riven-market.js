// warframe.market for Riven watch (docs/riven-watch-spec.md 2.1): the stat and weapon slugs a riven auction search
// takes, the search's cache key and web page, and a summary of the asking prices it returns. Pure: the requests
// themselves go through main (src/main/market.js), since the renderer's CSP allows no outside connections.
//
// Prices come from the deprecated, undocumented v1 auction search; they are asking prices, not sale prices.
import { normalizeName } from './build-recognition.js';
import { MAX_NEGATIVE, MAX_POSITIVE, rivenFamily } from './rivens.js';

/**
 * Our riven stat keys (the core data's riven_stats keys) -> warframe.market attribute slugs, checked against the live
 * /v2/riven/attributes list (50 attributes, 2026-10-27). Note the odd ones: one slug for BaseDamage and Melee Damage,
 * 'electric_damage', 'viral' (no suffix), 'damage_to_orokin' ("to", not "vs"), and 'channeling_damage' for Initial
 * Combo. The melee table's keys without spaces ("FinisherDamage") are here as the data spells them.
 */
export const WM_STAT_SLUGS = Object.freeze({
  BaseDamage: 'base_damage_/_melee_damage',
  'Melee Damage': 'base_damage_/_melee_damage',
  'Critical Chance': 'critical_chance',
  'Critical Damage': 'critical_damage',
  Multishot: 'multishot',
  'Fire Rate/Attack Speed': 'fire_rate_/_attack_speed',
  'Status Chance': 'status_chance',
  'Status Duration': 'status_duration',
  'Status Damage': 'status_damage',
  HeatDamage: 'heat_damage',
  ColdDamage: 'cold_damage',
  ElectricityDamage: 'electric_damage',
  ToxinDamage: 'toxin_damage',
  ViralDamage: 'viral',
  CorrosiveDamage: 'corrosive',
  MagneticDamage: 'magnetic',
  RadiationDamage: 'radiation',
  GasDamage: 'gas',
  BlastDamage: 'blast',
  ImpactDamage: 'impact_damage',
  PunctureDamage: 'puncture_damage',
  SlashDamage: 'slash_damage',
  'Damage vs.Grineer': 'damage_vs_grineer',
  'Damage vs.Corpus': 'damage_vs_corpus',
  'Damage vs.Infested': 'damage_vs_infested',
  'Damage vs.Orokin': 'damage_to_orokin',
  'Damage vs.Techrot': 'damage_to_techrot',
  'Damage vs.Scaldra': 'damage_to_scaldra',
  'Weak Point Damage': 'weak_point_damage',
  'Weak Point Critical Chance': 'weak_point_critical_chance',
  'Ammo Efficiency': 'ammo_efficiency',
  'Magazine Reload While Holstered': 'magazine_reloaded_s_when_holstered',
  'Magazine Capacity': 'magazine_capacity',
  'Reload Speed': 'reload_speed',
  'Ammo Maximum': 'ammo_maximum',
  'Punch Through': 'punch_through',
  'Projectile Speed': 'projectile_speed',
  Recoil: 'recoil',
  Zoom: 'zoom',
  Range: 'range',
  'Melee Range': 'range',
  'Combo Duration': 'combo_duration',
  'Initial Combo': 'channeling_damage',
  'Critical ChanceonSlide Attack': 'critical_chance_on_slide_attack',
  'Critical Chance on Slide Attack': 'critical_chance_on_slide_attack',
  FinisherDamage: 'finisher_damage',
  'Finisher Damage': 'finisher_damage',
  'Heavy Attack Efficiency': 'channeling_efficiency',
  'Heavy Attack Damage': 'melee_damage_on_heavy_attack',
  'Heavy Attack Windup Speed': 'heavy_attack_wind_up_speed',
  'Parry Angle': 'parry_angle',
  'Slam Damage': 'slam_attack_damage',
  'AdditionalCombo CountChance': 'chance_to_gain_extra_combo_count',
  'Additional Combo Count Chance': 'chance_to_gain_extra_combo_count',
  'Chance to not gainCombo Count': 'chance_to_gain_combo_count',
  'Chance to Gain Combo Count': 'chance_to_gain_combo_count',
});

/** A name as compared: normalised, without a bracketed note ("Catchmoon (Primary)" -> "catchmoon"). */
const nameKey = name => normalizeName(String(name ?? '').replace(/\([^)]*\)/g, ' '));

/**
 * The warframe.market weapon slug for a riven family from the v2 catalogue ([{ slug, name }]): by exact name, then by
 * normalised name, then by the family the catalogue's name stands for ("Kuva Bramma" for the family "Bramma"); null
 * when none fits.
 */
export function wmWeaponSlug(family, weapons) {
  const list = Array.isArray(weapons) ? weapons.filter(w => w && typeof w.slug === 'string' && w.slug && typeof w.name === 'string') : [];
  const name = String(family ?? '').trim();
  if (!name) return null;
  const exact = list.find(w => w.name === name);
  if (exact) return exact.slug;
  const key = nameKey(name);
  if (!key) return null;
  const same = list.find(w => nameKey(w.name) === key);
  if (same) return same.slug;
  const byFamily = list.filter(w => nameKey(rivenFamily(w.name)) === key).sort((a, b) => a.name.length - b.name.length);
  return byFamily[0]?.slug ?? null;
}

/**
 * The auction search for a riven (a stored riven: { family, stats: [{ name, value }] }, a stat negative when its value
 * is): { weapon, positives: [slug], negative: slug|null }, or null when the weapon or a stat has no slug. At most 3
 * positives and 1 negative, in the riven's order.
 */
export function auctionQuery(riven, weapons) {
  const stats = Array.isArray(riven?.stats) ? riven.stats : [];
  const weapon = wmWeaponSlug(riven?.family, weapons);
  if (!weapon || !stats.length) return null;
  const slugs = stats.map(s => ({ slug: WM_STAT_SLUGS[s?.name] ?? null, negative: Number(s?.value) < 0 }));
  if (slugs.some(s => !s.slug)) return null;
  const positives = slugs.filter(s => !s.negative).map(s => s.slug).slice(0, MAX_POSITIVE);
  const negative = slugs.filter(s => s.negative).map(s => s.slug).slice(0, MAX_NEGATIVE)[0] ?? null;
  if (!positives.length) return null;
  return { weapon, positives, negative };
}

/** Stable cache key for a query, positives sorted: 'braton|critical_chance,multishot|zoom'. */
export const queryKey = q => `${q?.weapon ?? ''}|${[...(q?.positives ?? [])].sort().join(',')}|${q?.negative ?? ''}`;

/**
 * The warframe.market page for the same search (opened in the user's browser): buyouts only, cheapest first.
 * Slugs are encoded one by one ("/" as %2F) and joined with commas.
 */
export function marketSearchUrl(q) {
  const list = slugs => (slugs ?? []).map(encodeURIComponent).join(',');
  const params = [
    'type=riven',
    `weapon_url_name=${encodeURIComponent(q?.weapon ?? '')}`,
    `positive_stats=${list(q?.positives)}`,
    `negative_stats=${list(q?.negative ? [q.negative] : [])}`,
    'polarity=any',
    'buyout_policy=with',
    'sort_by=price_asc',
  ];
  return `https://warframe.market/auctions/search?${params.join('&')}`;
}

/** At most this many cheapest asks make the median. */
const MEDIAN_OF = 8;
/** Asks above this many times the median are dropped as outliers. */
const OUTLIER = 3;
/** Listings kept for the card. */
const LISTINGS = 5;
/** The fewest listings with exactly the riven's stat set for the price to come from them alone. */
const EXACT_MIN = 3;

const finite = v => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function median(sorted) {
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * A row's stat set as a query key ('critical_damage,multishot|zoom'), from main's trimmed attributes ({ slug,
 * positive }) or warframe.market's own ({ url_name, positive }); null when the row has none.
 */
function statSetOf(a) {
  const list = Array.isArray(a.attributes) ? a.attributes : Array.isArray(a.item?.attributes) ? a.item.attributes : null;
  if (!list?.length) return null;
  const slug = x => String(x?.slug ?? x?.url_name ?? '');
  const positives = list.filter(x => x && x.positive !== false).map(slug).sort();
  const negatives = list.filter(x => x && x.positive === false).map(slug).sort();
  return `${positives.join(',')}|${negatives.join(',')}`;
}

/** One auction row in main's trimmed shape; warframe.market's own v1 shape is read too. */
function rowOf(a) {
  return {
    stats: statSetOf(a),
    price: finite(a.price ?? a.buyout_price),
    status: String(a.status ?? a.owner?.status ?? 'offline'),
    rank: finite(a.rank ?? a.item?.mod_rank),
    rerolls: finite(a.rerolls ?? a.item?.re_rolls),
    name: String(a.name ?? a.item?.name ?? ''),
    seller: String(a.seller ?? a.owner?.ingame_name ?? ''),
    open: a.closed !== true && a.private !== true && a.visible !== false,
  };
}

/**
 * Asking-price summary of auction rows (main's trimmed shape, docs/riven-watch-spec.md 2.2): drops closed, private and
 * invisible rows and rows without a buyout price, rank-0 rows unless nothing else is left, and asks above 3x the
 * median. Returns { count, median (of the lowest up to 8 asks), low, lowOnline (cheapest seller in game or online,
 * or null), onlineCount, listings: up to 5 cheapest [{ price, status, rank, rerolls, name, seller }] }, or
 * { count: 0 } when nothing is left.
 * With the search's `query` (auctionQuery): warframe.market's search also returns rivens with a third positive (or
 * a negative) besides the ones asked for, usually dearer, so when at least 3 listings have exactly the riven's stat
 * set only those count; the summary then also says `match: 'exact'|'similar'`.
 */
export function summarizeAuctions(auctions, { query = null } = {}) {
  let rows = (Array.isArray(auctions) ? auctions : []).filter(a => a && typeof a === 'object').map(rowOf)
    .filter(r => r.open && r.price != null && r.price > 0);
  const ranked = rows.filter(r => r.rank !== 0);
  if (ranked.length) rows = ranked;
  if (!rows.length) return { count: 0 };
  let match = null;
  if (query) {
    const want = `${[...(query.positives ?? [])].sort().join(',')}|${query.negative ?? ''}`;
    const exact = rows.filter(r => r.stats === want);
    match = exact.length >= EXACT_MIN ? 'exact' : 'similar';
    if (match === 'exact') rows = exact;
  }
  const all = median(rows.map(r => r.price).sort((a, b) => a - b));
  rows = rows.filter(r => r.price <= all * OUTLIER).sort((a, b) => a.price - b.price);
  const online = rows.filter(r => r.status === 'ingame' || r.status === 'online');
  return {
    count: rows.length,
    median: median(rows.slice(0, MEDIAN_OF).map(r => r.price)),
    low: rows[0].price,
    lowOnline: online.length ? online[0].price : null,
    onlineCount: online.length,
    listings: rows.slice(0, LISTINGS).map(({ price, status, rank, rerolls, name, seller }) => ({ price, status, rank, rerolls, name, seller })),
    ...(match ? { match } : {}),
  };
}
