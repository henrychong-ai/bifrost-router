// @vitest-environment happy-dom

/**
 * "Create image from file" for a PDF route (v1.49.0), under the test
 * custom-domain map (`preview-buckets.fixture.ts`). The renderer module
 * (`@/lib/preview-image-pdf`, which carries pdf.js) is mocked at the
 * dynamic-import boundary: `loadPdfRenderer`, the maker's only way to it, is
 * a spy, so a load and a failing load are seen directly. Checked:
 * the renderer is loaded only when a PDF is processed; a PDF goes through
 * the same export, upload and fill as an image; every failure shows its
 * fixed message; work for a closed form is stopped and dropped.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type PdfOptions = { signal: AbortSignal };

const mocks = vi.hoisted(() => ({
  meta: vi.fn<(bucket: string, key: string, signal?: AbortSignal) => Promise<unknown>>(),
  download: vi.fn<(bucket: string, key: string, options?: unknown) => Promise<unknown>>(),
  upload: vi.fn<(bucket: string, file: File, key: string, options?: unknown) => Promise<unknown>>(),
  image: vi.fn<(blob: Blob, background: string) => Promise<unknown>>(),
  jpeg: vi.fn<(canvas: unknown) => Promise<unknown>>(),
  pdf: vi.fn<(blob: Blob, background: string, options: PdfOptions) => Promise<unknown>>(),
  load: vi.fn<() => Promise<unknown>>(),
  supported: vi.fn<() => boolean>(),
}));

vi.mock('@/lib/api-client', () => ({
  api: {
    storage: {
      getObjectMeta: mocks.meta,
      downloadObject: mocks.download,
      uploadObject: mocks.upload,
    },
  },
}));

vi.mock('@/lib/preview-image-canvas', () => ({
  imagePreviewCanvas: mocks.image,
  previewJpeg: mocks.jpeg,
}));

vi.mock('@/lib/preview-image-pdf-loader', () => ({
  loadPdfRenderer: mocks.load,
  pdfRendererSupported: mocks.supported,
}));

import { ApiError } from '@/lib/api-error';
import { usePreviewBuckets } from '@/lib/preview-buckets.fixture';
import {
  PREVIEW_RENDERER_LOAD_TIMEOUT_MS,
  PreviewMakerError,
  PREVIEW_MAKER_TEXT as TEXT,
} from '@/lib/preview-image';
import { PreviewImageMaker } from './preview-image-maker';

usePreviewBuckets();

/** A placeholder until a test captures the real callback. */
const noop = () => {};

let root: Root | undefined;
/** The query client the maker invalidates the Storage lists in. */
let queryClient = new QueryClient();
let container: HTMLDivElement | undefined;
const canvas = {};
const jpeg = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });
const pdfFile = { bucket: 'files', key: 'reports/annual-report.pdf' };

beforeEach(() => {
  queryClient = new QueryClient();
  // React's act() warns without it (as the dashboard's other component tests)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.load.mockResolvedValue({ pdfPreviewCanvas: mocks.pdf });
  mocks.supported.mockReturnValue(true);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:made');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  mocks.meta.mockResolvedValue({ size: 1000, httpMetadata: { contentType: 'application/pdf' } });
  // The stored file: as many bytes as its details say (the maker refuses any
  // other number, v1.51.2)
  mocks.download.mockResolvedValue(new Blob(['%PDF', new Uint8Array(996)]));
  mocks.pdf.mockResolvedValue(canvas);
  mocks.image.mockResolvedValue(canvas);
  mocks.jpeg.mockResolvedValue({ blob: jpeg, quality: 0.9 });
  mocks.upload.mockImplementation(async (_bucket, _file, key) => ({ key }));
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mocks.meta.mockReset();
  mocks.download.mockReset();
  mocks.upload.mockReset();
  mocks.image.mockReset();
  mocks.jpeg.mockReset();
  mocks.pdf.mockReset();
  mocks.load.mockReset();
  mocks.supported.mockReset();
});

async function render(onCreated = vi.fn<(bucket: string, key: string) => void>()) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={queryClient}>
        <PreviewImageMaker
          file={pdfFile}
          routePath="/annual-report"
          host="example.com"
          onCreated={onCreated}
        />
      </QueryClientProvider>,
    );
  });
  return onCreated;
}

