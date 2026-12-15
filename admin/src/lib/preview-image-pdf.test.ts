// @vitest-environment happy-dom

/**
 * The PDF half of making a preview image (v1.49.0). pdf.js is mocked at its
 * import (happy-dom has no worker or canvas pipeline, and this repository
 * has no browser suite that runs the real library), and the painting onto
 * the card is the canvas module's, stubbed here, as are the browser's
 * `Worker` and `document.fonts` (happy-dom has neither). What is checked:
 * the options pdf.js is given (no WebAssembly, system fonts, character maps
 * from the origin), the run's own module worker handed over as the port and
 * terminated on every path, the page rendered at the size it is drawn,
 * every failure as a fixed message, the timeout and the abort, and what
 * pdf.js added to the page removed.
 */

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

const pdfjs = vi.hoisted(() => {
  /** pdf.js's wrappers around a run's worker port. */
  const wrappers: { params: unknown; destroy: Mock<() => void> }[] = [];
  const PDFWorker = {
    create: vi.fn<(params: unknown) => { params: unknown; destroy: Mock<() => void> }>(params => {
      const wrapper = { params, destroy: vi.fn<() => void>() };
      wrappers.push(wrapper);
      return wrapper;
    }),
  };
  return {
    getDocument: vi.fn<(options: Record<string, unknown>) => unknown>(),
    PDFWorker,
    wrappers,
  };
});

vi.mock('pdfjs-dist', () => ({
  getDocument: pdfjs.getDocument,
  PDFWorker: pdfjs.PDFWorker,
  VerbosityLevel: { ERRORS: 0, WARNINGS: 1, INFOS: 5 },
  version: '6.5.438',
}));

const paint = vi.hoisted(() => vi.fn<(drawable: unknown, background: string) => unknown>());
vi.mock('./preview-image-canvas', () => ({ paintPreviewCanvas: paint }));

import { PREVIEW_MAKER_TEXT, PreviewMakerError } from './preview-image';
import {
  PDF_DESTROY_WAIT_MS,
  PDF_MAX_IMAGE_PIXELS,
  PDF_RENDER_TIMEOUT_MS,
  pdfFailureMessage,
  pdfjsDataPath,
  pdfjsWorkerPath,
  pdfPreviewCanvas,
} from './preview-image-pdf';
import {
  loadPdfRenderer,
  PDF_RENDERER_BUILT_INS,
  pdfRendererSupported,
} from './preview-image-pdf-loader';

const card = { card: true } as unknown as HTMLCanvasElement;
const named = (name: string, message = 'library text that must never be shown') =>
  Object.assign(new Error(message), { name });

interface Fake {
  destroy: Mock<() => Promise<void>>;
  render: Mock<() => { promise: Promise<void>; cancel: Mock<() => void> }>;
  cancel: Mock<() => void>;
  getPage: Mock<() => Promise<unknown>>;
  getViewport: Mock<
    (params: { scale: number }) => { width: number; height: number; scale: number }
  >;
}

/** A loading task whose document has `numPages`, one page of `width` x `height` points. */
function fakeDocument({
  numPages = 1,
  width = 595,
  height = 842,
  load = undefined as Promise<unknown> | undefined,
  rendered = Promise.resolve(),
} = {}): Fake {
  const cancel = vi.fn<() => void>();
  const render = vi.fn<() => { promise: Promise<void>; cancel: Mock<() => void> }>(() => ({
    promise: rendered,
    cancel,
  }));
  const getViewport = vi.fn<
    (params: { scale: number }) => { width: number; height: number; scale: number }
  >(({ scale }) => ({
    width: width * scale,
    height: height * scale,
    scale,
  }));
  const getPage = vi.fn<() => Promise<unknown>>(async () => ({ getViewport, render }));
  const destroy = vi.fn<() => Promise<void>>(async () => {});
  pdfjs.getDocument.mockReturnValue({
    promise: load ?? Promise.resolve({ numPages, getPage }),
    destroy,
    docId: 'd0',
  });
  return { destroy, render, cancel, getPage, getViewport };
}

const pdfBlob = () => new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' });

/** The browser's module workers the runs created. */
class FakeWorker extends EventTarget {
  static created: FakeWorker[] = [];
  static refuse = false;
  terminate = vi.fn<() => void>();
  readonly url: string;
  readonly options: WorkerOptions;
  constructor(url: string, options: WorkerOptions) {
    super();
    this.url = url;
    this.options = options;
    if (FakeWorker.refuse) throw new DOMException('refused', 'SecurityError');
    FakeWorker.created.push(this);
  }
}

