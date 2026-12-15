/**
 * The first page of a PDF drawn onto the link-preview canvas (v1.49.0).
 *
 * This module and pdf.js are loaded only when a PDF is actually processed:
 * the maker reaches it through a dynamic `import()`, so neither is part of
 * the dashboard's start-up code. pdf.js parses the file in a module worker
 * this run creates itself from a same-origin file the build emits (never a
 * CDN or a `blob:` address) and hands to pdf.js as its `port`. The
 * dashboard's policy (`admin/nginx.conf.template`) already covers it:
 * `worker-src 'self'`, and the worker's own answer carries the same policy,
 * whose `script-src 'self'` and `connect-src 'self'` cover the decoders and
 * character maps it loads. Owning the worker matters twice: pdf.js's own
 * `PDFWorker` would fall back to parsing on the page's thread when a worker
 * cannot start (and remember that for later previews), and it holds the
 * worker out of reach until the worker's handshake ends, so a stalled start
 * could not be terminated. On the `port` path pdf.js has no such fallback,
 * and the run terminates the worker on every exit. WebAssembly is never
 * attempted (`useWasm: false`): the policy has no `'wasm-unsafe-eval'`, so a
 * compile would be refused and reported. JPEG 2000, JBIG2 and CCITT images
 * use pdf.js's JavaScript decoders instead, and ICC colour profiles fall back
 * to the profile's alternate colour space. pdf.js 6 evaluates no strings as
 * code.
 *
 * The worker script is served from the pdf.js data directory as
 * `pdf.worker.min.js` (`admin/vite.config.ts`, `pdfjsStaticData`), not as a
 * Vite `?url` asset, which keeps pdfjs-dist's `.mjs` name: nginx's stock MIME
 * table has no `mjs`, so an `.mjs` file is served as
 * `application/octet-stream`, which a browser refuses to run as a module
 * worker. The directory is named for the pdf.js version and a hash of its
 * files, so the year-long cache of `/assets/` never serves an old file.
 *
 * No font files are shipped: a PDF that names a standard font without
 * carrying it is drawn with the viewer's own system fonts
 * (`useSystemFonts: true`, `local(...)` sources only, no
 * `standardFontDataUrl`). pdf.js's packed character maps are shipped and
 * fetched by the worker only when a PDF's text needs one (CJK encodings).
 *
 * Every failure becomes one of the fixed messages in `PREVIEW_MAKER_TEXT`;
 * no text from the library is shown or logged.
 */

import { getDocument, type PDFDocumentLoadingTask, PDFWorker, VerbosityLevel } from 'pdfjs-dist';
import {
  fitContain,
  PREVIEW_MAKER_TEXT,
  PREVIEW_MAX_SOURCE_PIXELS,
  PreviewMakerError,
  type PreviewMakerText,
} from './preview-image';
import { paintPreviewCanvas } from './preview-image-canvas';

// The maker's support check, exported here too so a browser probe can run
// the very same code from the built chunk (this repository has none yet)
export { PDF_RENDERER_BUILT_INS, pdfRendererSupported } from './preview-image-pdf-loader';

/** How long opening the file and drawing its first page may take. */
export const PDF_RENDER_TIMEOUT_MS = 30_000;

/**
 * How long the end of a run waits for pdf.js to close the document cleanly
 * before the worker is terminated anyway: a worker busy in a long
 * synchronous parse never answers the close.
 */
export const PDF_DESTROY_WAIT_MS = 1_000;

/** Images inside the PDF above this many pixels are skipped, not decoded (the raster cap too). */
export const PDF_MAX_IMAGE_PIXELS = PREVIEW_MAX_SOURCE_PIXELS;

/**
 * Where the build puts pdf.js's static data and its worker
 * (`admin/vite.config.ts`, `pdfjsStaticData`, which defines
 * `BIFROST_PDFJS_DATA_PATH`): `/assets/pdfjs-<version>-<hash>/`, named for the
 * pdf.js version and a hash of the files in it, because
 * nginx marks everything under `/assets/` immutable for a year and these
 * files keep fixed names: a changed file at the same version is a new
 * address, never a stale cached one.
 */
