# Underframe Desktop

A desktop app for Windows and Linux for planning Warframe gun builds and simulating their
damage. It is a friendlier front end for [Underframe](https://www.underframe.site)
and runs Underframe's damage engine locally, used with the Underframe
developer's permission.

## Download

Get the latest version from the [Releases page](https://github.com/NevermindNilas/underframe-desktop/releases/latest):

- `Underframe-Desktop-Setup-<version>.exe`: the installer (you can pick the folder; Start menu and desktop shortcuts)
- `Underframe-Desktop-<version>-Portable.exe`: the portable app, which runs without installing

- `Underframe-Desktop-<version>-x86_64.AppImage`: Linux. Make it executable and run it; nothing else needs installing

Windows 10 or 11, 64-bit, or 64-bit Linux. The app isn't code-signed, so Windows SmartScreen may warn the first time you run
it: choose **More info**, then **Run anyway**. Everything runs on your PC: builds and rivens are saved
locally, and screenshots are read on your PC, never uploaded: with Windows' own text recognition or Tesseract, which is
included in the app (on Windows you choose under Import or on the Riven watch tab; Linux uses Tesseract).

The installed app keeps itself up to date: it asks github.com for a newer release 10 seconds after it starts
and every 6 hours, downloads it in the background and installs it when you choose **Restart to update** or
quit the app. The AppImage does the same. About › **Check for updates automatically** turns the checks off; **Check for updates** checks
now. The portable app can't replace itself: it only tells you a newer version is out. Versions from before
the updater (2026.10.25) need the new installer once.

Versions are named by their release date (`2026.10.25`).

## Features

- Build library: save, rename, annotate and reopen builds
- Featured builds to start from
- Arsenal-style editor: stats, slot cards built from the card art, Exilus and arcane slots, capacity
  with slot polarities (Forma) and the Orokin Catalyst
- Card gallery with smart search (`cc`, `drain<=6`, `pol:v`, `is:exilus`, "Did you mean"), filters,
  drag and drop and keyboard pick-up; compatibility and conflict checks on every card
- Weapon arcanes and conditional mods (Galvanized and the like), simulated at the stacks you set
- Rivens: your own rolls, disposition, rank and polarity, kept in a library of your rivens (import and export), or read
  from a screenshot; the site's riven tools: Slot my riven, Auto riven (the best roll for the build), Rolls data (CSV)
  and a compare of two rivens
- Riven watch (a second tab): while you cycle a riven in Warframe, reads the Cycle screen from the game window with
  text recognition on your PC, grades every stat of the current and the new roll (S to F, at disposition 1.2), prices
  both with asking prices from warframe.market, and says which roll to keep; it also counts the session's cycles and
  kuva. Nothing is drawn on or hooked into the game; a screenshot works without it (docs/riven-watch-spec.md)
- External buffs and target statuses, with presets
- Weapon options: Progenitor bonuses, exalted weapons' ability strength, weapon passives, Incarnon evolutions (a perk
  per evolution, conditional perks at the stacks you set, with the site's defaults); combined fire modes
- Auto build: the underframe.site optimizer, with blacklists, whitelists and Cost Control
- Auto Forma: the fewest Forma that fit the mods and where they go (moving mods to matching slots first),
  with the extra Forma that free more capacity
- Screenshot import: reads a build from an arsenal screenshot (file, paste, drop or the game window)
  with text recognition on this PC
- Target presets with level scaling and Steel Path
- Seeded multi-run simulation (reproducible results)
- Enemy HP-over-time chart
- Compare tray for side-by-side builds
- Best-mod sweep: tries candidate mods in a slot and ranks them in the gallery
- Automatic updates from GitHub Releases (the installer; the portable app says when one is out)

## Building from source

Requirements:

- Node.js 22+ and npm
- Windows to build the installer (`npm run dist`), Linux to build the AppImage (`npm run dist:linux`)
- Access to the private `core` submodule to run the engine (see below)

### Getting started

```sh
git clone --recurse-submodules https://github.com/NevermindNilas/underframe-desktop.git
cd underframe-desktop
npm install
npm start
```

`core/` is a **private** submodule (Underframe's engine and game data). Without
access, the clone succeeds but `core/` stays empty: you can still read and
modify the UI, main process and shared logic, and `npm test` covers pure logic
that does not need the engine, but the app cannot load data or run simulations.

### Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Build the renderer, then run the app in development |
| `npm run build:renderer` | Build the React renderer with Vite into `build/renderer/` |
| `npm test` | Run the test suite (`node --test`) |
| `npm run dist` | Build the renderer, then an NSIS installer and a portable exe into `dist/` |
| `npm run dist:linux` | Build the renderer, then an AppImage into `dist/` (on Linux) |
| `npm run release:linux` | Build the AppImage and add it to the draft release |
| `npm run release -- <notes.md>` | Build a release and upload it to GitHub as a draft; `--dry-run` only checks and prints the plan. See [docs/releasing.md](docs/releasing.md) |
| `npm run update-core` | Refresh `core/` from underframe.site (maintainers with core access); then commit inside `core/` and bump the submodule pointer here |

## Project structure

```
src/main/      Electron main process, app:// protocol, preload, build storage
src/renderer/  UI: React 19 + Fluent UI React v9 (ui/*.jsx), the app controller and pure
               model modules, the engine Web Worker and its client
src/shared/    Pure logic: damage types, factions, enemy scaling, mods, stats, engine input
build/         Vite output (gitignored); the app serves build/renderer
docs/          UX spec for the Fluent 2 UI, port specs, how to release
scripts/       release.mjs: builds a release and uploads it to GitHub as a draft
test/          node --test suites
core/          Private submodule: Underframe engine (.wasm + loader) and data.json
```

## Architecture

- The UI is React 19 with Fluent UI React v9 (`@fluentui/react-components`,
  Fluent 2), Fluent System Icons and `@fluentui/react-charts`, built with Vite.
  The window uses a Mica backdrop on Windows 11 22H2+ (solid fallback otherwise)
  and a custom title bar over native caption buttons.
- Everything is served from a custom privileged `app://local` protocol that maps
  only the renderer build (`/renderer/` -> `build/renderer`) and the needed
  `core/` files, rejects path traversal and sets a strict CSP per response
  (`script-src 'self'`; inline styles are allowed for Fluent's CSS-in-JS).
- The renderer is sandboxed (`contextIsolation`, `sandbox`, no Node); a small
  preload exposes `window.uf` for app info, saved builds, upstream version
  checks, app updates and allowlisted external links.
- Updates come from GitHub Releases through `electron-updater` (`src/main/updater.js`).
  Only the packaged app checks, never development, smoke or scene runs. Automatic
  checks fail silently; About › Check for updates says what happened.
- The engine runs in a classic Web Worker; only that worker's CSP allows
  `unsafe-eval`/`wasm-unsafe-eval`, which the Emscripten/embind loader needs.
- Game data is sent to the engine once via `cache_app_state`; each simulation
  then passes only the build and target.
- Runs are seeded (`seed_rng`) so multi-run averages are reproducible.
- Weapon stats after mods are computed by our own pipeline in `src/shared/`
  (tested independently); Underframe's engine does the time-based damage
  simulation (crits, procs, armor, shields, overguard).
- Saved builds live in `builds.json` under the Electron user data folder,
  written atomically and validated on read.
- Card images (mods, arcanes, polarities) live only in the private `core/images/`
  and are served at `app://local/core/images/`; without them every card is drawn
  as a text card.
- Screenshot import runs Windows.Media.Ocr through a small PowerShell helper
  (`src/main/ocr/`, unpacked from the asar); nothing is uploaded.
- On Linux the same steps use Tesseract as WebAssembly (`src/main/ocr/tesseract-ocr.js`), with its English data in the
  app. Card frames and art are erased from the image first (`eraseArt`), or Tesseract misses the names beside them.
- Under Wayland an app can't see other windows, but Warframe runs through Proton as an X11 window. The app starts
  itself once more as an X11 client without a window (`src/main/ocr/x11-capture.js`) to capture it. A Warframe that
  runs as a Wayland window (`PROTON_ENABLE_WAYLAND=1`) can't be captured; importing a screenshot still works.
- Known limits: guns only (no melee, companions, archguns or kitguns). The stats match
  underframe.site's engine input for every supported gun (docs/port-weapon-stats.md), Incarnon
  perks included (docs/port-incarnon.md).

## Testing modes

| Environment | Effect |
| --- | --- |
| `UF_SMOKE=1` | Scripted end-to-end run of the real UI; prints `UF_SMOKE_RESULT <json>` and exits 0 or 1. `UF_SMOKE_SCREENSHOT=<file.png>` saves screenshots. |
| `UF_SCENES=<dir>` | Drives the UI through the review scenes, saves a PNG of each into `<dir>` and prints `UF_SCENES_DONE <json list>`. `UF_SCENE_BOOT_ERROR=1` captures the loading and boot-error screens instead. `UF_AXE=<axe.min.js>` also writes an axe-core report per scene. |
| `UF_THEME=light|dark` | Forces the theme (default: follow Windows). |
| `UF_WINDOW_SIZE=WxH` | Initial window size (minimum 1100x700). |
| `UF_NO_MICA=1` | Uses the solid background instead of Mica. |
| `UF_SECOND_MONITOR=1` | Opens the window at x=-3400, y=40. |
| `UF_NO_CARD_IMAGES=1` | Draws every card as a text card, as without `core/images`. |
| `UF_WATCH_IMAGE=<file.png>` | With `UF_SMOKE=1` or `UF_SCENES`: Riven watch reads this image as the game window. Without it, automated runs never find a game window. |
| `UF_MARKET_FIXTURE=<file.json>` | With `UF_SMOKE=1` or `UF_SCENES`: warframe.market answers come from this file (keys are API paths with their query; see `fixtureFetch` in `src/main/market.js`). Without it, automated runs never call warframe.market and prices are offline. |
| `UF_SMOKE_OCR_IMAGE=<file>` | With `UF_SMOKE=1`: also runs real screenshot recognition on a local screenshot. |
| `UF_UPDATE_FEED=http://127.0.0.1:<port>/` | Packaged app only: checks this local update feed (a folder with `latest.yml` and the installer it names) instead of GitHub, and prints each update state as `UF_UPDATE_STATE <json>`. Only `http://127.0.0.1` and `http://localhost` URLs are accepted. |
| `UF_UPDATE_TEST_RESTART=1` | With `UF_UPDATE_FEED`: installs a downloaded update straight away, as **Restart to update** does. |


## Credits

- Damage engine and data: the Underframe developer ([underframe.site](https://www.underframe.site))
- Warframe is a game by Digital Extremes Ltd. This project is not affiliated
  with or endorsed by Digital Extremes.

## License

This repository's code is `AGPL-3.0-only` ([LICENSE](LICENSE)). The `core/`
submodule is proprietary, all rights reserved, and included with permission.
See [NOTICE.md](NOTICE.md) for details.