/**
 * The run's worker sends its first message (pdf.js's handshake), once it
 * exists: a timeout after it is the document's, not the reader's.
 */
async function workerAnswers() {
  for (let turn = 0; turn < 20 && FakeWorker.created.length === 0; turn += 1) {
    await Promise.resolve();
  }
  FakeWorker.created[0]?.dispatchEvent(new MessageEvent('message', { data: { action: 'ready' } }));
}

/** The page's font faces, as `document.fonts` holds them. */
let fonts: Set<object>;

beforeEach(() => {
  paint.mockReturnValue(card);
  FakeWorker.created = [];
  FakeWorker.refuse = false;
  vi.stubGlobal('Worker', FakeWorker);
  fonts = new Set([{ family: 'Inter' }]);
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  pdfjs.wrappers.length = 0;
  Reflect.deleteProperty(document, 'fonts');
});

/** A pdf.js filter container as DOMFilterFactory makes it, holding one filter of `docId`. */
function filterContainer(docId: string) {
  const div = document.createElement('div');
  div.style.contain = 'strict';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const filter = document.createElementNS('http://www.w3.org/2000/svg', 'filter');
  filter.id = `g_${docId}_transfer_map_0`;
  defs.append(filter);
  svg.append(defs);
  div.append(svg);
  return div;
}

/** A scope that has every listed built-in, as a stub function. */
function fullScope() {
  const scope: Record<string, unknown> = {};
  for (const path of PDF_RENDERER_BUILT_INS) {
    let at = scope;
    path.forEach((name, index) => {
      if (index === path.length - 1) at[name] = () => {};
      else at = (at[name] ??= {}) as Record<string, unknown>;
    });
  }
  return scope;
}

/** The run made one module worker of its own, gave it to pdf.js and terminated it. */
function expectWorkerTerminated() {
  expect(FakeWorker.created).toHaveLength(1);
  const [native] = FakeWorker.created;
  // The worker is served as `.js` from the hashed data directory
  expect(native?.url).toBe('/assets/pdfjs-6.5.438-0123456789ab/pdf.worker.min.js');
  expect(native?.options).toEqual({ type: 'module' });
  expect(pdfjs.PDFWorker.create).toHaveBeenCalledWith({ port: native, verbosity: 0 });
  expect(pdfjs.wrappers[0]?.destroy).toHaveBeenCalledTimes(1);
  expect(native?.terminate).toHaveBeenCalledTimes(1);
}

