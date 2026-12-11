import 'fake-indexeddb/auto'
import { JSDOM } from 'jsdom'
// Vitest already creates an isolated jsdom window for each test file. Reuse it
// instead of constructing a second JSDOM instance in every setup run. Some
// suites explicitly select the Node environment, so those get one fallback.
const testWindow = globalThis.window?.document
  ? globalThis.window
  : new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost' }).window
if (globalThis.indexedDB) {
  testWindow.indexedDB = globalThis.indexedDB
  testWindow.IDBKeyRange = globalThis.IDBKeyRange
}
global.window = testWindow;
globalThis.window = testWindow;
testWindow.confirm = () => true;
testWindow.alert = () => {};
testWindow.prompt = () => '';
global.confirm = () => true;
globalThis.confirm = () => true;
global.alert = () => {};
globalThis.alert = () => {};
global.prompt = () => '';
globalThis.prompt = () => '';
global.document = testWindow.document;
globalThis.document = testWindow.document;
global.DOMParser = testWindow.DOMParser;
globalThis.DOMParser = testWindow.DOMParser;
global.Element = testWindow.Element;
globalThis.Element = testWindow.Element;
global.Node = testWindow.Node;
globalThis.Node = testWindow.Node;
global.HTMLElement = testWindow.HTMLElement;
globalThis.HTMLElement = testWindow.HTMLElement;
global.HTMLAnchorElement = testWindow.HTMLAnchorElement;
globalThis.HTMLAnchorElement = testWindow.HTMLAnchorElement;

// Expose location for isLocalhost checks in llm.js
global.location = testWindow.location;
globalThis.location = testWindow.location;

// jsdom implements neither of these; both are called on mount.
if (typeof Element !== 'undefined') {
  Element.prototype.scrollIntoView ??= function () {}
  Element.prototype.scrollTo ??= function () {}
}
if (typeof globalThis.matchMedia === 'undefined') {
  globalThis.matchMedia = q => ({
    matches: false, media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    dispatchEvent: () => false,
  })
}

// URL.createObjectURL is used by media/document preview flows
if (typeof URL === 'undefined' || !URL.createObjectURL) {
  globalThis.URL = globalThis.URL || { createObjectURL: () => '', revokeObjectURL: () => {} }
  globalThis.URL.createObjectURL ??= () => ''
  globalThis.URL.revokeObjectURL ??= () => {}
}

// HTMLAnchorElement.prototype.click is used by export/download flows
if (typeof HTMLAnchorElement !== 'undefined' && !HTMLAnchorElement.prototype.click) {
  HTMLAnchorElement.prototype.click = function () {}
}

// navigator.userAgent for provider detection
if (typeof navigator === 'undefined') {
  globalThis.navigator = { userAgent: 'test', language: 'en', onLine: true }
}

// AbortSignal.any polyfill for older Node versions
if (typeof AbortSignal !== 'undefined' && !AbortSignal.any) {
  AbortSignal.any = (signals) => {
    return new Promise((resolve, reject) => {
      let settled = false
      const onAbort = () => { if (!settled) { settled = true; reject(new DOMException('Aborted', 'AbortError')) } }
      signals.forEach(s => { if (s.aborted) { onAbort() } else { s.addEventListener('abort', onAbort, { once: true }) } })
    })
  }
}
