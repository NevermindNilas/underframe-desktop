// The text recognition that reads screenshots and the game window: Windows OCR or the bundled Tesseract. Windows has
// both (`uf.ocr.engines`, the default first) and shows the choice; elsewhere there is one and nothing to pick.
import { uf } from './platform.js';

export const ENGINE_NAMES = { windows: 'Windows OCR', tesseract: 'Tesseract' };

export const ocrEngines = () => uf.ocr?.engines ?? [];
export const canPickEngine = () => ocrEngines().length > 1;

/** A stored choice as an engine this system has, else the default (null outside the desktop app). */
export function normalizeEngine(engine) {
  const engines = ocrEngines();
  return engines.includes(engine) ? engine : engines[0] ?? null;
}

/** The engine to offer next to `engine`, or null when there is no other. */
export const otherEngine = engine => ocrEngines().find(e => e !== engine) ?? null;