describe('pdfPreviewCanvas', () => {
  it('opens the file in its own worker, with no WebAssembly, system fonts and same-origin maps', async () => {
    const fake = fakeDocument();
    expect(await pdfPreviewCanvas(pdfBlob(), '#F4F2ED')).toBe(card);
    const [options] = pdfjs.getDocument.mock.calls[0] ?? [];
    const base = `${window.location.origin}/assets/pdfjs-6.5.438-0123456789ab/`;
    expect(options).toEqual({
      data: new Uint8Array([37, 80, 68, 70]),
      worker: pdfjs.wrappers[0],
      cMapUrl: `${base}cmaps/`,
      cMapPacked: true,
      wasmUrl: `${base}wasm/`,
      useWasm: false,
      useWorkerFetch: true,
      useSystemFonts: true,
      enableXfa: false,
      disableWorkerRendering: true,
      maxImageSize: PDF_MAX_IMAGE_PIXELS,
      verbosity: 0,
    });
    expect(fake.getPage).toHaveBeenCalledWith(1);
    expect(fake.destroy).toHaveBeenCalledTimes(1);
    expectWorkerTerminated();
  });

  it('renders page 1 at exactly the size it is drawn on the card, then letterboxes it', async () => {
    const fake = fakeDocument({ width: 595, height: 842 });
    await pdfPreviewCanvas(pdfBlob(), '#FAFAFA');
    // A4 portrait fills the card's height: 445 x 630
    const scale = fake.getViewport.mock.calls[1]?.[0].scale;
    expect(scale).toBeCloseTo(445 / 595, 10);
    const [{ canvas, viewport }] = fake.render.mock.calls[0] as unknown as [
      { canvas: HTMLCanvasElement; viewport: { width: number } },
    ];
    expect([canvas.width, canvas.height]).toEqual([445, 630]);
    expect(viewport.width).toBeCloseTo(445, 6);
    expect(paint).toHaveBeenCalledWith({ source: canvas, width: 445, height: 630 }, '#FAFAFA');
    expect(fake.cancel).not.toHaveBeenCalled();
  });

  it('a huge page costs no more canvas than the card (the clamp)', async () => {
    const fake = fakeDocument({ width: 14_400, height: 14_400 });
    await pdfPreviewCanvas(pdfBlob(), '#FFFFFF');
    const [{ canvas }] = fake.render.mock.calls[0] as unknown as [{ canvas: HTMLCanvasElement }];
    expect([canvas.width, canvas.height]).toEqual([630, 630]);
  });

  it('a very narrow page is scaled by both sides, so none of it is cut off', async () => {
    const fake = fakeDocument({ width: 2, height: 2000 });
    await pdfPreviewCanvas(pdfBlob(), '#FFFFFF');
    const [{ canvas, viewport }] = fake.render.mock.calls[0] as unknown as [
      { canvas: HTMLCanvasElement; viewport: { width: number; height: number } },
    ];
    // fitContain keeps at least 1 px: a 1 x 630 box; the page fits inside it
    expect([canvas.width, canvas.height]).toEqual([1, 630]);
    expect(viewport.height).toBeLessThanOrEqual(630);
    expect(viewport.width).toBeLessThanOrEqual(1);
  });

  it.each([
    ['a password-protected file', named('PasswordException'), PREVIEW_MAKER_TEXT.pdfPassword],
    ['a damaged file', named('InvalidPDFException'), PREVIEW_MAKER_TEXT.pdfDamaged],
    // The page sees any other worker error as UnknownErrorException
    ['any other library error', named('UnknownErrorException'), PREVIEW_MAKER_TEXT.pdfFailed],
    ['a thrown non-error', 'a string', PREVIEW_MAKER_TEXT.pdfFailed],
  ])('%s gives its fixed message, never the library text', async (_label, error, message) => {
    // The library may reject with anything, an Error or not
    const load = Promise.reject(error);
    load.catch(() => {});
    const fake = fakeDocument({ load });
    const failure = pdfPreviewCanvas(pdfBlob(), '#FFFFFF');
    await expect(failure).rejects.toThrow(new PreviewMakerError(message));
    await expect(failure).rejects.toBeInstanceOf(PreviewMakerError);
    expect(fake.destroy).toHaveBeenCalledTimes(1);
    expectWorkerTerminated();
  });

  it('a file with no pages, or a page with no size, is refused', async () => {
    let fake = fakeDocument({ numPages: 0 });
    await expect(pdfPreviewCanvas(pdfBlob(), '#FFFFFF')).rejects.toThrow(
      PREVIEW_MAKER_TEXT.pdfEmpty,
    );
    expect(fake.getPage).not.toHaveBeenCalled();
    expect(fake.destroy).toHaveBeenCalledTimes(1);
    fake = fakeDocument({ width: 0, height: 842 });
    await expect(pdfPreviewCanvas(pdfBlob(), '#FFFFFF')).rejects.toThrow(
      PREVIEW_MAKER_TEXT.pdfDamaged,
    );
    expect(fake.render).not.toHaveBeenCalled();
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  it('a render that fails is cancelled and gives the fixed message', async () => {
    const rendered = Promise.reject(named('RenderingCancelledException'));
    rendered.catch(() => {});
    const fake = fakeDocument({ rendered });
    await expect(pdfPreviewCanvas(pdfBlob(), '#FFFFFF')).rejects.toThrow(
      PREVIEW_MAKER_TEXT.pdfFailed,
    );
    expect(fake.cancel).toHaveBeenCalledTimes(1);
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  it('opening that takes too long times out, and the document is destroyed', async () => {
    vi.useFakeTimers();
    const fake = fakeDocument({ load: new Promise(() => {}) });
    const pending = pdfPreviewCanvas(pdfBlob(), '#FFFFFF');
    await workerAnswers();
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(PDF_RENDER_TIMEOUT_MS);
    expect(await settled).toEqual(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfTimeout));
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  it('a page render that takes too long is cancelled at the timeout', async () => {
    vi.useFakeTimers();
    const fake = fakeDocument({ rendered: new Promise(() => {}) });
    const pending = pdfPreviewCanvas(pdfBlob(), '#FFFFFF', { timeoutMs: 50 });
    await workerAnswers();
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(await settled).toEqual(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfTimeout));
    expect(fake.cancel).toHaveBeenCalledTimes(1);
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  it('a worker stuck parsing never answers the close: the timeout still ends the run', async () => {
    vi.useFakeTimers();
    const fake = fakeDocument({ load: new Promise(() => {}) });
    // The close waits for the worker's answer, which a busy worker never gives
    fake.destroy.mockReturnValue(new Promise(() => {}));
    const pending = pdfPreviewCanvas(pdfBlob(), '#FFFFFF');
    await workerAnswers();
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(PDF_RENDER_TIMEOUT_MS);
    // Still closing: the worker is not terminated before the wait is over
    expect(FakeWorker.created[0]?.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PDF_DESTROY_WAIT_MS);
    expect(await settled).toEqual(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfTimeout));
    expectWorkerTerminated();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a close that rejects is not an error, and the worker is still terminated', async () => {
    const fake = fakeDocument();
    fake.destroy.mockRejectedValue(new Error('Worker was destroyed'));
    await expect(pdfPreviewCanvas(pdfBlob(), '#FFFFFF')).resolves.toBe(card);
    expectWorkerTerminated();
  });

  it('an abort (the form closed) stops the work and destroys the document', async () => {
    const fake = fakeDocument({ load: new Promise(() => {}) });
    const controller = new AbortController();
    const pending = pdfPreviewCanvas(pdfBlob(), '#FFFFFF', { signal: controller.signal });
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    controller.abort();
    expect(await settled).toEqual(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfFailed));
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  it('an already aborted call opens nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      pdfPreviewCanvas(pdfBlob(), '#FFFFFF', { signal: controller.signal }),
    ).rejects.toThrow(PREVIEW_MAKER_TEXT.pdfFailed);
    expect(pdfjs.getDocument).not.toHaveBeenCalled();
  });

  it('a file that cannot be read opens nothing; a failing destroy is not an error', async () => {
    const unreadable = pdfBlob();
    vi.spyOn(unreadable, 'arrayBuffer').mockRejectedValue(new Error('NotReadableError'));
    await expect(pdfPreviewCanvas(unreadable, '#FFFFFF')).rejects.toThrow(
      PREVIEW_MAKER_TEXT.pdfFailed,
    );
    expect(pdfjs.getDocument).not.toHaveBeenCalled();
    const fake = fakeDocument();
    fake.destroy.mockRejectedValue(new Error('Worker was destroyed'));
    await expect(pdfPreviewCanvas(pdfBlob(), '#FFFFFF')).resolves.toBe(card);
  });
});

describe('the run-owned worker and page clean-up', () => {
  it('a browser that refuses to create the worker gives the fixed message; nothing opens', async () => {
    FakeWorker.refuse = true;
    fakeDocument();
    await expect(pdfPreviewCanvas(pdfBlob(), '#FFFFFF')).rejects.toThrow(
      new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfRendererFailed),
    );
    expect(pdfjs.getDocument).not.toHaveBeenCalled();
  });

  it('a worker that fails to start gives the fixed message and is terminated', async () => {
    fakeDocument({ load: new Promise(() => {}) });
    const pending = pdfPreviewCanvas(pdfBlob(), '#FFFFFF');
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    FakeWorker.created[0]?.dispatchEvent(new Event('error'));
    expect(await settled).toEqual(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfRendererFailed));
    expectWorkerTerminated();
  });

  // once the worker has answered, pdf.js runs in it, so a
  // later error is the document's, never "the reader could not be loaded"
  it.each([['error'], ['messageerror']])(
    'an %s after the worker first answered is the PDF failure, not a load failure',
    async type => {
      fakeDocument({ load: new Promise(() => {}) });
      const pending = pdfPreviewCanvas(pdfBlob(), '#FFFFFF');
      const settled = pending.then(
        () => undefined,
        (error: unknown) => error,
      );
      await new Promise(resolve => setTimeout(resolve, 0));
      const [worker] = FakeWorker.created;
      worker?.dispatchEvent(new MessageEvent('message', { data: { action: 'test' } }));
      worker?.dispatchEvent(new Event(type));
      expect(await settled).toEqual(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfFailed));
      expectWorkerTerminated();
    },
  );

  it('a reader whose worker never answers is terminated at the timeout, as a reader that did not load', async () => {
    vi.useFakeTimers();
    fakeDocument({ load: new Promise(() => {}) });
    const pending = pdfPreviewCanvas(pdfBlob(), '#FFFFFF', { timeoutMs: 100 });
    const settled = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(100 + PDF_DESTROY_WAIT_MS);
    // The worker script request never answered: not a slow drawing
    expect(await settled).toEqual(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfRendererFailed));
    expectWorkerTerminated();
  });

  it("removes only this run's font faces and filter container, by its document id", async () => {
    vi.useFakeTimers();
    // Run A (document d0) closes slowly: its worker never answers the close
    const fake = fakeDocument();
    fake.destroy.mockReturnValue(new Promise(() => {}));
    const mine = { family: 'g_d0_f1' };
    const mineSystem = { family: '"g_d0_s2"' };
    const ours = filterContainer('d0');
    fake.render.mockImplementation(() => {
      fonts.add(mine);
      fonts.add(mineSystem);
      document.body.append(ours);
      return { promise: Promise.resolve(), cancel: vi.fn<() => void>() };
    });
    const pending = pdfPreviewCanvas(pdfBlob(), '#FFFFFF');
    await vi.advanceTimersByTimeAsync(0);
    // During A's grace, run B (d1) registers its own, and the dashboard adds a font
    const theirs = { family: 'g_d1_f1' };
    const theirFilters = filterContainer('d1');
    const dashboardFont = { family: 'Inter Variable' };
    const dialog = document.createElement('div');
    fonts.add(theirs);
    fonts.add(dashboardFont);
    document.body.append(theirFilters, dialog);
    await vi.advanceTimersByTimeAsync(PDF_DESTROY_WAIT_MS);
    expect(await pending).toBe(card);
    expect([...fonts]).toEqual([{ family: 'Inter' }, theirs, dashboardFont]);
    expect(ours.isConnected).toBe(false);
    expect(theirFilters.isConnected).toBe(true);
    expect(dialog.isConnected).toBe(true);
    theirFilters.remove();
    dialog.remove();
  });
});