export function pdfjsDataPath(): string {
  return BIFROST_PDFJS_DATA_PATH;
}

/** The pdf.js worker script, served as `.js` from the data directory (see above). */
export function pdfjsWorkerPath(): string {
  return `${pdfjsDataPath()}pdf.worker.min.js`;
}

/**
 * The fixed message for anything pdf.js (or the browser) threw, by the
 * error's name only; this module's own failures are maker errors
 * (`PreviewMakerError`, a fixed text each, which the maker shows).
 * The page sees the worker's errors re-created as a fixed few
 * (`PasswordException`, `InvalidPDFException`, the rest as
 * `UnknownErrorException`), so those two are the ones told apart.
 */
export function pdfFailureMessage(error: unknown): PreviewMakerText {
  if (error instanceof PreviewMakerError) return error.text;
  const name = error instanceof Error ? error.name : '';
  if (name === 'PasswordException') return PREVIEW_MAKER_TEXT.pdfPassword;
  if (name === 'InvalidPDFException') return PREVIEW_MAKER_TEXT.pdfDamaged;
  return PREVIEW_MAKER_TEXT.pdfFailed;
}

/** `promise` settled, or `ms` passed, whichever is first; never rejects. */
async function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    promise.catch(() => {}),
    new Promise<void>(resolve => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

/** Nothing to clear yet. */
const noop = () => {};

/** Reject after `ms`, or when `signal` aborts; the caller clears the timer. */
function deadline(ms: number, signal: AbortSignal | undefined) {
  let clear: () => void = noop;
  const promise = new Promise<never>((_resolve, reject) => {
    const timer = setTimeout(
      () => reject(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfTimeout)),
      ms,
    );
    const onAbort = () => reject(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfFailed));
    signal?.addEventListener('abort', onAbort, { once: true });
    clear = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
  });
  // Nothing may be left without a handler (an unhandled rejection)
  promise.catch(() => {});
  return { promise, clear: () => clear() };
}

/**
 * The run's own module worker, and a promise that rejects if it fails to
 * start or load its script: with the fixed "could not be loaded" message
 * before the worker's first message, and with the PDF failure message after
 * it (an error once pdf.js runs in the worker is the document's, not the
 * reader's). A browser that refuses to create it at all
 * throws the "could not be loaded" message. `answered` says whether the
 * worker has sent its first message.
 */
function startWorker(): { worker: Worker; failed: Promise<never>; answered: () => boolean } {
  let worker: Worker;
  try {
    worker = new Worker(pdfjsWorkerPath(), { type: 'module' });
  } catch {
    throw new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfRendererFailed);
  }
  let started = false;
  worker.addEventListener(
    'message',
    () => {
      started = true;
    },
    { once: true },
  );
  const failed = new Promise<never>((_resolve, reject) => {
    const fail = () =>
      reject(
        new PreviewMakerError(
          started ? PREVIEW_MAKER_TEXT.pdfFailed : PREVIEW_MAKER_TEXT.pdfRendererFailed,
        ),
      );
    worker.addEventListener('error', fail, { once: true });
    worker.addEventListener('messageerror', fail, { once: true });
  });
  failed.catch(() => {});
  return { worker, failed, answered: () => started };
}

/**
 * Removes what this run's document left on the dashboard page if pdf.js
 * never finished closing it (a worker terminated before it answered): the
 * font faces it added and its hidden filter container. Ownership is by
 * name, never by time: pdf.js 6.5.438 names every font face of a document
 * `g_<docId>_…` (embedded `…_f<n>`, system substitutes `…_s<n>`) and every
 * filter in that document's container `g_<docId>_…`, where `docId` is the
 * loading task's `d<n>`, unique in the page session. So another run's
 * fonts and filters, and the dashboard's own, are never touched.
 */
