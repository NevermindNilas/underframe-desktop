// Electron main process: app:// protocol, the window (Mica, custom title bar), and the IPC surface behind window.uf.

import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, net, protocol, session, shell, systemPreferences } from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORIGIN, handleAppProtocol, isAppUrl, registerAppScheme } from './protocol.js';
import { createBuildsStore } from './builds-store.js';
import { createBuffPresetsStore } from './buff-presets-store.js';
import { createAutoBuildStore } from './auto-build-store.js';
import { createRivensStore } from './rivens-store.js';
import { createUpdateSettingsStore } from './update-settings-store.js';
import { createUpdater, testFeedUrl, updateMode } from './updater.js';
import { createFiles } from './files.js';
import { checkUpstream, isAllowedExternal } from './external.js';
import { SMOKE_ARG, attachSmoke, isSmoke } from './smoke.js';
import { SCENES_ARG, attachScenes, scenesDir } from './scenes.js';
import { AUTOMATION_SWITCHES, captureVia } from './capture.js';
import { registerOcrIpc } from './ocr/ipc.js';
import { OCR_LANGUAGE, helperScriptPath, powershellPath, tesseractOcr } from './ocr/index.js';
import { TESSERACT, WINDOWS, createEngines } from './ocr/engine.js';
import { createOcrServer } from './ocr/ocr-server.js';
import { captureGameImage, closeGameCapture } from './ocr/capture-game.js';
import { createRivenWatch, createTempImages } from './riven-watch.js';
import { createMarket, fixtureFetch, marketUserAgent, offlineMarket } from './market.js';
import { MIN_SIZE, initialSize, themeSourceFrom, titleBarOverlay, wantsMica, windowBackground, zoomFor } from './window-chrome.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const smoke = isSmoke();
const scenes = scenesDir();
const automated = smoke || Boolean(scenes);
const START_URL = `${ORIGIN}/renderer/index.html`;
/** How long the renderer has to answer a close request before the window closes anyway. */
const CLOSE_ANSWER_TIMEOUT_MS = 5000;

// Must happen before ready.
registerAppScheme(protocol);
// Automated runs keep rendering while covered or in the background (captures and timers never stall).
if (automated) for (const [name, value] of AUTOMATION_SWITCHES) app.commandLine.appendSwitch(name, ...(value ? [value] : []));

// Automated runs keep away from the user's builds and skip the single-instance lock.
if (smoke) app.setPath('userData', path.join(os.tmpdir(), 'underframe-desktop-smoke'));
else if (scenes) app.setPath('userData', mkdtempSync(path.join(os.tmpdir(), 'underframe-desktop-scenes-')));
const primary = automated || app.requestSingleInstanceLock();
if (!primary) app.quit();

let mainWindow = null;
let smokeRun = null;
let scenesRun = null;
let store = null;
let buffPresets = null;
let autoBuild = null;
let rivens = null;
let files = null;
let updates = null;
let ocrEngines = null;
let watchImages = null;
let rivenWatch = null;
let market = null;
let backdrop = 'solid';

const appRoot = () => app.getAppPath();

async function readManifest() {
  return JSON.parse(await readFile(path.join(appRoot(), 'core', 'manifest.json'), 'utf8'));
}

function openExternal(url) {
  if (!isAllowedExternal(url)) return false;
  shell.openExternal(url);
  return true;
}

function highContrastText() {
  try {
    return systemPreferences.getColor('window-text');
  } catch {
    return null;
  }
}

function overlayOptions() {
  return titleBarOverlay({
    dark: nativeTheme.shouldUseDarkColors,
    highContrast: nativeTheme.shouldUseHighContrastColors,
    highContrastText: nativeTheme.shouldUseHighContrastColors ? highContrastText() : null,
  });
}

/** Keep the caption glyphs and the solid fallback colour in step with the system theme, live. */
function syncChrome(win) {
  if (!win || win.isDestroyed()) return;
  try {
    win.setTitleBarOverlay(overlayOptions());
  } catch {
    // not supported on this platform
  }
  if (backdrop === 'solid') win.setBackgroundColor(windowBackground({ backdrop, dark: nativeTheme.shouldUseDarkColors }));
}

