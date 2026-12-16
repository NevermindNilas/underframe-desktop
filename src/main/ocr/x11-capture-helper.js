// The capture helper process (see x11-capture.js): an Electron app without a window, run as an X11 client. Each line on
// stdin ({ width, height }) is answered with the Warframe window at most that big, or with whether it is open at all
// (0x0, which captures no window's pixels). Only a window titled exactly "Warframe" is ever returned.

import { app, desktopCapturer } from 'electron';
import { mkdtempSync, rmSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pickGameSource } from './game-window.js';
import { REPLY_FD, encodeReply } from './x11-capture.js';

// Its own throwaway profile: the app's is in use.
const profile = mkdtempSync(path.join(os.tmpdir(), 'underframe-capture-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(profile, { recursive: true, force: true }));

function reply(head, pixels) {
  const bytes = encodeReply(head, pixels);
  for (let at = 0; at < bytes.length;) {
    try {
      at += writeSync(REPLY_FD, bytes, at);
    } catch (e) {
      if (e.code !== 'EAGAIN') throw e;
    }
  }
}

async function answer(line) {
  try {
    const { width, height } = JSON.parse(line);
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width, height }, fetchWindowIcons: false });
    const game = pickGameSource(sources);
    if (!game || !width || game.thumbnail.isEmpty()) return reply({ found: Boolean(game), name: game?.name ?? null, width: 0, height: 0 });
    const size = game.thumbnail.getSize();
    reply({ found: true, name: game.name, width: size.width, height: size.height }, game.thumbnail.toBitmap());
  } catch (e) {
    reply({ error: String(e?.message ?? e) });
  }
}

app.whenReady().then(() => {
  let queue = Promise.resolve();
  const lines = createInterface({ input: process.stdin });
  lines.on('line', line => { queue = queue.then(() => answer(line)); });
  // The app is gone, or done with it.
  lines.on('close', () => app.quit());
});
