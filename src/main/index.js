// Entry point: the app, or (Linux under Wayland) the small helper that captures the game window through XWayland.
import { CAPTURE_HELPER_ARG } from './ocr/x11-capture.js';

// Awaited at the top level, so the app registers its protocol before Electron is ready.
await import(process.argv.includes(CAPTURE_HELPER_ARG) ? './ocr/x11-capture-helper.js' : './main.js');
