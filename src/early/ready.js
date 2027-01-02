// Saved settings only arrive after a page that loads at once was laid out. The
// background script registers this file while the extension is on, so that the
// page is converted before that. content.js may run before or after it.
globalThis.LexendEarly = Object.freeze({
  scope: globalThis.LexendEarlyScope ?? "body",
  layoutRepair: globalThis.LexendEarlyRepair === true
});
globalThis.LexendStartEarly?.(globalThis.LexendEarly);