function removeDocumentResources(docId: string) {
  const prefix = `g_${docId}_`;
  for (const face of Array.from(document.fonts)) {
    if (face.family.replace(/^["']|["']$/g, '').startsWith(prefix)) document.fonts.delete(face);
  }
  // A copy: removing from the live collection while walking it skips nodes
  for (const child of Array.from(document.body.children)) {
    const defs = child.firstElementChild?.firstElementChild;
    if (
      child instanceof HTMLDivElement &&
      child.firstElementChild?.localName === 'svg' &&
      defs?.localName === 'defs' &&
      Array.from(defs.children).some(filter => filter.id.startsWith(prefix))
    ) {
      child.remove();
    }
  }
}

/**
 * Open `blob` as a PDF and draw its first page, as large as fits, onto a new
 * 1200 x 630 canvas letterboxed on `background`. The page is rendered at
 * exactly the size it is drawn (never larger than the card), so a huge page
 * costs no more canvas memory than a small one. When the run ends, whether
 * it succeeded, failed, timed out or was aborted, the document is closed
 * (waiting at most PDF_DESTROY_WAIT_MS), the run's worker is terminated, and
 * whatever pdf.js added to the page is removed, so a worker stuck parsing
 * cannot keep the maker waiting past the timeout or leave fonts behind.
 */
export async function pdfPreviewCanvas(
  blob: Blob,
  background: string,
  { signal, timeoutMs = PDF_RENDER_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<HTMLCanvasElement> {
  if (signal?.aborted) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfFailed);
  const limit = deadline(timeoutMs, signal);
  let native: Worker | undefined;
  let worker: PDFWorker | undefined;
  let task: PDFDocumentLoadingTask | undefined;
  let answered: (() => boolean) | undefined;
  try {
    const data = new Uint8Array(await Promise.race([blob.arrayBuffer(), limit.promise]));
    const base = new URL(pdfjsDataPath(), window.location.origin).href;
    const started = startWorker();
    native = started.worker;
    answered = started.answered;
    // The worker's own log level too: pdf.js reads it when the worker starts,
    // before getDocument's, so a first document's warnings stay quiet
    worker = PDFWorker.create({ port: native, verbosity: VerbosityLevel.ERRORS });
    const race = <T>(step: Promise<T>) => Promise.race([step, limit.promise, started.failed]);
    task = getDocument({
      data,
      worker,
      cMapUrl: `${base}cmaps/`,
      cMapPacked: true,
      wasmUrl: `${base}wasm/`,
      useWasm: false,
      // The worker fetches character maps and decoders itself
      useWorkerFetch: true,
      useSystemFonts: true,
      enableXfa: false,
      disableWorkerRendering: true,
      maxImageSize: PDF_MAX_IMAGE_PIXELS,
      verbosity: VerbosityLevel.ERRORS,
    });
    // No `onPassword` handler: a file that needs a password rejects with
    // pdf.js's PasswordException, and no password is ever asked for
    const pdf = await race(task.promise);
    if (pdf.numPages < 1) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfEmpty);
    const page = await race(pdf.getPage(1));
    const unscaled = page.getViewport({ scale: 1 });
    const box = fitContain(unscaled.width, unscaled.height);
    if (!box) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfDamaged);
    // Both sides: fitContain rounds each and keeps at least 1 px, so for a
    // very narrow or flat page one ratio alone would overflow the canvas
    const viewport = page.getViewport({
      scale: Math.min(box.width / unscaled.width, box.height / unscaled.height),
    });
    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = box.width;
    pageCanvas.height = box.height;
    const render = page.render({ canvas: pageCanvas, viewport });
    try {
      await race(render.promise);
    } catch (error) {
      render.cancel();
      throw error;
    }
    return paintPreviewCanvas(
      { source: pageCanvas, width: pageCanvas.width, height: pageCanvas.height },
      background,
    );
  } catch (error) {
    // The deadline passing before the worker's first message is the reader
    // not loading (its script request never answered), not a slow drawing
    const reader =
      error instanceof PreviewMakerError &&
      error.text === PREVIEW_MAKER_TEXT.pdfTimeout &&
      answered !== undefined &&
      !answered();
    throw new PreviewMakerError(
      reader ? PREVIEW_MAKER_TEXT.pdfRendererFailed : pdfFailureMessage(error),
    );
  } finally {
    limit.clear();
    if (task) await settleWithin(task.destroy(), PDF_DESTROY_WAIT_MS);
    worker?.destroy();
    // Ends the thread for certain, whether or not the close was answered
    native?.terminate();
    if (task) removeDocumentResources(task.docId);
  }
}
