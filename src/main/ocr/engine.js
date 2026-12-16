// Which text recognition reads a screenshot: Windows OCR (windows-ocr.ps1) or the bundled Tesseract. Windows has both
// and the player picks; every other system has Tesseract alone. Riven watch and any request that names no engine use
// the picked one. preload.cjs lists the same engines for the page; a test checks both agree.
// No Electron imports, so it can be tested with fakes.

export const WINDOWS = 'windows';
export const TESSERACT = 'tesseract';

/** The engines of a platform, the default first. */
export function enginesFor(platform = process.platform) {
  return platform === 'win32' ? [WINDOWS, TESSERACT] : [TESSERACT];
}

/** `wanted` when the platform has it, else `fallback`, else the platform's default. */
export function resolveEngine(wanted, platform = process.platform, fallback = null) {
  const engines = enginesFor(platform);
  return [wanted, fallback].find(e => engines.includes(e)) ?? engines[0];
}

/**
 * The picked engine: { current(), set(engine) -> the engine now in use, resolve(engine), recognize(file, options),
 * close() }. `create` makes each engine's recogniser ({ recognize(file, { timeoutMs }), close() }), on first use only.
 * recognize() is what Riven watch reads with: it follows set() from the next image on. An engine no longer picked ends
 * by itself once idle.
 */
export function createEngines({ create, platform = process.platform }) {
  let picked = resolveEngine(null, platform);
  const made = new Map();
  return {
    current: () => picked,
    set(engine) {
      picked = resolveEngine(engine, platform, picked);
      return picked;
    },
    resolve: engine => resolveEngine(engine, platform, picked),
    async recognize(file, options = {}) {
      const engine = picked;
      if (!made.has(engine)) made.set(engine, create[engine]());
      return made.get(engine).recognize(file, options);
    },
    close() {
      for (const engine of made.values()) engine.close();
    },
  };
}