function createWindow() {
  const second = process.env.UF_SECOND_MONITOR === '1';
  const size = initialSize(process.env);
  // Automated runs capture the page, which has no Mica behind it: they use the solid backdrop (UF_CAPTURE_SCREEN=1 keeps Mica).
  const pageCapture = automated && captureVia() === 'page';
  backdrop = wantsMica({
    platform: process.platform, release: os.release(), env: pageCapture ? { ...process.env, UF_NO_MICA: '1' } : process.env,
    highContrast: nativeTheme.shouldUseHighContrastColors,
  }) ? 'mica' : 'solid';
  const options = {
    ...size,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    ...(second ? { x: -3400, y: 40 } : {}),
    show: false,
    backgroundColor: windowBackground({ backdrop, dark: nativeTheme.shouldUseDarkColors }),
    title: 'Underframe Desktop',
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayOptions(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
      spellcheck: false,
      additionalArguments: [
        `--uf-backdrop=${backdrop}`,
        ...(smoke ? [SMOKE_ARG] : []),
        ...(scenes ? [SCENES_ARG] : []),
        // Scene mode only: fail the boot on purpose to capture the loading and boot error screens.
        ...(scenes && process.env.UF_SCENE_BOOT_ERROR === '1' ? ['--uf-scene-boot-error'] : []),
        // Testing: draw every card as a text card, as when core/images is not installed.
        ...(process.env.UF_NO_CARD_IMAGES === '1' ? ['--uf-no-card-images'] : []),
      ],
    },
  };
  let win;
  try {
    win = new BrowserWindow(backdrop === 'mica' ? { ...options, backgroundMaterial: 'mica' } : options);
  } catch {
    // Mica refused: fall back to the solid window.
    backdrop = 'solid';
    win = new BrowserWindow({ ...options, backgroundColor: windowBackground({ backdrop, dark: nativeTheme.shouldUseDarkColors }) });
  }
  win.once('ready-to-show', () => win.show());
  // Zoom keys work in every build (the packaged app has no menu to carry them): WCAG 1.4.4.
  win.webContents.on('before-input-event', (event, input) => {
    const level = zoomFor(input, win.webContents.getZoomLevel());
    if (level == null) return;
    event.preventDefault();
    win.webContents.setZoomLevel(level);
  });
  if (smoke) smokeRun = attachSmoke(win, { exit: code => app.exit(code) });
  if (scenes) scenesRun = attachScenes(win, { exit: code => app.exit(code), dir: scenes });
  installCloseGuard(win);
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.loadURL(START_URL);
  return win;
}

/**
 * Closing with unsaved changes: main asks the renderer, which answers 'close' (nothing to save) or 'wait'
 * (it shows Save / Don't save / Cancel and calls uf.closeWindow() when the user decides). No answer within
 * 5 s closes the window anyway, so a hung renderer can never keep it open.
 */
function installCloseGuard(win) {
  // Smoke runs end with app.exit; scene runs keep the guard so the "Save changes?" path is captured too.
  let allowClose = smoke;
  let waiting = null;
  win.on('close', event => {
    if (allowClose || win.webContents.isCrashed()) return;
    event.preventDefault();
    if (waiting) return;
    waiting = setTimeout(() => {
      allowClose = true;
      if (!win.isDestroyed()) win.close();
    }, CLOSE_ANSWER_TIMEOUT_MS);
    win.webContents.send('uf:close-request');
  });
  win.closeGuard = {
    /** Restart to update: the renderer has already asked about unsaved changes, so the next close goes through. */
    allow() {
      allowClose = true;
    },
    /** The update installer couldn't start after all: closing asks about unsaved changes again. */
    restore() {
      allowClose = smoke;
    },
    answer(kind) {
      clearTimeout(waiting);
      waiting = null;
      if (kind === 'close') {
        allowClose = true;
        if (!win.isDestroyed()) win.close();
      }
    },
  };
}

function buildMenu() {
  if (app.isPackaged) return null;
  return Menu.buildFromTemplate([
    {
      label: 'View',
      // Zoom keys are handled in before-input-event for every build, so they aren't repeated here.
      submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }],
    },
  ]);
}

/**
 * Riven watch's game capture (docs/riven-watch-spec.md 2.2). Automated runs never look at a real game window:
 * UF_WATCH_IMAGE=<png> stands in for it (scaled down for the thumbnails), else no game is found.
 */
function watchCapture() {
  if (!automated) return captureGameImage;
  const file = process.env.UF_WATCH_IMAGE;
  if (!file) return async () => ({ status: 'no-game' });
  return async width => {
    const image = nativeImage.createFromPath(path.resolve(file));
    if (image.isEmpty()) return { status: 'no-game' };
    return { status: 'ok', image: width && image.getSize().width > width ? image.resize({ width, quality: 'good' }) : image };
  };
}

/**
 * Riven watch diagnostics: with UF_WATCH_RECORD=<folder>, each read's image and its OCR are saved there as
 * <seq>.png and <seq>.json, to tune the reading on real game screens. Off by default; never in automated runs.
 */
function watchRecorder() {
  const dir = automated ? '' : process.env.UF_WATCH_RECORD;
  if (!dir) return null;
  return async ({ png, result, frame }) => {
    await mkdir(dir, { recursive: true });
    const name = path.join(path.resolve(dir), `${Date.now()}-${frame.seq}`);
    await writeFile(`${name}.png`, png);
    await writeFile(`${name}.json`, JSON.stringify({ ...result, frame: { ...frame, lines: undefined } }, null, 1));
  };
}