const button = (label: string) => {
  const found = [...document.body.querySelectorAll('button')].find(b =>
    b.textContent?.includes(label),
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
};
// Captured before any test fakes the timers: a real task turn and a real clock
const realSetTimeout = globalThis.setTimeout;
const realNow = Date.now.bind(Date);
/** One real task turn: every stubbed step's promise chain has settled by then. */
const turn = () => new Promise(resolve => realSetTimeout(resolve, 0));
/**
 * Real task turns until `done()` holds, then one more for the promise chain
 * after it. The upload key carries the image hash (a SubtleCrypto digest),
 * which settles on a later task after however long a loaded machine takes:
 * a fixed 20 ms wait raced it. Each call gives up after `limitMs`;
 * the test's own 5 s timeout covers all its calls together.
 */
const until = async (done: () => boolean, limitMs = 4000) => {
  const start = realNow();
  while (!done()) {
    if (realNow() - start > limitMs) throw new Error(`Condition not met within ${limitMs} ms`);
    await turn();
  }
  await turn();
};
/**
 * `done` is checked inside `act`, where React holds back rendering: it must
 * read mocks or other state, never the DOM, which cannot change until `act` ends.
 */
const click = async (label: string, done?: () => boolean) => {
  await act(async () => {
    button(label).click();
    await (done ? until(done) : turn());
  });
};
/** Upload image, waiting until the upload request is made (after the hash). */
const clickUpload = async () => {
  const before = mocks.upload.mock.calls.length;
  await click('Upload image', () => mocks.upload.mock.calls.length > before);
};
const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;
/**
 * Real task turns, each inside its own `act` so React renders between them,
 * until the DOM shows the outcome `shown()` reads.
 */
const untilShown = async (shown: () => boolean, limitMs = 4000) => {
  const start = realNow();
  while (!shown()) {
    if (realNow() - start > limitMs) throw new Error(`Not shown within ${limitMs} ms`);
    await act(async () => {
      await turn();
    });
  }
};

/** The maker inside an Activity: hiding it runs the effect cleanups and keeps the instance. */
const drawInActivity = (mode: 'visible' | 'hidden') => (
  <QueryClientProvider client={queryClient}>
    <Activity mode={mode}>
      <PreviewImageMaker
        file={pdfFile}
        routePath="/annual-report"
        host="example.com"
        onCreated={vi.fn<(bucket: string, key: string) => void>()}
      />
    </Activity>
  </QueryClientProvider>
);

/** The maker inside an Activity, so effect cleanups run while the instance is kept. */
async function renderInActivity() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(drawInActivity('visible')));
  return {
    hide: () => act(async () => root?.render(drawInActivity('hidden'))),
    show: () => act(async () => root?.render(drawInActivity('visible'))),
  };
}

