// Grab the Warframe game window as a PNG, for screenshot recognition without saving a screenshot first.

import { app, desktopCapturer, nativeImage, screen } from 'electron';
import { spawn } from 'node:child_process';
import { OcrError } from './index.js';
import { pickGameSource } from './game-window.js';
import { readCaptureSize } from '../riven-watch-frame.js';
import { CAPTURE_HELPER_ARG, createX11Capture, needsX11Helper } from './x11-capture.js';

export { isGameWindowTitle } from './game-window.js';

/** Under Wayland: the helper that sees X11 windows (x11-capture.js), made on first use. */
let x11 = null;

function x11Helper() {
  x11 ??= createX11Capture({
    spawn, command: process.execPath,
    args: [
      ...(app.isPackaged ? [] : [app.getAppPath()]), CAPTURE_HELPER_ARG, '--ozone-platform=x11',
      ...(app.commandLine.hasSwitch('no-sandbox') ? ['--no-sandbox'] : []),
    ],
  });
  return x11;
}

/** End the helper (app quit). */
export const closeGameCapture = () => x11?.close();

/** The game window at most `thumbnailSize` big: { name, thumbnail } or null; 0x0 only looks whether it is open. */
async function gameSource(thumbnailSize) {
  if (needsX11Helper({ ozone: app.commandLine.getSwitchValue('ozone-platform') })) {
    const shot = await x11Helper().capture(thumbnailSize);
    if (!shot.found) return null;
    return { name: shot.name, thumbnail: shot.pixels ? nativeImage.createFromBitmap(shot.pixels, { width: shot.width, height: shot.height }) : nativeImage.createEmpty() };
  }
  return pickGameSource(await desktopCapturer.getSources({ types: ['window'], thumbnailSize, fetchWindowIcons: false }));
}

/**
 * The Warframe window's contents as { png, width, height, title }. The thumbnail is requested at the size of the
 * largest display so the capture keeps the game's resolution. Rejects with OcrError 'game-not-found' when no
 * Warframe window is open, or 'game-minimized' when it is minimised (Windows gives an empty image then).
 */
export async function captureGameWindow() {
  const game = await gameSource(largestDisplay());
  if (!game) throw new OcrError('game-not-found', 'No Warframe window is open. Start the game, open the weapon\'s upgrade screen and try again.');
  const size = game.thumbnail.getSize();
  if (game.thumbnail.isEmpty() || size.width < 64 || size.height < 64) {
    throw new OcrError('game-minimized', 'The Warframe window is minimised. Bring it back on screen and try again.');
  }
  return { png: game.thumbnail.toPNG(), width: size.width, height: size.height, title: game.name };
}

/** The largest display's size in physical pixels (a full-size capture's thumbnail size). */
function largestDisplay() {
  return screen.getAllDisplays().reduce((best, d) => {
    const w = Math.round(d.size.width * (d.scaleFactor || 1));
    const h = Math.round(d.size.height * (d.scaleFactor || 1));
    return w * h > best.width * best.height ? { width: w, height: h } : best;
  }, { width: 1920, height: 1080 });
}

// Whether the last watch capture found the game window: until it does, each poll first lists the windows without
// thumbnails (a 0x0 size skips capturing them), so a watch left on with no game captures no window's pixels.
let gameSeen = false;

/**
 * Riven watch's capture (docs/riven-watch-spec.md 2.2): the Warframe window as a nativeImage, at most `width` px
 * wide (a small thumbnail for change detection), or for a read (`width` null) at the size readCaptureSize gives for
 * the game's `aspect` and `maxUiHeight`. desktopCapturer captures every window at the size asked, so it is kept
 * small. Resolves to { status: 'ok', image }, { status: 'no-game' } or { status: 'minimised' }; no PNG is encoded here.
 */
export async function captureGameImage(width = null, { aspect = null, maxUiHeight = null } = {}) {
  if (!gameSeen && !await gameSource({ width: 0, height: 0 })) return { status: 'no-game' };
  const thumbnailSize = width ? { width, height: width } : readCaptureSize(largestDisplay(), aspect, maxUiHeight);
  const game = await gameSource(thumbnailSize);
  gameSeen = Boolean(game);
  if (!game) return { status: 'no-game' };
  const size = game.thumbnail.getSize();
  if (game.thumbnail.isEmpty() || size.width < 64 || size.height < 64) return { status: 'minimised' };
  return { status: 'ok', image: game.thumbnail };
}
