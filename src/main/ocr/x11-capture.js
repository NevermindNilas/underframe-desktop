// The game window under Wayland. A Wayland app can't see other windows, and the desktop's screen sharing asks the user
// every time, but Warframe runs through Proton as an X11 window, which any X11 app can capture. So the app starts its
// own program once more, as an X11 client without a window (x11-capture-helper.js), and asks it for the picture. It
// runs only while something is being captured. No Electron imports: `spawn` is injected, so tests drive a fake.

export const CAPTURE_HELPER_ARG = '--uf-capture-helper';
/** The helper (about 150 MB) is closed after this long without a request. */
export const HELPER_IDLE_MS = 20_000;
export const HELPER_TIMEOUT_MS = 15_000;
const KILL_AFTER_MS = 3_000;
/** The helper answers on this file descriptor: Chromium writes its own messages to stdout and stderr. */
export const REPLY_FD = 3;

/** Whether windows are captured through the helper: in a Wayland session where the app is a Wayland client. */
export function needsX11Helper({ platform = process.platform, env = process.env, ozone = '' } = {}) {
  return platform === 'linux' && Boolean(env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland') && ozone !== 'x11';
}

/** The helper's environment: without the Wayland session in it, which Chromium's capturer prefers over X11. */
export function helperEnv(env = process.env) {
  const { WAYLAND_DISPLAY, WAYLAND_SOCKET, ...rest } = env;
  return { ...rest, XDG_SESSION_TYPE: 'x11' };
}

/** One reply: a 4-byte length, that much JSON ({ found, name, width, height, bytes }), then `bytes` of BGRA pixels. */
export function encodeReply(head, pixels = null) {
  const json = Buffer.from(JSON.stringify({ ...head, bytes: pixels?.length ?? 0 }), 'utf8');
  const size = Buffer.alloc(4);
  size.writeUInt32LE(json.length);
  return Buffer.concat(pixels ? [size, json, pixels] : [size, json]);
}

/** Collects reply bytes; push(chunk) returns the replies completed by it as [{ head, pixels }]. */
export function createReplyReader() {
  let chunks = [];
  let have = 0;
  let need = 4;
  let head = null;
  let jsonSize = null;
  const take = n => {
    const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    chunks = all.length > n ? [all.subarray(n)] : [];
    have -= n;
    return all.subarray(0, n);
  };
  return {
    push(chunk) {
      const out = [];
      chunks.push(chunk);
      have += chunk.length;
      while (have >= need) {
        if (jsonSize == null) {
          jsonSize = take(4).readUInt32LE();
          need = jsonSize;
        } else if (!head) {
          head = JSON.parse(take(jsonSize).toString('utf8'));
          need = head.bytes;
        } else {
          out.push({ head, pixels: head.bytes ? take(head.bytes) : null });
          head = jsonSize = null;
          need = 4;
        }
      }
      return out;
    },
  };
}

/**
 * The helper's client: { capture({ width, height }) -> Promise<{ found, name, width, height, pixels }>, close() }.
 * A size of 0x0 only says whether the game is open. `command` and `args` start the helper. capture() rejects when the
 * helper can't start, crashes or doesn't answer in time; the next call starts a new one.
 */
export function createX11Capture({
  spawn, command, args = [], idleMs = HELPER_IDLE_MS, timeoutMs = HELPER_TIMEOUT_MS,
  setTimeout: setTimer = globalThis.setTimeout, clearTimeout: clearTimer = globalThis.clearTimeout,
}) {
  let helper = null;
  let idle = null;
  let queue = Promise.resolve();

  function end(h, error) {
    if (h.dead) return;
    h.dead = true;
    if (helper === h) helper = null;
    h.waiting?.reject(error);
    h.waiting = null;
    // It quits by itself when its stdin closes (and removes its profile); killed only if it hangs.
    try {
      h.proc.stdin.end();
    } catch {}
    if (h.exited) return;
    const kill = setTimer(() => h.exited || h.proc.kill(), KILL_AFTER_MS);
    kill?.unref?.();
  }

  function start() {
    const proc = spawn(command, args, { env: helperEnv(), stdio: ['pipe', 'ignore', 'ignore', 'pipe'] });
    const h = { proc, waiting: null, dead: false, exited: false };
    const reader = createReplyReader();
    proc.stdio[REPLY_FD].on('data', chunk => {
      try {
        for (const r of reader.push(chunk)) {
          const w = h.waiting;
          h.waiting = null;
          w?.resolve({ ...r.head, pixels: r.pixels });
        }
      } catch {
        end(h, new Error('The capture helper sent something unreadable.'));
      }
    });
    proc.stdin.on('error', () => {});
    proc.on('error', e => end(h, e));
    proc.on('exit', () => {
      h.exited = true;
      end(h, new Error('The capture helper stopped.'));
    });
    return h;
  }

  async function captureNow(size) {
    clearTimer(idle);
    helper ??= start();
    const h = helper;
    let timer = null;
    try {
      const reply = await new Promise((resolve, reject) => {
        h.waiting = { resolve, reject };
        timer = setTimer(() => end(h, new Error('The capture helper did not answer.')), timeoutMs);
        h.proc.stdin.write(`${JSON.stringify(size)}\n`);
      });
      if (reply.error) throw new Error(reply.error);
      return reply;
    } finally {
      clearTimer(timer);
      idle = setTimer(() => helper && end(helper, new Error('closed')), idleMs);
      idle?.unref?.();
    }
  }

  return {
    capture({ width, height }) {
      const run = queue.then(() => captureNow({ width, height }));
      queue = run.catch(() => {});
      return run;
    },
    close() {
      clearTimer(idle);
      if (helper) end(helper, new Error('The capture helper was closed.'));
    },
  };
}