describe('PreviewImageMaker with a PDF route file', () => {
  it('loads the renderer only now, draws page 1 and goes through the same export and upload', async () => {
    const onCreated = await render();
    // Rendering the form loads nothing
    expect(mocks.load).not.toHaveBeenCalled();
    await click('Create image from file');
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.download.mock.calls[0]?.slice(0, 2)).toEqual([
      'files',
      'reports/annual-report.pdf',
    ]);
    const [drawn, background, options] = mocks.pdf.mock.calls[0] ?? [];
    expect(drawn).toBeInstanceOf(Blob);
    expect(background).toBe('#FFFFFF');
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(mocks.image).not.toHaveBeenCalled();
    expect(mocks.jpeg).toHaveBeenCalledWith(canvas);
    expect(document.querySelector('img')?.getAttribute('src')).toBe('blob:made');
    await clickUpload();
    const [bucket, file, key] = mocks.upload.mock.calls[0] ?? [];
    expect(bucket).toBe('files');
    expect(file?.type).toBe('image/jpeg');
    expect(key).toMatch(/^previews\/annual-report-[0-9a-f]{16}\.jpg$/);
    expect(onCreated).toHaveBeenCalledWith('files', key);
    // A second PDF in the same session reuses the loaded module
    await click('Create image from file');
    expect(mocks.pdf).toHaveBeenCalledTimes(2);
  });

  it('a PDF found by its key when the stored type is empty is drawn too', async () => {
    mocks.meta.mockResolvedValue({ size: 1000, httpMetadata: {} });
    await render();
    await click('Create image from file');
    expect(mocks.pdf).toHaveBeenCalledTimes(1);
  });

  it.each([['pdfPassword'], ['pdfDamaged'], ['pdfEmpty'], ['pdfTimeout'], ['pdfFailed']] as const)(
    'a renderer failure shows its fixed message (%s)',
    async key => {
      // The renderer's own failures are maker errors
      mocks.pdf.mockRejectedValue(new PreviewMakerError(TEXT[key]));
      const onCreated = await render();
      await click('Create image from file');
      expect(alertText()).toBe(TEXT[key]);
      expect(mocks.jpeg).not.toHaveBeenCalled();
      expect(onCreated).not.toHaveBeenCalled();
    },
  );

  it('a renderer failure that is not a maker error shows the fixed failure text', async () => {
    mocks.pdf.mockRejectedValue(new TypeError('pdf internals'));
    await render();
    await click('Create image from file');
    await untilShown(() => alertText() === TEXT.failed);
    expect(alertText()).toBe(TEXT.failed);
  });

  // a stored type that is not text is no stored type, so the .pdf key decides
  it.each([
    ['a number', 42],
    ['an object', { type: 'application/pdf' }],
    ['a list', ['application/pdf']],
    ['a boolean', true],
  ])('a stored type that is %s: the .pdf key decides and page 1 is drawn', async (_l, type) => {
    mocks.meta.mockResolvedValue({ size: 1000, httpMetadata: { contentType: type } });
    await render();
    await click('Create image from file');
    await untilShown(() => document.querySelector('img') !== null || alertText() !== null);
    expect(alertText()).toBeNull();
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.pdf).toHaveBeenCalledTimes(1);
    expect(mocks.image).not.toHaveBeenCalled();
  });

  it('a renderer that cannot be loaded gives its fixed message, and nothing is logged', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A chunk that cannot be fetched (an old deployment, a network failure)
    mocks.load.mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'));
    await render();
    await click('Create image from file');
    expect(alertText()).toBe(TEXT.pdfRendererFailed);
    expect(mocks.pdf).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
  });

  it('a browser without the built-ins pdf.js needs is told so, and nothing is loaded', async () => {
    mocks.supported.mockReturnValue(false);
    await render();
    await click('Create image from file');
    expect(alertText()).toBe(TEXT.pdfUnsupportedBrowser);
    // Refused before the file (up to 250 MB) is downloaded
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.pdf).not.toHaveBeenCalled();
  });

  it('an effect cleanup that keeps the instance (a hidden Activity) does not refuse later PDFs', async () => {
    const signals: AbortSignal[] = [];
    mocks.pdf.mockImplementation(async (_blob, _background, options) => {
      signals.push(options.signal);
      return canvas;
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const draw = drawInActivity;
    await act(async () => root?.render(draw('visible')));
    await click('Create image from file');
    // Hiding runs the effect cleanups and keeps the instance and its refs
    await act(async () => root?.render(draw('hidden')));
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => root?.render(draw('visible')));
    await click('Create image from file');
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
    expect(document.querySelector('img')?.getAttribute('src')).toBe('blob:made');
  });

  it('an over-large PDF is refused before anything is downloaded or loaded', async () => {
    mocks.meta.mockResolvedValue({
      size: 300_000_000,
      httpMetadata: { contentType: 'application/pdf' },
    });
    await render();
    await click('Create image from file');
    expect(alertText()).toBe(TEXT.tooLargeSource);
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it('a PDF still drawing when the form closes is stopped and its result dropped', async () => {
    let finish: (value: unknown) => void = noop;
    let signal: AbortSignal | undefined;
    mocks.pdf.mockImplementation((_blob, _background, options) => {
      signal = options.signal;
      return new Promise(resolve => {
        finish = resolve;
      });
    });
    const onCreated = await render();
    await click('Create image from file');
    expect(signal?.aborted).toBe(false);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    // The renderer is told to stop (it destroys the pdf.js document and worker)
    expect(signal?.aborted).toBe(true);
    vi.mocked(URL.createObjectURL).mockClear();
    finish(canvas);
    await turn();
    expect(mocks.jpeg).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('closing the form while the renderer is still loading opens no document', async () => {
    let finishLoad: (value: unknown) => void = noop;
    mocks.load.mockReturnValue(
      new Promise(resolve => {
        finishLoad = resolve;
      }),
    );
    const onCreated = await render();
    await click('Create image from file');
    expect(mocks.load).toHaveBeenCalledTimes(1);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    finishLoad({ pdfPreviewCanvas: mocks.pdf });
    await turn();
    expect(mocks.pdf).not.toHaveBeenCalled();
    expect(mocks.jpeg).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('a renderer chunk that never arrives is given up with the fixed message', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.load.mockReturnValue(new Promise(() => {}));
      await render();
      await click('Create image from file');
      expect(alertText()).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(PREVIEW_RENDERER_LOAD_TIMEOUT_MS);
        await Promise.resolve();
      });
      expect(alertText()).toBe(TEXT.pdfRendererFailed);
      expect(button('Create image from file').disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['the renderer chunk is loading', () => mocks.load.mockReturnValue(new Promise(() => {}))],
    ['the page is being drawn', () => mocks.pdf.mockReturnValue(new Promise(() => {}))],
  ])('hidden while %s, then shown: the maker is usable again', async (_label, pending) => {
    pending();
    const activity = await renderInActivity();
    await click('Create image from file');
    expect(button('Create image from file').disabled).toBe(true);
    await activity.hide();
    await activity.show();
    expect(button('Create image from file').disabled).toBe(false);
    expect(button('Use a local image').disabled).toBe(false);
    expect(document.querySelector('output')).toBeNull();
  });

  it.each([
    ['the image is uploading', true],
    ['the made image waits for its upload', false],
  ])(
    'hidden while %s, then shown: no revoked image is shown, and the maker is usable',
    async (_label, uploading) => {
      // Each made image gets its own URL; a revoked one stays revoked
      const live = new Set<string>();
      let next = 0;
      vi.mocked(URL.createObjectURL).mockImplementation(() => {
        next += 1;
        live.add(`blob:made-${next}`);
        return `blob:made-${next}`;
      });
      vi.mocked(URL.revokeObjectURL).mockImplementation(url => {
        live.delete(url);
      });
      mocks.upload.mockReturnValue(new Promise(() => {}));
      const activity = await renderInActivity();
      await click('Create image from file');
      if (uploading) await clickUpload();
      await activity.hide();
      await activity.show();
      // Every image shown has a live source (here: none is shown)
      for (const image of document.querySelectorAll('img')) {
        expect(live.has(image.getAttribute('src') ?? '')).toBe(true);
      }
      expect(document.querySelector('img')).toBeNull();
      expect(button('Create image from file').disabled).toBe(false);
      // Making it again gives a live image
      await click('Create image from file');
      const src = document.querySelector('img')?.getAttribute('src') ?? '';
      expect(live.has(src)).toBe(true);
    },
  );

  it('closing the form while the image is being hashed sends nothing', async () => {
    // The digest waits on a gate the test opens, so the form closes while it
    // runs; the real digest then answers, success or failure
    const realDigest = crypto.subtle.digest.bind(crypto.subtle);
    let openGate: () => void = noop;
    const gate = new Promise<void>(resolve => {
      openGate = resolve;
    });
    let hashed: Promise<ArrayBuffer> | undefined;
    vi.spyOn(crypto.subtle, 'digest').mockImplementation((algorithm, data) => {
      hashed = (async () => {
        await gate;
        return realDigest(algorithm, data);
      })();
      return hashed;
    });
    const onCreated = await render();
    await click('Create image from file');
    await click('Upload image', () => hashed !== undefined);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    openGate();
    // The upload awaited this digest first, so its next step runs within a turn of it
    await hashed?.catch(() => {});
    await turn();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('closing the form before the conflict read-back reads nothing', async () => {
    let refuse: (error: unknown) => void = noop;
    mocks.upload.mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    const onCreated = await render();
    await click('Create image from file');
    await clickUpload();
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    const reads = mocks.meta.mock.calls.length;
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    refuse(new ApiError(409, 'exists', undefined, { code: 'STORE_OBJECT_EXISTS' }));
    await turn();
    expect(mocks.meta.mock.calls.length).toBe(reads);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('an image route never loads the renderer', async () => {
    mocks.meta.mockResolvedValue({ size: 10, httpMetadata: { contentType: 'image/png' } });
    mocks.download.mockResolvedValue(new Blob([new Uint8Array(10)]));
    await render();
    await click('Create image from file');
    expect(mocks.image).toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
  });
});
