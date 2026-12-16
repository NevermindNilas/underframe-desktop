// The error type of screenshot recognition, in its own module (no Electron imports) so the OCR server
// (docs/riven-watch-spec.md 2.2) and its tests can use it. index.js re-exports it.

/** An OCR failure with a `code` the UI maps to a message (see recognizeScreenshot in ./index.js for the codes). */
export class OcrError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
