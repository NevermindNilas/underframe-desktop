# Riven watch

Status: specified 2026-10-27; built by parallel agents against the interfaces below and integrated; see 4 for what
differs.

A second top-level tab, **Riven watch**, that the user turns on while cycling (rerolling) a riven in Warframe. It reads
the cards from the Warframe window with Windows OCR, grades every stat of the current and the new roll, prices both
on warframe.market, and says which to keep. Nothing is drawn on the game and nothing hooks into it: the app only
captures the game window's pixels (the same `desktopCapturer` capture as "Read from game window") and reads them.

Research behind this spec (2026-10-27, summarised):

- **Dispositions are gone** (Hotfix 44.1.3, 2026-10-22): every riven is graded at disposition 1.2
  (`RIVEN_DEFAULT_DISPOSITION`). warframe.market's and WFCD's per-weapon dispositions are stale; do not use them.
- **Grades** (44bananas' nanabot scale, also RivenLens): `d = (value / mid - 1) * 100` with the riven's real stat
  counts (2+0, 2+1, 3+0, 3+1 multipliers in `rivens.js`).
  S >= 9.5, A+ >= 7.5, A >= 5.5, A- >= 3.5, B+ >= 1.5, B >= -1.5, B- >= -3.5, C+ >= -5.5, C >= -7.5, C- >= -9.5, F
  below; outside +-11.1 is "?" (a misread, the wrong rank or the wrong weapon). A value whose display rounding
  (+-0.05 of the shown number) could fall into the next grade is a "boundary" read.
- **Negatives**: graded so that a *smaller* penalty is the better grade (nanabot), and a negative on a stat in the
  harmless list (below) is marked harmless, which counts in the riven's favour.
- **Cycle screen** (English client): before cycling, one card plus "LOCK TRAIT" and "CYCLE FOR <kuva> N"; after,
  two cards, an arrow, "CONFIRM", "FITS IN" (the weapon) and "SHOW RANKED". The selected card is large and bright,
  the other small and dim, and either can be selected, so size never says which is new. Old vs new is decided by
  memory: the card matching the roll seen before the cycle is the old one; without that memory, left is old.
  Cards show "MR 12" and a reroll count; with SHOW RANKED ticked the values are rank 8.
- **Kuva per cycle**: 900, 1000, 1200, 1400, 1700, 2000, 2350, 2750, 3150, then 3500; a locked trait doubles it
  (not for a spliced trait). The button's "CYCLE FOR N" (OCR may misread the kuva icon as a leading letter) snaps
  to that table.
- **warframe.market**: v2 (`/v2/riven/weapons`, `/v2/riven/attributes`, `/v2/versions`) for catalogues; prices only
  from the deprecated, undocumented v1 `GET /v1/auctions/search?type=riven&weapon_url_name=X&positive_stats=a,b,c&negative_stats=y&buyout_policy=with&sort_by=price_asc`
  (up to 100 rows, envelope `{payload:{auctions}}`). Fair use: a descriptive User-Agent with a contact, 3 req/s
  general, **10-20 per minute for auction search**, cache and reuse, no tight polling, 429/509 on overuse, access
  may be cut without notice. Values in auctions are display numbers ("129.7" = +129.7%, faction stats as x1.04,
  recoil negative when good, `positive:false` for the negative), at the listing's `mod_rank`.

## 1. What the user sees

```
[≡][icon]  ( Builds | Riven watch • )                                   [caption buttons]
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ (●) Watch Warframe   Watching: open a riven's Cycle screen      [Read now] [⚙ Rank: Auto ▾] │
├────────────────────────────────┬─────────────────────────────────────────────────────┤
│ CURRENT ROLL   Braton  Grade B+ │ NEW ROLL   Braton           Grade A-   ▲ better      │
│ +152.3% Critical Chance  A  ▮▮▮│ +165.0% Multishot           S                        │
│ +98.1% Multishot         B- ▮▮ │ +140.2% Critical Damage     A                        │
│ -41.6% Zoom   harmless   C     │ -30.0% Zoom    harmless     A                        │
│ ~ 120p  (8 listings, 95p online)│ ~ 300p  (3 listings)        [warframe.market ↗]      │
│ [Save to my rivens]             │ [Save to my rivens]                                 │
├────────────────────────────────┴─────────────────────────────────────────────────────┤
│ Verdict: keep the NEW roll: better stats (A- vs B+) and worth more (~300p vs ~120p).  │
│ [Test both in my build]   (opens the riven compare on the open build)                 │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ This session: 7 cycles · about 9,150 kuva       Roll history (newest first) ...       │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

- The tab is a `TabList` in the top bar ("Builds", "Riven watch"); the choice persists (`ui.appTab`). Ctrl+1 / Ctrl+2
  switch tabs. While watching, the tab shows a small live dot so the user knows it is on from the Builds tab too.
- Watching is **off at every start** and only runs while switched on. It keeps running on the Builds tab.
- Build-only top bar controls (hamburger, build name, undo/redo, import, save) are hidden on the Riven watch tab, and
  build shortcuts (Ctrl+S, Ctrl+B, Ctrl+Z ...) do nothing there.
- Statuses (one line, `role="status"`): Off; Waiting for Warframe (no game window; checks every 3 s); Watching:
  open a riven's Cycle screen; Reading...; Riven read (screen: cycle result / cycle / riven); Game minimised;
  OCR language missing (with "Open language settings"); Paused after errors (with Retry).
- Without the game: **Read a screenshot** (file or Ctrl+V paste) runs the same reading on an image, so the tab works
  for testing and for screenshots taken earlier.
- Each card: weapon, the riven's generated name when read, per-stat value, letter grade (coloured chip), roll position
  bar (min..max with the value marked), "harmless" tag on harmless negatives, "?" with a tooltip on out-of-range
  reads, a boundary marker; overall grade and score; price block; "Save to my rivens"; MR and rerolls when read.
- Rank: Auto (default; inferred: rank 8 when SHOW RANKED is ticked or the values fit rank 8, else the rank all
  stats fit) or a fixed 0-8 the user picks. The inferred rank is shown ("rank 8, from Show ranked").
- Verdict: compares the two rolls on the overall score, then the price, and names the reasons. When the open build's
  weapon is the riven's family, **Test both in my build** switches to Builds and opens the existing riven compare
  (`openRivenTool('compare', { compare: { rivens, notes } })`) with both rolls.
- Roll history for the session: newest first, each roll's stats summary, overall grade, price, which one was kept
  (when the screen went back to one card and it matched), and the estimated kuva (from the cost table, or the read
  "CYCLE FOR" value). "Clear" empties it. Kept in memory only.
- Prices: "Prices from warframe.market" switch (on by default). Asking prices, not sale prices; the block says so in
  a tooltip. One automatic lookup per new stat set; cached; a refresh button per card; when rate-limited, "Prices
  paused, retrying at 14:02".

## 2. Files and interfaces

Rules for every file: the repo's style (header comment saying what the file is with a reference to this spec,
JSDoc on exports, British spelling in comments and UI text, Fluent tokens), pure logic in `src/shared` with tests,
renderer and main thin. Never change the CSP. Never reject over IPC: resolve `{ error: { code, message } }`.

### 2.1 Shared (pure, tested): owner A

`src/shared/riven-grade.js`

```js
export const GRADE_STEPS            // [{ grade: 'S', min: 9.5 }, { grade: 'A+', min: 7.5 }, ... { grade: 'F', min: -Infinity }]
export const OUT_OF_RANGE = 11.1    // |d| above this: grade '?'
export const HARMLESS_NEGATIVES     // Set: 'Zoom', 'Ammo Maximum', 'Recoil', 'Projectile Speed', 'ImpactDamage',
                                    // 'PunctureDamage', 'Damage vs.Grineer', 'Damage vs.Corpus', 'Damage vs.Infested',
                                    // 'Magazine Reload While Holstered', 'Finisher Damage', 'Combo Duration' (tunable)
export function gradeLetter(deviation)            // number -> 'S'..'F' or '?'
/**
 * Grade one riven. `stats`: [{ key, effective, negative }] (effective = the in-game value as a fraction, as
 * recognizeRivens gives it; recoil and "Damage vs." already turned back). Returns
 * { rank, disposition, layout: '2_1' | ..., stats: [{ key, label, effective, negative, harmless, deviation,
 *   grade, quality (0..1 within the roll range, 1 = best; for a negative 1 = smallest penalty), range: { min, mid, max },
 *   outOfRange, boundary }], score (0-100), grade (overall letter), tier: 'great'|'good'|'ok'|'bad', reasons: [text] }
 */
export function gradeRiven(stats, data, weapon, { rank = 8, disposition = 1.2 } = {})
/** Ranks 0-8 at which every stat fits its roll range (+-rounding): { rank (best guess or null), candidates: [r] }. */
export function inferRivenRank(stats, data, weapon, { disposition = 1.2 } = {})
/** Compare two graded rivens: { better: 'a'|'b'|'same', scoreDelta, reasons: [text] }. Price optional. */
export function compareGraded(a, b, { priceA = null, priceB = null } = {})
```

Overall score: the stat desirability for guns (high: Critical Chance, Critical Damage, Multishot, BaseDamage;
medium: Status Chance, Fire Rate/Attack Speed, the four base elements, Status Duration / Damage, Weak Point stats,
Punch Through; low: everything else; for melee: Critical Chance, Critical Damage, Melee/BaseDamage, Attack Speed,
Range, Status Chance, elements high/medium) weighted by roll quality (`0.9 + 0.2*quality`), plus a negative term
(none: 0; harmless: +small; harmful: minus by desirability of that stat) scaled to 0-100. Tier cut-offs over score.
The weights live in one exported table so they can be tuned. Document it as a heuristic in the UI tooltip.

`src/shared/riven-market.js`

```js
export const WM_STAT_SLUGS            // internal key -> WM slug, the full table in research (BaseDamage and
                                      // Melee Damage -> 'base_damage_/_melee_damage', ElectricityDamage -> 'electric_damage',
                                      // ViralDamage -> 'viral', Damage vs.Orokin -> 'damage_to_orokin', Magazine Reload
                                      // While Holstered -> 'magazine_reloaded_s_when_holstered', Initial Combo ->
                                      // 'channeling_damage', ...)
/** The WM weapon slug for a riven family from the v2 catalogue ([{ slug, name }]), by exact then normalised name. */
export function wmWeaponSlug(family, weapons)
/** { weapon, positives: [slug], negative: slug|null } for a riven, or null when a stat has no slug. */
export function auctionQuery(riven, weapons)
/** Stable cache key for a query: 'braton|critical_chance,multishot|zoom'. */
export const queryKey = q => ...
/** The warframe.market page for the same search (the user's browser): https://warframe.market/auctions/search?... */
export function marketSearchUrl(q)
/**
 * Asking-price summary of auction rows (main's trimmed shape, 2.2): drops closed/private/invisible and rows without
 * a buyout, rank-0 rows unless nothing else is left, outliers above 3x the median; returns
 * { count, median (of the lowest up to 8 asks), low, lowOnline (ingame/online sellers), onlineCount,
 *   listings: up to 5 cheapest [{ price, status, rank, rerolls, name, seller }] } or { count: 0 }.
 */
export function summarizeAuctions(auctions)
```

`src/shared/riven-watch.js`

```js
export const KUVA_COSTS = [900, 1000, 1200, 1400, 1700, 2000, 2350, 2750, 3150, 3500]
/** Kuva for cycle n (1-based; 3500 from the 10th), doubled when locked. */
export function kuvaCost(n, { locked = false } = {})
/** The nearest cost in the table to a read number ("a,000" -> 1000), or null. */
export function snapKuva(text)
/**
 * Which screen an OCR result shows, from its words: 'cycle-result' (CONFIRM / FITS IN / SHOW RANKED),
 * 'cycle' (CYCLE FOR / LOCK TRAIT), 'riven' (stat lines but no such words), 'none'.
 */
export function classifyScreen(lines)
/**
 * Read a watch frame: { screen, weapon (data weapon or null), weaponFrom: 'fits-in'|'title'|'hint'|null,
 *   cards: [{ side: 'left'|'right'|'single', riven, stats (recognizeRivens' rows), unread, box, title, mr, rerolls,
 *   showRanked }], cycleCost: number|null, showRanked: boolean|null }.
 * The weapon comes from the FITS IN panel, else the cards' titles (rivenWeaponFamily), else `weaponHint`.
 */
export function readWatchFrame(ocr, data, { weaponHint = null } = {})
/** A stable signature of a riven's stats (keys, signs and values rounded to 0.1 of the shown number). */
export function rivenSignature(riven)
/**
 * The session reducer: (session, frame, { now }) -> session. session = { before, after, history: [roll],
 * cycles, kuva, lastSingle, pending } where a roll is { id, at, riven, signature, weapon, kept: null|true|false }.
 * - cycle-result with two cards: the card whose signature equals the last single card seen (or the previous
 *   `before`) is `before`, the other `after`; else left is before. A new pair (new `after` signature) counts one
 *   cycle and adds the cycle's kuva (the read cost or the table) and an entry to history.
 * - a single card ('cycle' or 'riven') after a pair: if it matches `after`, the new roll was kept, else the old;
 *   it becomes `lastSingle` and the history entry's `kept` is set.
 * - an identical frame changes nothing (same object returned).
 */
export function advanceSession(session, frame, { now })
export const emptySession = () => ({ ... })
```

`src/shared/riven-recognition.js` may gain small, tested improvements (OCR look-alikes from research: "0/0" for
"%", "xl .32" for "x1.32", split numbers "+1 15.4%", a lock icon read as "O"/"0"/"@" before a stat), and an option
to take lines from any pass (`passes: ['full', 'riven']`). Existing tests must keep passing.

Tests: `test/riven-grade.test.js`, `test/riven-market.test.js`, `test/riven-watch.test.js`, with hand-made OCR (see
`test/riven-recognition.test.js` `ocrOf`) for a cycle-result screen (two cards, CONFIRM, FITS IN Braton, SHOW
RANKED), a cycle screen (one card, CYCLE FOR 1,400, LOCK TRAIT) and a session over a sequence of frames.

### 2.2 Main process: owner B

`src/main/ocr/windows-ocr.ps1` gains `-Serve`: load WinRT and the engine once, then read one image path per stdin
line and write one JSON line per image on stdout (same per-image shape, or `{"error":..}` for that image), until
stdin closes. The one-shot mode stays as it is.

`src/main/ocr/ocr-server.js`: `createOcrServer({ spawn, scriptPath, powershell, idleMs = 60000 })` ->
`{ recognize(file, { timeoutMs }) -> { lines, width, height, language }, close() }`. Starts the helper lazily, one
request at a time, restarts it after a crash or a timeout, closes it after `idleMs` unused and on app quit. Rejects
with the same `OcrError` codes as `index.js`.

`src/main/riven-watch-frame.js` (pure, tested): the region and change detection.

```js
/** The part of the game frame the watcher reads: the 16:9 UI area's x 0.2-1.0, y 0.30-0.97 (cards, CONFIRM, FITS IN, SHOW RANKED, CYCLE FOR). */
export function watchRegion(width, height)
/** A tiny greyscale signature (e.g. 32x18 means) of a BGRA bitmap region, and the mean absolute difference of two. */
export function frameSignature(bgra, width, height, region)
export function signatureDistance(a, b)
/** The poll decision: { changed, stable } from the last signatures (stable = unchanged for `settle` polls after a change). */
export function nextPollState(state, signature, { threshold, settle = 1 })
```

`src/main/riven-watch.js`: the loop. `createRivenWatch({ capture, ocr, send, now, setTimeout })`, where `capture`
gives the Warframe window at a requested size (desktopCapturer, `pickGameSource`), `ocr` is the server, and `send`
pushes events to the renderer.

- Off until `start()`. Poll the game window every 1000 ms with a small thumbnail (about 640 px wide) for change
  detection; every 3000 ms while no game window is found. When the watch region changed and then stayed the same for
  one more poll, capture once at full size, crop the watch region, scale it so the UI height is about 1700 px (at
  most 3x, at least 1x), and recognise it with the OCR server. Never two reads at once; skip polls while reading.
  `readNow()` reads at once regardless of change.
- Events (`send('uf:rivenWatch:event', e)`):
  - `{ type: 'state', state: { on, status: 'off'|'no-game'|'minimised'|'watching'|'reading'|'error', error: {code,message}|null, lastReadAt } }`
  - `{ type: 'frame', frame: { seq, at, width, height (the full game frame), region, lines (word boxes mapped back to the full frame's pixels, pass 'riven'), ms } }`
- After 3 OCR failures in a row: status 'error', polling stops until `start()` again ("Paused after errors").
- `stop()` stops polling and closes nothing else; app quit closes the OCR server.

`src/main/market.js`: the warframe.market client, `createMarket({ fetch, userAgent, dir, now, sleep, log })`.

- One serial queue for all calls; at least 1 s between any two requests and **at least 6 s between auction
  searches** (10 per minute). 429/509: honour `Retry-After`, else back off 10, 20, 40, 60 s; while backing off,
  calls resolve at once with `{ error: { code: 'rate-limited', retryAt } }` and are not queued. 5xx: one retry
  after 5 s. 403/404 from v1: `{ error: { code: 'unavailable' } }` for the rest of the session. Network failure:
  `'offline'`. 10 s timeout per request.
- Headers: `User-Agent: UnderframeDesktop/<version> (+https://github.com/NevermindNilas/underframe-desktop)`,
  `Accept: application/json`, `Platform: pc`, `Language: en`, `Crossplay: true`.
- `catalog()` -> `{ weapons: [{ slug, name, group, rivenType }], attributes: [{ slug, name, unit, positiveOnly,
  negativeOnly, positiveIsNegative }], fetchedAt }`: from `/v2/riven/weapons` and `/v2/riven/attributes`, kept in
  `<userData>/market-cache.json` and refreshed when `/v2/versions`' `data.collections.rivens` changes, checked at
  most once per 24 h.
- `rivenAuctions({ weapon, positives, negative, refresh = false })` -> `{ auctions, fetchedAt, cached }`. Validates
  the slugs against the catalogue (`'bad-request'` otherwise), at most 3 positives and 1 negative. Cached 20 min in
  memory and on disk (max 200 entries), keyed by the query; `refresh` bypasses the cache only if the entry is older
  than 60 s. Trimmed auction shape: `{ id, price (buyout_price), direct (is_direct_sell), status (owner.status),
  seller (owner.ingame_name), rank (item.mod_rank), rerolls (item.re_rolls), mr (item.mastery_level), polarity,
  name (item.name), attributes: [{ slug, value, positive }], updated }`, only visible, open, non-private rows.
- `status()` -> `{ backoffUntil, unavailable }`.

IPC (registered through `main.js`'s `handle`): `uf:rivenWatch:start`, `uf:rivenWatch:stop`, `uf:rivenWatch:readNow`,
`uf:rivenWatch:state`, `uf:market:catalog`, `uf:market:rivenAuctions`, `uf:market:status`. Preload:

```js
rivenWatch: { start(), stop(), readNow(), state(), onEvent(fn) },     // onEvent: removeAllListeners + on, like updates.onState
market: { catalog(), rivenAuctions(query), status() },
```

plus stubs in `src/renderer/platform.js`'s browser fallback. `src/main/external.js`: add `warframe.market` to
`EXTERNAL_HOSTS` (and update `test/protocol.test.js`). Automated runs (smoke, scenes) never call warframe.market:
`market` resolves `{ error: { code: 'offline' } }` there unless `UF_MARKET_FIXTURE=<json file>` gives canned
responses.

Tests: `test/market.test.js` (fake fetch and clock: spacing, backoff, cache, trimming, slug validation, never
throws), `test/riven-watch-frame.test.js`, `test/riven-watch-loop.test.js` (fake capture/ocr/timers),
`test/ocr-server.test.js` (fake spawn).

### 2.3 Renderer: owner C

`src/renderer/riven-watch-flow.js` owns `store.rivenWatch`:

```js
{ on, status, error, lastReadAt,
  frame: readWatchFrame result | null, session: advanceSession state,
  rank: 'auto' | 0..8, rankUsed: { rank, from: 'show-ranked'|'fit'|'user'|'default' },
  pricesOn: true, prices: { [queryKey]: { status: 'loading'|'done'|'error', summary, error, fetchedAt, url } },
  catalog: { status, weapons } }
```

- `startWatch()`, `stopWatch()`, `readNow()`, `readImage({ source: 'file'|'clipboard', bytes })` (reuses
  `prepareImage` and `uf.ocr.recognize`, then the same frame path with `pass` 'full' lines), `setRank`,
  `setPricesOn`, `refreshPrice(side)`, `saveToLibrary(side)`, `testInBuild()`, `clearHistory()`.
- Frames: `readWatchFrame` (weapon hint: the open build's weapon) -> `advanceSession` -> grades (computed in a
  selector/hook, memoised, not stored) -> price lookups for any `before`/`after` riven whose query has no fresh
  entry, through `uf.market` (catalogue first, once). A frame with nothing read changes nothing.
- Announce politely: "New roll: Braton, grade A-, about 300 platinum" (once per new roll).
- `ui.appTab` ('builds' | 'riven-watch') in `DEFAULT_UI` and `loadUi`; `actions.setAppTab(tab)`.
- Persisted per-user prefs in `ui`: `rivenWatchRank`, `rivenWatchPrices`.

`src/renderer/ui/RivenWatch.jsx`: the tab panel (`role="tabpanel"`, `data-pane="riven-watch"`, added to the F6 order);
`ui/TopBar.jsx`: the `TabList`; `ui/App.jsx`: shows `RivenWatch` instead of the library and workspace on that tab;
`ui/shortcuts.js`: Ctrl+1/Ctrl+2 and build shortcuts disabled on the riven tab; document title "Riven watch -
Underframe Desktop" there. Data testids: `app-tab-builds`, `app-tab-riven-watch`, `riven-watch-toggle`,
`riven-watch-read-now`, `riven-watch-card-before`, `riven-watch-card-after`, `riven-watch-verdict`,
`riven-watch-history`.

## 3. Privacy and fair use

- Frames stay in memory; nothing is written to disk except the OCR helper's temp PNG, removed after each read.
- Only the window titled exactly "Warframe" is captured (`game-window.js`).
- warframe.market sees: the weapon and stat names of a riven being priced, the app's name and version. No user data.
- Prices are fetched only while the switch is on and only for new stat sets; nothing polls the market.

## 4. As built

Built 2026-10-27 by three parallel owners against sections 1-3, then integrated. This section records what differs
from the interfaces above; where it disagrees with them, it wins.

### Files

- Shared (pure, tested): `src/shared/riven-grade.js`, `src/shared/riven-market.js`, `src/shared/riven-watch.js`;
  additions to `src/shared/riven-recognition.js`. Tests: `test/riven-grade.test.js`, `test/riven-market.test.js`,
  `test/riven-watch.test.js`, two more in `test/riven-recognition.test.js`.
- Main: `src/main/ocr/ocr-server.js`, `src/main/ocr/ocr-error.js` (`OcrError` without Electron),
  `src/main/riven-watch-frame.js`, `src/main/riven-watch.js`, `src/main/market.js`; `windows-ocr.ps1 -Serve`;
  `captureGameImage(width)` in `ocr/capture-game.js`; IPC and quit clean-up in `main.js`; `preload.cjs`,
  `platform.js` (browser stubs), `external.js` (`warframe.market`). Tests: `test/ocr-server.test.js`,
  `test/riven-watch-frame.test.js`, `test/riven-watch-loop.test.js`, `test/market.test.js`, `test/protocol.test.js`.
- Renderer: `src/renderer/riven-watch-flow.js`, `src/renderer/riven-watch-view.js` (the tab's wording and small
  decisions, pure; `test/riven-watch-view.test.js`), `src/renderer/ui/RivenWatch.jsx` (the flow on the controller:
`test/riven-watch-flow.test.js`); small additions to
  `controller.js`, `ui/TopBar.jsx`, `ui/App.jsx`, `ui/shortcuts.js`, `ui/Dialogs.jsx`, `ui/DropOverlay.jsx`
  (an image dropped or pasted on the tab is read as a riven), `riven-tools-flow.js` (`imageFrom` exported).
- Scenes (`src/renderer/scenes.js`): `40-riven-watch-empty`, `40b-riven-watch-cycle` (hand-made OCR frames through
  `handleFrame`, prices offline) and `40c-riven-watch-prices` (the same cycle priced through `sceneMarket()`, a
  stand-in for warframe.market, via `setMarketStandIn`).

### Deviations

- **Tab shortcuts**: Ctrl+1 / Ctrl+2 stay the slot shortcuts on Builds. Ctrl+Tab / Ctrl+Shift+Tab (and
  Ctrl+PageDown / Ctrl+PageUp) switch tabs from either tab; on Riven watch Ctrl+1 goes back to Builds and Ctrl+V
  reads a screenshot from the clipboard.
- **Grades**: the weights table is `SCORE_WEIGHTS` (with `statWeight(key, weapon)`); tiers great >= 75, good >= 55,
  ok >= 35. The overall letter is the mean deviation of the stats that fit, the tier comes from the score, so they
  can disagree (a B- roll of wanted stats is "Great stats"); the card labels the tier as stat choice and the tooltip
  says so. `compareGraded` also returns `by: 'score'|'price'|null`; scores within 3 points are "similar" and the
  price decides (prices differ at 10p or 15%). `HARMLESS_NEGATIVES` also holds `'FinisherDamage'` (the melee key).
- **Signatures**: `rivenSignature` rounds "Damage vs." multipliers to 0.01 (shown with two decimals).
- **Session**: a single card matching neither roll leaves `kept` null. Rolls also carry `kuva`, `kuvaFrom`
  ('read'|'rerolls'|'session') and `cycle`; `before`/`after` keep `{ at, riven, signature, weapon, stats, title, mr,
  rerolls }`; `pending` is the id of the newest roll whose fate is unknown; a new pair with no single card between
  settles the previous pair's `kept`. `readWatchFrame` reads the 'riven' pass when there is one, else 'full'.
  OCR reads the same card a little differently (the selected card turns bright): `sameRoll(a, b)` (exported) says
  two reads are one roll (same family, stat keys and signs, values within 1.5% or 0.15, one stat line more or less
  when two or more match). A pair whose cards each match `before`/`after` this way (and with the same reroll
  counts when read) is a re-read: the rolls are replaced in place and no cycle is counted. Old vs new and `kept`
  fall back to it after exact signatures. The read CYCLE FOR cost and rerolls count only when the pair's old card
  is that single card. `restoreHistory(session, cleared)` (exported) is Clear's Undo: the cleared rolls, cycles and
  kuva go back under whatever was read since.
- **Recognition**: new exports `ocrRows(lines)` and `cleanStatText(raw)`; `recognizeRivens` takes `passes`; stat
  rows carry `negative`.
- **Prices**: `summarizeAuctions(auctions, { query })`: warframe.market's search also returns rivens with a third
  positive besides the ones asked for (dearer: in the live Rubico sample the 2+1 asks were 200-700p, the 3+1 up to
  12000p), so with the query, when 3 or more listings have exactly the riven's stat set only those count, and the
  summary says `match: 'exact'|'similar'`. It also reads warframe.market's raw v1 rows. The market link adds
  `polarity=any`.
- **Main**: `createOcrServer` also takes `language`, `platform`, timers and `log`; a failed image keeps the helper,
  a crash, timeout or garbled answer restarts it. `createRivenWatch` also takes `images` (`createTempImages`),
  `clearTimeout` and `log`; `start()` resolves after the first poll; `readNow()` works while off, resolves
  `{ frame }` or `{ error }` (`game-not-found`, `game-minimized`, OCR codes); a missing OCR language, PowerShell or
  platform pauses the watch on the first failure; a successful read while paused resumes it. `createMarket` takes
  spacing and timeout options; all times are epoch ms; error codes `rate-limited`, `unavailable`, `offline` (also
  the 10 s timeout), `bad-request`, `failed`; identical concurrent searches share one request; `Retry-After` is
  capped at 30 min; no negative stat leaves `negative_stats` out (any negative or none). Searches are cached in
  memory only (the file keeps the catalogue; an older file with searches is rewritten without them).
  `cancel({ keep: [queryKey] })` -> `{ cancelled }` drops the searches still waiting in the queue for other stat
  sets (they resolve `{ error: { code: 'cancelled' } }`; one already sent finishes); IPC `uf:market:cancel`,
  preload `market.cancel(options)`. `captureGameImage(width, { aspect, maxUiHeight })`: while the last capture
  found no game, it first lists the windows with a 0x0 thumbnail (no pixels captured) and only captures once a
  "Warframe" window exists; a read is captured at `readCaptureSize` (`riven-watch-frame.js`: the game's shape from
  the last poll within the largest display, no bigger than a 1700 px UI area), not at the display's size.
  `createTempImages().close()` is synchronous (quit). A poll that outlives a stop() and start() schedules the next
  one, so a watch that is on always has one.
- **Automated runs**: `UF_WATCH_IMAGE=<png>` stands in for the game window (without it no game is found);
  `UF_MARKET_FIXTURE=<json>` maps API paths (with their query) to bodies or `{ $status, $headers, $body }`.
- **Renderer**: extra store fields `frameAt`, `imageBusy`, `catalog.at` (`catalog.status` may be 'idle');
  `readImage({ source: 'file'|'clipboard'|'drop'|'paste', bytes, blob })` reads only the 'full' pass; extra flow
  exports `watchView(state)` (grades, prices and the verdict, memoised), `handleFrame(raw)`, `ensureListening()`,
  `syncRivenWatch()` and `setMarketStandIn(stub)` (scenes: prices with no network). Clear empties the history and
  the session's counts with an Undo; the two cards on screen stay. Read now says "No riven was found on the game
  screen" (with the text read) when the frame has no riven. A successful read clears a missing-OCR-language error
  unless main is paused on it. Each price round, Watch off and Prices off cancel the searches main still has queued
  (all but the rolls on screen; Prices off: all). A rate-limited catalogue is retried at its `retryAt`.

### Gaps

- Nothing has been checked on real game captures: card and footer positions, the reroll glyph, kuva misreads, the
  SHOW RANKED tick (read from the character after the label; likely often null, so the rank comes from the values),
  `CHANGE_THRESHOLD = 2` and the cost of a 1 s `desktopCapturer` poll with the game running.
- Exclusive fullscreen gives black frames, which read as nothing; nothing says so.
- Melee: `rivenTypeOf` has no melee type, so melee rivens are not graded (the melee weights are unused).
- Live warframe.market was not called; the `Crossplay: true` header and an empty `negative_stats` are unverified.
- The tab has no smoke check (`src/renderer/smoke.js` was being edited for other work); the scenes cover it.