describe('the loader', () => {
  it('resolves to this module, through a dynamic import', async () => {
    const renderer = await loadPdfRenderer();
    expect(renderer.pdfPreviewCanvas).toBe(pdfPreviewCanvas);
  });

  it('a browser with every built-in pdf.js needs is supported; one missing any is not', () => {
    expect(pdfRendererSupported(fullScope())).toBe(true);
    for (const path of PDF_RENDERER_BUILT_INS) {
      const scope = fullScope();
      let at = scope;
      for (const name of path.slice(0, -1)) at = at[name] as Record<string, unknown>;
      delete at[path.at(-1) as string];
      expect(pdfRendererSupported(scope), `missing ${path.join('.')}`).toBe(false);
    }
    // A global that is absent altogether, or not a function
    const noIterator = fullScope();
    delete noIterator['Iterator'];
    expect(pdfRendererSupported(noIterator)).toBe(false);
    const notFunction = fullScope();
    (notFunction['Math'] as Record<string, unknown>)['sumPrecise'] = 1;
    expect(pdfRendererSupported(notFunction)).toBe(false);
    expect(pdfRendererSupported({ Promise: null })).toBe(false);
  });

  it('the real check reads this environment without throwing', () => {
    expect(typeof pdfRendererSupported()).toBe('boolean');
  });
});