/**
 * warframe.market (market.js). Automated runs never call it: every lookup is 'offline', unless
 * UF_MARKET_FIXTURE=<json> gives canned answers (see fixtureFetch), served without spacing or a cache file.
 */
function createAppMarket() {
  const userAgent = marketUserAgent(app.getVersion());
  const log = line => console.warn(line);
  if (automated) {
    const fixture = process.env.UF_MARKET_FIXTURE;
    if (!fixture) return offlineMarket();
    try {
      const table = JSON.parse(readFileSync(path.resolve(fixture), 'utf8'));
      return createMarket({ fetch: fixtureFetch(table), userAgent, dir: null, minGapMs: 0, auctionGapMs: 0, sleep: async () => {}, log });
    } catch (e) {
      log(`UF_MARKET_FIXTURE could not be read: ${e?.message ?? e}`);
      return offlineMarket('UF_MARKET_FIXTURE could not be read.');
    }
  }
  return createMarket({ fetch: (url, opts) => net.fetch(url, opts), userAgent, dir: app.getPath('userData'), log });
}

/** An IPC result that never rejects: failures resolve to { error: { code, message } }. */
const settled = (fn, code) => async (...args) => {
  try {
    return await fn(...args);
  } catch (e) {
    return { error: { code, message: String(e?.message ?? e) } };
  }
};

/** Every IPC call must come from our own page. */
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    const url = event.senderFrame?.url ?? '';
    if (!isAppUrl(url)) throw new Error(`refused IPC ${channel} from ${url || 'unknown frame'}`);
    return fn(...args);
  });
}

function registerIpc() {
  handle('uf:appInfo', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
    backdrop,
  }));
  handle('uf:checkUpstream', async () => {
    let local = null;
    try {
      local = (await readManifest()).dataVersion ?? null;
    } catch {}
    return checkUpstream(local, { fetch: (url, opts) => net.fetch(url, opts) });
  });
  handle('uf:builds:list', () => store.list());
  handle('uf:builds:save', build => store.save(build));
  handle('uf:builds:remove', async id => {
    await store.remove(String(id));
  });
  // The external-buff preset library (one per user): get() and set(library), both resolve to the stored library.
  handle('uf:buffPresets:get', () => buffPresets.get());
  handle('uf:buffPresets:set', library => buffPresets.set(library));
  // Auto Build's configs and settings (one document per user): get() resolves to it or null, set(doc) to what was stored.
  handle('uf:autoBuild:get', () => autoBuild.get());
  handle('uf:autoBuild:set', doc => autoBuild.set(doc));
  // The riven library (one per user): get() and set(library), both resolve to the stored { version, rivens }.
  handle('uf:rivens:get', () => rivens.get());
  handle('uf:rivens:set', library => rivens.set(library));
  // Text files through the system dialogs: the rolls data CSV, the riven library's JSON.
  handle('uf:files:saveText', req => files.saveText(req));
  handle('uf:files:openText', req => files.openText(req));
  handle('uf:openExternal', url => openExternal(url));
  // App updates (updater.js): the state, a check the user asked for, Restart to update and the automatic-checks setting.
  handle('uf:updates:state', () => updates.state());
  handle('uf:updates:check', () => updates.check({ manual: true }));
  handle('uf:updates:restart', () => updates.restart());
  handle('uf:updates:setAuto', on => updates.setAuto(on === true));
  // Screenshot recognition: 'uf:ocr:recognize' and 'uf:ocr:captureGame'.
  registerOcrIpc(handle, ocrEngines);
  // Riven watch (docs/riven-watch-spec.md 2.2): start, stop and state resolve to { on, status, error, lastReadAt },
  // readNow to { frame } or { error }; events arrive on 'uf:rivenWatch:event'.
  handle('uf:rivenWatch:start', settled(() => rivenWatch.start(), 'watch-failed'));
  handle('uf:rivenWatch:stop', settled(() => rivenWatch.stop(), 'watch-failed'));
  handle('uf:rivenWatch:readNow', settled(() => rivenWatch.readNow(), 'ocr-failed'));
  handle('uf:rivenWatch:state', settled(() => rivenWatch.state(), 'watch-failed'));
  // warframe.market: the riven catalogue, asking prices for one stat set, dropping queued searches no longer wanted,
  // and the back-off state.
  handle('uf:market:catalog', settled(() => market.catalog(), 'failed'));
  handle('uf:market:rivenAuctions', settled(query => market.rivenAuctions(query), 'failed'));
  handle('uf:market:cancel', settled(options => market.cancel(options ?? {}), 'failed'));
  handle('uf:market:status', settled(() => market.status(), 'failed'));
  handle('uf:closeAnswer', kind => {
    mainWindow?.closeGuard?.answer(kind === 'close' ? 'close' : 'wait');
  });
  handle('uf:smokeResult', result => {
    if (smokeRun) smokeRun.report(result);
  });
  handle('uf:smokeCapture', tag => (smokeRun ? smokeRun.capture(tag) : null));
  handle('uf:smokeClick', (x, y) => (smokeRun ? smokeRun.click(x, y) : false));
  handle('uf:smokePress', (key, modifiers) => (smokeRun ? smokeRun.press(String(key), modifiers) : false));
  handle('uf:smokeOcrImage', kind => (smokeRun ? smokeRun.ocrImage(kind === 'riven' ? 'riven' : 'build') : null));

  handle('uf:sceneCapture', name => (scenesRun ? scenesRun.capture(String(name)) : null));
  handle('uf:scenesDone', () => scenesRun?.done());
  handle('uf:sceneZoom', factor => (scenesRun ? scenesRun.zoom(factor) : false));
  handle('uf:sceneEmulate', features => (scenesRun ? scenesRun.emulate(features) : false));

  handle('uf:scenesFailed', error => scenesRun?.fail(String(error)));
  // Scene mode only: close the window the way the caption button does, to capture the close guard.
  handle('uf:sceneRequestClose', () => {
    if (scenesRun && mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });
}

