import type * as PdfRenderer from './preview-image-pdf';

/**
 * The PDF renderer, loaded on demand (v1.49.0): a dynamic import, so the renderer and pdf.js
 * stay out of the dashboard's start-up code (`scripts/check-dashboard-gzip.mjs`)
 * and are fetched only when the maker processes a PDF. Kept apart from the
 * maker so tests can watch the import boundary itself.
 */
export function loadPdfRenderer(): Promise<typeof PdfRenderer> {
  return import('./preview-image-pdf');
}

/**
 * The gating set: built-ins newer than the dashboard's own build target
 * that pdf.js 6's modern build calls, on the page or in its worker, without a
 * guard. Derived by searching `build/pdf.mjs` and `build/pdf.worker.mjs`
 * (6.5.438) for each method its legacy build polyfills, plus
 * `ArrayBuffer.prototype.transferToFixedLength`, which the worker calls and
 * the legacy build does not polyfill. It is not a proof that nothing else
 * newer is used, and this repository has no browser suite that runs the
 * real renderer. The browsers that have the whole set: Chrome or Edge 147,
 * Firefox 144 and Safari 26.2 or later. Re-derive it when pdfjs-dist is
 * upgraded.
 *
 * The modern build itself patches one page global when it is missing
 * (`Iterator.prototype.join`); it needs `Iterator`, which this set checks.
 * Its legacy build was not chosen: it installs many core-js polyfills on
 * the page's globals (JSON among them) and still needs
 * `Promise.withResolvers`, so it does not reach Firefox 114 either.
 */
export const PDF_RENDERER_BUILT_INS: readonly (readonly string[])[] = [
  ['Promise', 'withResolvers'],
  ['Promise', 'try'],
  ['Map', 'prototype', 'getOrInsertComputed'],
  ['Map', 'prototype', 'getOrInsert'],
  ['WeakMap', 'prototype', 'getOrInsertComputed'],
  ['Math', 'sumPrecise'],
  ['Uint8Array', 'fromBase64'],
  ['Uint8Array', 'prototype', 'toBase64'],
  ['Uint8Array', 'prototype', 'toHex'],
  ['URL', 'parse'],
  ['Set', 'prototype', 'intersection'],
  ['Iterator', 'prototype', 'toArray'],
  ['Iterator', 'prototype', 'filter'],
  ['ArrayBuffer', 'prototype', 'transferToFixedLength'],
];

/**
 * Whether this browser has every built-in the renderer needs. Checked
 * before the renderer is loaded, so a browser without them gets a fixed
 * message instead of a failure deep inside pdf.js.
 */
export function pdfRendererSupported(scope: object = globalThis): boolean {
  return PDF_RENDERER_BUILT_INS.every(path => {
    let value: unknown = scope;
    for (const name of path) {
      if (value === null || value === undefined) return false;
      value = (value as Record<string, unknown>)[name];
    }
    return typeof value === 'function';
  });
}