describe('the fixed texts and the data path', () => {
  it('maps errors by name, and keeps its own messages', () => {
    expect(pdfFailureMessage(new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfEmpty))).toBe(
      PREVIEW_MAKER_TEXT.pdfEmpty,
    );
    expect(pdfFailureMessage(named('PasswordException'))).toBe(PREVIEW_MAKER_TEXT.pdfPassword);
    expect(pdfFailureMessage(undefined)).toBe(PREVIEW_MAKER_TEXT.pdfFailed);
    const error = new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfEmpty);
    expect(error.name).toBe('PreviewMakerError');
    expect(error.text).toBe(error.message);
    // Only a fixed text compiles
    // @ts-expect-error a raw text is not one of PREVIEW_MAKER_TEXT
    expect(new PreviewMakerError('raw text').message).toBe('raw text');
  });

  it("is the directory the build defines: the pdf.js version and its files' hash", () => {
    // The test stand-in (admin/vitest.config.ts); the build's is checked by
    // scripts/check-dashboard-gzip.mjs against the emitted files
    expect(pdfjsDataPath()).toBe('/assets/pdfjs-6.5.438-0123456789ab/');
    expect(pdfjsDataPath()).toMatch(/^\/assets\/pdfjs-\d+\.\d+\.\d+-[0-9a-f]{12}\/$/);
  });

  it('the worker is a `.js` file in that directory, never an `.mjs` nginx serves as binary', () => {
    expect(pdfjsWorkerPath()).toBe('/assets/pdfjs-6.5.438-0123456789ab/pdf.worker.min.js');
    expect(pdfjsWorkerPath()).not.toMatch(/\.mjs$/);
  });
});