/** Lock down every web contents: no navigation off app://local, no new windows, no webviews, no permissions. */
function hardenContents() {
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isAppUrl(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isAppUrl(url)) event.preventDefault();
    });
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      openExternal(url);
      return { action: 'deny' };
    });
  });
}

/** Permissions the page may use; everything else is denied. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on('window-all-closed', () => app.quit());

// Riven watch's OCR helper and temp folder go with the app (the folder synchronously, after the helper is closed).
app.on('will-quit', () => {
  rivenWatch?.stop();
  ocrEngines?.close();
  closeGameCapture();
  watchImages?.close();
});

if (primary) {
  hardenContents();
  app.whenReady().then(start);
}

/**
 * Updates from GitHub Releases, in the packaged app only. Testing: UF_UPDATE_FEED=http://127.0.0.1:<port>/ checks a
 * local feed instead and prints each state as `UF_UPDATE_STATE <json>`; with UF_UPDATE_TEST_RESTART=1 a downloaded
 * update is installed straight away, as if Restart to update had been clicked.
 */
function createAppUpdater() {
  const feedUrl = testFeedUrl();
  return createUpdater({
    mode: updateMode({ packaged: app.isPackaged, automated }),
    version: app.getVersion(),
    settings: createUpdateSettingsStore(app.getPath('userData')),
    // Loaded on the first check only (electron-updater is CommonJS).
    loadUpdater: async () => (await import('electron-updater')).default.autoUpdater,
    feedUrl,
    restartWhenReady: Boolean(feedUrl) && process.env.UF_UPDATE_TEST_RESTART === '1',
    beforeRestart: () => mainWindow?.closeGuard?.allow(),
    restartFailed: () => mainWindow?.closeGuard?.restore(),
    onState: state => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('uf:updates:state', state);
      if (feedUrl) process.stdout.write(`UF_UPDATE_STATE ${JSON.stringify(state)}\n`);
    },
    log: line => console.warn(line),
  });
}

function start() {
  nativeTheme.themeSource = themeSourceFrom(process.env);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  handleAppProtocol(protocol, appRoot());
  store = createBuildsStore(app.getPath('userData'));
  buffPresets = createBuffPresetsStore(app.getPath('userData'));
  autoBuild = createAutoBuildStore(app.getPath('userData'));
  rivens = createRivensStore(app.getPath('userData'));
  files = createFiles({ window: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null), automated });
  updates = createAppUpdater();
  ocrEngines = createEngines({
    create: {
      [WINDOWS]: () => createOcrServer({ spawn, scriptPath: helperScriptPath(), powershell: powershellPath(), language: OCR_LANGUAGE, log: line => console.warn(line) }),
      [TESSERACT]: tesseractOcr,
    },
  });
  watchImages = createTempImages(app.getPath('temp'));
  rivenWatch = createRivenWatch({
    capture: watchCapture(),
    ocr: ocrEngines,
    images: watchImages,
    record: watchRecorder(),
    send: (channel, event) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, event);
    },
    log: line => console.warn(line),
  });
  market = createAppMarket();
  registerIpc();
  Menu.setApplicationMenu(buildMenu());
  mainWindow = createWindow();
  updates.start();
  nativeTheme.on('updated', () => syncChrome(mainWindow));
}
