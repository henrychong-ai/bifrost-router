// @vitest-environment happy-dom

/**
 * "Create image from file" (v1.49.0), under the test custom-domain map
 * (`preview-buckets.fixture.ts`: `assets` and `files` may hold an image).
 * A route's film is played from a signed address (never downloaded), with
 * the fresh-address retry and the address kept out of logs and the page; one
 * admin key writes every preview image bucket, so the bucket list is the same
 * for everyone. The storage API and the canvas half are stubbed
 * (happy-dom has no canvas); what is checked is what the operator sees and
 * what is uploaded and filled in.
 */

import { previewImageBuckets } from '@bifrost/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  DownloadStoppedError,
  MalformedAnswerError,
  OfflineWriteError,
} from '@/lib/api-error';

type UploadOptions = { signal?: AbortSignal };
type DownloadOptions = {
  signal?: AbortSignal;
  maxBytes?: number;
  check?: (headers: Headers, status: number) => boolean;
};

const mocks = vi.hoisted(() => ({
  meta: vi.fn<(bucket: string, key: string, signal?: AbortSignal) => Promise<unknown>>(),
  download: vi.fn<(bucket: string, key: string, options?: DownloadOptions) => Promise<unknown>>(),
  upload:
    vi.fn<(bucket: string, file: File, key: string, options?: UploadOptions) => Promise<unknown>>(),
  image: vi.fn<(blob: Blob, background: string, signal?: AbortSignal) => Promise<unknown>>(),
  mediaAddress: vi.fn<(bucket: string, key: string, signal?: AbortSignal) => Promise<string>>(),
  video:
    vi.fn<
      (src: string, seconds: number, background: string, signal?: AbortSignal) => Promise<unknown>
    >(),
  jpeg: vi.fn<(canvas: unknown) => Promise<unknown>>(),
}));

vi.mock('@/lib/api-client', () => ({
  api: {
    storage: {
      getObjectMeta: mocks.meta,
      downloadObject: mocks.download,
      uploadObject: mocks.upload,
      mediaAddress: mocks.mediaAddress,
    },
  },
}));

// The PDF renderer's loader: an image never calls it
const loadPdfRenderer = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock('@/lib/preview-image-pdf-loader', () => ({
  loadPdfRenderer,
  pdfRendererSupported: () => true,
}));

vi.mock('@/lib/preview-image-canvas', () => ({
  imagePreviewCanvas: mocks.image,
  previewJpeg: mocks.jpeg,
  videoPreviewCanvas: mocks.video,
}));

import { usePreviewBuckets } from '@/lib/preview-buckets.fixture';
import {
  momentSeconds,
  PREVIEW_MAKER_TEXT,
  PREVIEW_SOURCE_DETAILS_TIMEOUT_MS,
  PREVIEW_SOURCE_DOWNLOAD_TIMEOUT_MS,
  PREVIEW_UPLOAD_TIMEOUT_MS,
  PreviewMakerError,
  previewUploadBuckets,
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
const imageMeta = { size: 1000, etag: 'e1', httpMetadata: { contentType: 'image/png' } };
/**
 * A film's frame as `videoPreviewCanvas` draws it, at the moment asked for
 * (its `at`, v1.51.2: where the seek landed) and with the film's `duration`.
 */
const frameAt =
  (duration: number) =>
  async (_src: string, seconds: number): Promise<unknown> => ({ canvas, duration, at: seconds });
/**
 * The download's answer status and headers, which the client hands to the
 * maker's `check` before reading the body: by default a 200 carrying only
 * the stored entity tag (the Worker always sends it, v1.51.2), so nothing
 * else is compared. A test sets them to an answer for another object.
 */
/** The largest stored file any test here describes (its details' size). */
const STORED_TEST_FILE_MAX_BYTES = 64 * 1024;
let answerStatus = 200;
let answerHeaders = new Headers({ ETag: '"e1"' });
/**
 * The download as the real client runs it: a refused check reads nothing,
 * and a body past `maxBytes` is stopped. With no body given, the stored file
 * is answered: as many bytes as the maker allows, which is the stored size.
 */
const downloadAs = (body?: Blob) => async (_b: string, _k: string, options?: DownloadOptions) => {
  if (options?.check && !options.check(answerHeaders, answerStatus)) {
    throw new DownloadStoppedError('refused');
  }
  // Every stored test file is small: a limit past this bound is not a stored
  // size, and is refused here rather than turned into a body that large
  const limit = options?.maxBytes ?? 0;
  if (body === undefined && limit > STORED_TEST_FILE_MAX_BYTES) {
    throw new Error('The download was not limited to the stored size.');
  }
  const answered = body ?? new Blob([new Uint8Array(limit)]);
  if (options?.maxBytes !== undefined && answered.size > options.maxBytes) {
    throw new DownloadStoppedError('too-large');
  }
  return answered;
};

beforeEach(() => {
  queryClient = new QueryClient();
  // React's act() warns without it (as the dashboard's other component tests)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:made');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  mocks.meta.mockResolvedValue(imageMeta);
  answerStatus = 200;
  answerHeaders = new Headers({ ETag: '"e1"' });
  mocks.download.mockImplementation(downloadAs());
  mocks.image.mockResolvedValue(canvas);
  mocks.jpeg.mockResolvedValue({ blob: jpeg, quality: 0.9 });
  mocks.upload.mockImplementation(async (_bucket, _file, key) => ({ key }));
  let issued = 0;
  mocks.mediaAddress.mockImplementation(async () => {
    issued += 1;
    return `/api/storage/assets/objects/films/a.mp4?media=m1.1.ADDRESS${issued}.MAC`;
  });
  mocks.video.mockImplementation(frameAt(42.5));
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = undefined;
  container = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const mock of Object.values(mocks)) mock.mockReset();
  loadPdfRenderer.mockReset();
});

async function render(
  props: Partial<Parameters<typeof PreviewImageMaker>[0]> = {},
  onCreated = vi.fn<(bucket: string, key: string) => void>(),
) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={queryClient}>
        <PreviewImageMaker
          file={{ bucket: 'assets', key: 'cards/annual-report.png' }}
          routePath="/annual-report"
          host="example.com"
          onCreated={onCreated}
          {...props}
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
 * a fixed 20 ms wait raced it. Each call gives up after
 * `limitMs`; the test's own timeout covers all its calls together.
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
 * until the DOM shows the outcome `shown()` reads: the wait ends on
 * what the operator sees, never on a mock already called at the click.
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
/** Type `value` into the moment box, as a person would. */
const typeMoment = async (value: string) => {
  const moment = document.getElementById('previewFrameSeconds') as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(moment, value);
    moment.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const momentBox = () =>
  (document.getElementById('previewFrameSeconds') as HTMLInputElement | null)?.value ?? null;

const madeImage = () => document.querySelector('img')?.getAttribute('src') ?? null;
/** Waits until the alert shows exactly `text` (never any alert, never the last case's). */
const untilAlert = (text: string) => untilShown(() => alertText() === text);
const bucketSelect = () => {
  const select = document.getElementById('previewMakerBucket');
  if (!(select instanceof HTMLSelectElement)) throw new Error('No bucket select');
  return select;
};

/** Real task turns for a passed fake-timer limit to settle. */
const turns = async () => {
  for (let count = 0; count < 10; count += 1) await turn();
};
const startUpload = async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await clickUpload();
  expect(mocks.upload).toHaveBeenCalledTimes(1);
};
/** Moves the fake timers by `ms` and lets the state that sets settle. */
const pass = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await turns();
  });
};

/** Picks `file` in the local image input, as the browser does. */
const chooseLocal = async (file: File) => {
  const input = document.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('No file input');
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  // What the browser holds as the picked file's path until it is cleared
  let held = 'C:\\fakepath\\card.png';
  Object.defineProperty(input, 'value', {
    configurable: true,
    get: () => held,
    set: (next: string) => {
      held = next;
    },
  });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  return input;
};

/** The upload's "object exists" 409, as the Worker answers it (v1.48.0). */
const objectExists = () => new ApiError(409, 'exists', undefined, { code: 'STORE_OBJECT_EXISTS' });

/** A request that settles only when its signal aborts, as the real client does. */
const hangs = (signals: (AbortSignal | undefined)[]) => (signal?: AbortSignal) =>
  new Promise<never>((_resolve, reject) => {
    signals.push(signal);
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

/**
 * The hover text of an action: on its wrapper, since a disabled Button has
 * `pointer-events: none` and its own title would never show.
 */
const hoverText = (label: string) => button(label).parentElement?.getAttribute('title') ?? null;

/** Both actions disabled, the one reason line under them, tied to each. */
function expectWaiting(text: string) {
  const lines = [...document.querySelectorAll('p')].filter(node => node.textContent === text);
  expect(lines).toHaveLength(1);
  const id = lines[0]?.id ?? '';
  expect(id).not.toBe('');
  for (const label of ['Create image from file', 'Use a local image']) {
    const action = button(label);
    expect(action.disabled).toBe(true);
    expect(action.getAttribute('title')).toBeNull();
    expect(hoverText(label)).toBe(text);
    expect(action.getAttribute('aria-describedby')).toBe(id);
  }
  const input = document.querySelector('input[type="file"]');
  expect(input instanceof HTMLInputElement && input.disabled).toBe(true);
}

describe('PreviewImageMaker on a route whose file is an image', () => {
  it('shows both actions disabled with the reason, tied to them, and starts nothing', async () => {
    await render({ fileIsImage: true });
    expectWaiting(PREVIEW_MAKER_TEXT.fileIsImage);
    expect(PREVIEW_MAKER_TEXT.fileIsImage).toBe(
      "This route's file is already an image: a shared link shows the image itself, so no card is sent and no separate image is needed.",
    );
    // A file forced into the disabled input reaches the handler, whose own
    // guard stops it (the input was cleared, so its change handler ran)
    const input = await chooseLocal(new File(['x'], 'card.png', { type: 'image/png' }));
    expect(input.value).toBe('');
    expect(mocks.meta).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.image).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(alertText()).toBeNull();
  });

  it('a route whose file is not an image has the actions enabled and no reason line', async () => {
    await render({ fileIsImage: false });
    expect(button('Create image from file').disabled).toBe(false);
    expect(button('Create image from file').getAttribute('aria-describedby')).toBeNull();
    expect(hoverText('Create image from file')).toBeNull();
    expect(hoverText('Use a local image')).toBeNull();
    expect(document.body.textContent).not.toContain(PREVIEW_MAKER_TEXT.fileIsImage);
  });
});

describe("PreviewImageMaker while the file's stored type is being read", () => {
  it('holds both actions with the neutral line, no image reason, and starts nothing', async () => {
    await render({ checking: true });
    expectWaiting(PREVIEW_MAKER_TEXT.checkingFile);
    expect(document.body.textContent).not.toContain(PREVIEW_MAKER_TEXT.fileIsImage);
    const input = await chooseLocal(new File(['x'], 'card.png', { type: 'image/png' }));
    expect(input.value).toBe('');
    expect(mocks.meta).not.toHaveBeenCalled();
    expect(mocks.image).not.toHaveBeenCalled();
  });
});

describe('PreviewImageMaker without a secure context', () => {
  it('offers no action and says the dashboard must be opened over HTTPS or on localhost', async () => {
    // A page opened over plain HTTP from a LAN name has no crypto.subtle
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    await render();
    expect(document.body.textContent).toContain(PREVIEW_MAKER_TEXT.insecureContext);
    expect([...document.querySelectorAll('button')].map(item => item.textContent?.trim())).toEqual(
      [],
    );
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(mocks.meta).not.toHaveBeenCalled();
  });

  it('with one, the actions are offered and the note is not shown', async () => {
    await render();
    expect(document.body.textContent).not.toContain(PREVIEW_MAKER_TEXT.insecureContext);
    expect(button('Create image from file').disabled).toBe(false);
    expect(button('Use a local image').disabled).toBe(false);
  });
});

describe('PreviewImageMaker', () => {
  it('an image: drawn on the white background, then uploaded and filled in', async () => {
    const onCreated = await render();
    await click('Create image from file');
    const [downloadBucket, downloadKey, downloadOptions] = mocks.download.mock.calls[0] ?? [];
    expect([downloadBucket, downloadKey]).toEqual(['assets', 'cards/annual-report.png']);
    // Bounded by the stored size (itself within the 250 MB limit, v1.51.2) and abortable
    expect(downloadOptions?.maxBytes).toBe(imageMeta.size);
    expect(downloadOptions?.signal).toBeInstanceOf(AbortSignal);
    // Each read has its own deadline signal, ended with the maker's stop
    expect(mocks.meta.mock.calls[0]?.[2]).toBeInstanceOf(AbortSignal);
    // The draw is given the maker's stop signal (v1.51.2)
    expect(mocks.image).toHaveBeenCalledWith(expect.any(Blob), '#FFFFFF', expect.any(AbortSignal));
    expect(madeImage()).toBe('blob:made');

    // The file's own bucket qualifies, so it is the default
    expect(bucketSelect().value).toBe('assets');
    await clickUpload();
    const [bucket, file, key, options] = mocks.upload.mock.calls[0] ?? [];
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(bucket).toBe('assets');
    expect(file?.type).toBe('image/jpeg');
    expect(key).toMatch(/^previews\/annual-report-[0-9a-f]{16}\.jpg$/);
    expect(onCreated).toHaveBeenCalledWith('assets', key);
    expect(document.body.textContent).toContain('Save the route to use it');
    expect(loadPdfRenderer).not.toHaveBeenCalled();
  });

  // v1.49.0: a route's film is played from a signed address, never downloaded
  describe("a route's film", () => {
    const filmMeta = { size: 10, httpMetadata: { contentType: 'video/mp4' } };
    const film = { bucket: 'assets', key: 'films/a.mp4' };

    it.each([
      ['a stored film type', filmMeta, 'a.bin'],
      ['a film key with no stored type', { size: 10 }, 'films/a.webm'],
    ])('%s is played from a fresh address at moment 0', async (_label, meta, key) => {
      mocks.meta.mockResolvedValue(meta);
      await render({ file: { bucket: 'assets', key } });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null || alertText() !== null);
      expect(alertText()).toBeNull();
      expect(madeImage()).toBe('blob:made');
      expect(mocks.mediaAddress).toHaveBeenCalledTimes(1);
      expect(mocks.mediaAddress.mock.calls[0]?.slice(0, 2)).toEqual(['assets', key]);
      expect(mocks.mediaAddress.mock.calls[0]?.[2]).toBeInstanceOf(AbortSignal);
      const [src, seconds, background, signal] = mocks.video.mock.calls[0] ?? [];
      expect(src).toBe('/api/storage/assets/objects/films/a.mp4?media=m1.1.ADDRESS1.MAC');
      expect(seconds).toBe(0);
      expect(background).toBe('#FFFFFF');
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(mocks.download).not.toHaveBeenCalled();
      expect(mocks.image).not.toHaveBeenCalled();
      expect(loadPdfRenderer).not.toHaveBeenCalled();
    });

    it('an over-large film is refused by its size; no address is asked for', async () => {
      mocks.meta.mockResolvedValue({
        size: 300_000_000,
        httpMetadata: { contentType: 'video/mp4' },
      });
      await render({ file: film });
      await click('Create image from file');
      await untilAlert(PREVIEW_MAKER_TEXT.tooLargeSource);
      expect(mocks.mediaAddress).not.toHaveBeenCalled();
      expect(mocks.video).not.toHaveBeenCalled();
    });

    it('each moment drawn asks for a fresh address, with the typed seconds', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      await render({ file: film });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null);
      const moment = document.getElementById('previewFrameSeconds') as HTMLInputElement;
      expect(document.body.textContent).toContain('up to 42');
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(moment, '12.5');
        moment.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click('Use this moment', () => mocks.video.mock.calls.length === 2);
      expect(mocks.mediaAddress).toHaveBeenCalledTimes(2);
      expect(mocks.video.mock.calls[1]?.[0]).toMatch(/ADDRESS2/);
      expect(mocks.video.mock.calls[1]?.[1]).toBe(12.5);
    });

    it('a failed moment keeps the image and the moment box, with the text beside it', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      await render({ file: film });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null);
      mocks.video.mockRejectedValue(new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable));
      await typeMoment('7');
      await click('Use this moment', () => mocks.video.mock.calls.length === 3);
      await untilAlert(PREVIEW_MAKER_TEXT.videoUnreadable);
      // The last made image and the button are still there, and the box shows
      // the moment of the image that is kept (0), not the one that failed:
      // an upload stores the image shown
      expect(madeImage()).toBe('blob:made');
      expect(momentBox()).toBe('0');
      expect(button('Use this moment').disabled).toBe(false);
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      // And another moment can be typed and drawn
      mocks.video.mockImplementation(frameAt(42.5));
      await typeMoment('3');
      await click('Use this moment', () => mocks.video.mock.calls.length === 4);
      await untilShown(() => alertText() === null);
      expect(mocks.video.mock.calls[3]?.[1]).toBe(3);
      expect(madeImage()).toBe('blob:made');
      // The image is now the one at 3 s: a later failed redraw goes back to 3
      mocks.video.mockRejectedValue(new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable));
      await typeMoment('9');
      await click('Use this moment', () => mocks.video.mock.calls.length === 6);
      await untilAlert(PREVIEW_MAKER_TEXT.videoUnreadable);
      expect(momentBox()).toBe('3');
    });

    it('the box shows where the seek landed, and a failed redraw goes back to it', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      await render({ file: film });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null);
      // The browser stops short of the moment asked for (v1.51.2): the image
      // is of 4.2501 s, shown to the millisecond, not of the 9 s typed
      mocks.video.mockImplementation(async () => ({ canvas, duration: 0, at: 4.2501 }));
      await typeMoment('9');
      await click('Use this moment', () => mocks.video.mock.calls.length === 2);
      await untilShown(() => momentBox() === '4.25');
      expect(mocks.video.mock.calls[1]?.[1]).toBe(9);
      mocks.video.mockRejectedValue(new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable));
      await typeMoment('20');
      await click('Use this moment', () => mocks.video.mock.calls.length === 4);
      await untilAlert(PREVIEW_MAKER_TEXT.videoUnreadable);
      expect(momentBox()).toBe('4.25');
    });

    it('a fresh Create after a typed moment draws moment 0 and shows it', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      await render({ file: film });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null);
      await typeMoment('12');
      await click('Create image from file', () => mocks.video.mock.calls.length === 2);
      await untilShown(() => momentBox() === '0');
      expect(mocks.video.mock.calls[1]?.[1]).toBe(0);
    });

    it('a decimal comma is a decimal point in the moment box', async () => {
      expect(momentSeconds('2,5')).toBe(2.5);
      expect(momentSeconds(' 2.5 ')).toBe(2.5);
      expect(momentSeconds('-3')).toBe(0);
      expect(momentSeconds('soon')).toBe(0);
      mocks.meta.mockResolvedValue(filmMeta);
      await render({ file: film });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null);
      await typeMoment('2,5');
      await click('Use this moment', () => mocks.video.mock.calls.length === 2);
      expect(mocks.video.mock.calls[1]?.[1]).toBe(2.5);
    });

    it('a load error is tried once more with a fresh address, then shown', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      mocks.video.mockRejectedValue(new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable));
      await render({ file: film });
      await click('Create image from file');
      await untilAlert(PREVIEW_MAKER_TEXT.videoUnreadable);
      expect(mocks.mediaAddress).toHaveBeenCalledTimes(2);
      expect(mocks.video.mock.calls.map(call => call[0])).toEqual([
        '/api/storage/assets/objects/films/a.mp4?media=m1.1.ADDRESS1.MAC',
        '/api/storage/assets/objects/films/a.mp4?media=m1.1.ADDRESS2.MAC',
      ]);
    });

    it('a second attempt that plays makes the image', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      mocks.video
        .mockRejectedValueOnce(new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable))
        .mockImplementationOnce(frameAt(3));
      await render({ file: film });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null || alertText() !== null);
      expect(alertText()).toBeNull();
      expect(mocks.mediaAddress).toHaveBeenCalledTimes(2);
    });

    it('a frame with no picture is not tried again', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      mocks.video.mockRejectedValue(new PreviewMakerError(PREVIEW_MAKER_TEXT.noPicture));
      await render({ file: film });
      await click('Create image from file');
      await untilAlert(PREVIEW_MAKER_TEXT.noPicture);
      expect(mocks.mediaAddress).toHaveBeenCalledTimes(1);
    });

    it.each([
      [404, undefined, PREVIEW_MAKER_TEXT.missingFile],
      [413, undefined, PREVIEW_MAKER_TEXT.tooLargeSource],
      [400, undefined, PREVIEW_MAKER_TEXT.filmRefused],
      [403, 'AUTH_MEDIA_ADDRESS_INVALID', PREVIEW_MAKER_TEXT.filmRefused],
      [500, undefined, PREVIEW_MAKER_TEXT.failed],
    ])(
      'a refused address request (%i) shows its film text; nothing is played',
      async (status, code, text) => {
        mocks.meta.mockResolvedValue(filmMeta);
        mocks.mediaAddress.mockRejectedValue(
          new ApiError(
            status,
            'Object not found: films/a.mp4 in assets',
            undefined,
            code ? { code } : {},
          ),
        );
        await render({ file: film });
        await click('Create image from file');
        await untilAlert(text);
        expect(document.body.textContent).not.toContain('films/a.mp4');
        expect(mocks.video).not.toHaveBeenCalled();
      },
    );

    it('an address request refused offline says so (v1.51.7)', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      mocks.mediaAddress.mockRejectedValue(new OfflineWriteError());
      await render({ file: film });
      await click('Create image from file');
      await untilAlert(PREVIEW_MAKER_TEXT.offline);
      expect(mocks.video).not.toHaveBeenCalled();
    });

    it('an address answer of another shape is the generic failure', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      mocks.mediaAddress.mockRejectedValue(new MalformedAnswerError());
      await render({ file: film });
      await click('Create image from file');
      await untilAlert(PREVIEW_MAKER_TEXT.failed);
      expect(mocks.video).not.toHaveBeenCalled();
    });

    it('never writes the address to the console or the page, played or failed', async () => {
      const logged: string[] = [];
      for (const method of ['error', 'warn', 'log', 'info', 'debug'] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        });
      }
      mocks.meta.mockResolvedValue(filmMeta);
      mocks.video
        .mockImplementationOnce(frameAt(3))
        .mockRejectedValue(new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable));
      await render({ file: film });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null);
      await click('Use this moment');
      await untilAlert(PREVIEW_MAKER_TEXT.videoUnreadable);
      expect(mocks.mediaAddress).toHaveBeenCalledTimes(3);
      expect(logged.join('\n')).not.toContain('media=');
      expect(logged.join('\n')).not.toContain('ADDRESS');
      expect(document.body.innerHTML).not.toContain('media=');
    });

    it('closing the form while the film loads ends the load and fills nothing', async () => {
      mocks.meta.mockResolvedValue(filmMeta);
      let seen: AbortSignal | undefined;
      mocks.video.mockImplementation(
        (_src, _s, _b, signal) =>
          new Promise((_resolve, reject) => {
            seen = signal;
            signal?.addEventListener('abort', () =>
              reject(new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable)),
            );
          }),
      );
      const onCreated = await render({ file: film });
      await click('Create image from file', () => mocks.video.mock.calls.length === 1);
      await act(async () => {
        root?.unmount();
      });
      root = undefined;
      await turn();
      expect(seen?.aborted).toBe(true);
      // An aborted load is not tried again
      expect(mocks.mediaAddress).toHaveBeenCalledTimes(1);
      expect(onCreated).not.toHaveBeenCalled();
    });

    it('a local film is refused with its own text; no address is asked for', async () => {
      await render();
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      const chosen = new File([new Uint8Array([1])], 'clip.mp4', { type: 'video/mp4' });
      Object.defineProperty(input, 'files', { value: [chosen], configurable: true });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await turn();
      });
      await untilAlert(PREVIEW_MAKER_TEXT.localVideo);
      expect(mocks.mediaAddress).not.toHaveBeenCalled();
    });
  });

  it('a ZIP is refused with a clear message, nothing downloaded', async () => {
    mocks.meta.mockResolvedValue({ size: 10, httpMetadata: { contentType: 'application/zip' } });
    await render();
    await click('Create image from file');
    expect(alertText()).toBe(PREVIEW_MAKER_TEXT.unsupported);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  // a stored content type that is not text is no stored type
  // (the shared `storedContentTypeOf` guard, applied by `previewSourceKind`):
  // the key's extension decides, and no raw error text reaches the operator
  describe('a stored content type that is not text is no stored type', () => {
    const notText: [string, unknown][] = [
      ['a number', 42],
      ['an object', { type: 'image/png' }],
      ['a list', ['image/png']],
      ['a boolean', true],
      ['null', null],
    ];

    it.each(notText)('%s: a .png key is drawn as an image', async (_label, type) => {
      mocks.meta.mockResolvedValue({ size: 10, httpMetadata: { contentType: type } });
      await render();
      await click('Create image from file');
      await untilShown(() => madeImage() !== null || alertText() !== null);
      expect(alertText()).toBeNull();
      expect(mocks.image).toHaveBeenCalledTimes(1);
    });

    it.each(notText)('%s: a .mp4 key is a film, played, never downloaded', async (_l, type) => {
      mocks.meta.mockResolvedValue({ size: 10, httpMetadata: { contentType: type } });
      await render({ file: { bucket: 'assets', key: 'films/a.mp4' } });
      await click('Create image from file');
      await untilShown(() => madeImage() !== null || alertText() !== null);
      expect(alertText()).toBeNull();
      expect(mocks.video).toHaveBeenCalledTimes(1);
      expect(mocks.download).not.toHaveBeenCalled();
    });

    it.each(notText)('%s: a key of no drawable kind gets the fixed message', async (_l, type) => {
      mocks.meta.mockResolvedValue({ size: 10, httpMetadata: { contentType: type } });
      await render({ file: { bucket: 'assets', key: 'files/archive.zip' } });
      await click('Create image from file');
      await untilAlert(PREVIEW_MAKER_TEXT.unsupported);
      expect(mocks.download).not.toHaveBeenCalled();
    });
  });

  // a size that is not a finite, non-negative number cannot pass the
  // 250 MB check, so nothing is downloaded
  it.each([
    ['missing', undefined],
    ['null', null],
    ['an object', { bytes: 10 }],
    ['a string', '10'],
    ['not a number', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['negative', -1],
  ])('a stored size that is %s is refused before anything is opened', async (_label, size) => {
    mocks.meta.mockResolvedValue({ size, httpMetadata: { contentType: 'image/png' } });
    await render();
    await click('Create image from file');
    await untilAlert(PREVIEW_MAKER_TEXT.failed);
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.image).not.toHaveBeenCalled();
  });

  it('a stored size of 0 is a size: the file is drawn', async () => {
    mocks.meta.mockResolvedValue({ size: 0, httpMetadata: { contentType: 'image/png' } });
    await render();
    await click('Create image from file');
    await untilShown(() => madeImage() !== null || alertText() !== null);
    expect(alertText()).toBeNull();
    expect(mocks.image).toHaveBeenCalledTimes(1);
  });

  it('an image that cannot be made small enough is refused', async () => {
    mocks.jpeg.mockResolvedValue(null);
    await render();
    await click('Create image from file');
    expect(alertText()).toBe(PREVIEW_MAKER_TEXT.tooLargeImage);
  });

  // Each case from a fresh render, waiting on its exact text, so no case can
  // pass on the previous case's alert
  it.each([
    [
      'a maker error shows its fixed text',
      () =>
        mocks.image.mockRejectedValue(new PreviewMakerError(PREVIEW_MAKER_TEXT.imageUnreadable)),
      PREVIEW_MAKER_TEXT.imageUnreadable,
    ],
    [
      "a storage API error shows the API's message",
      () =>
        mocks.download.mockRejectedValue(
          new ApiError(404, 'Object not found: secret-folder/annual-report.png'),
        ),
      PREVIEW_MAKER_TEXT.missingFile,
    ],
    [
      'any other error is the fixed failure text, never its own',
      () => mocks.download.mockRejectedValue(new Error('internal detail')),
      PREVIEW_MAKER_TEXT.failed,
    ],
    [
      'a schema error from an unexpected metadata answer is the fixed failure text',
      () => mocks.meta.mockRejectedValue(new TypeError('Expected string, received number')),
      PREVIEW_MAKER_TEXT.failed,
    ],
    [
      'a thrown value that is not an error is the fixed failure text',
      () => mocks.meta.mockRejectedValue('not an error'),
      PREVIEW_MAKER_TEXT.failed,
    ],
  ])('a drawing or download failure: %s', async (_label, fail, shown) => {
    fail();
    await render();
    await click('Create image from file');
    await untilAlert(shown);
    expect(madeImage()).toBeNull();
  });

  it('a local image works without a route file; other local files are refused', async () => {
    await render({ file: null, routePath: '/files/*' });
    expect(button('Create image from file').disabled).toBe(true);
    const input = document.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('No file input');
    const choose = async (file: File) => {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };
    // A local PDF stays refused (only the route's own PDF is drawn)
    await choose(new File(['x'], 'notes.pdf', { type: 'application/pdf' }));
    expect(alertText()).toBe(PREVIEW_MAKER_TEXT.localPdf);
    // A local film has its own text too
    await choose(new File(['x'], 'clip.mp4', { type: 'video/mp4' }));
    expect(alertText()).toBe(PREVIEW_MAKER_TEXT.localVideo);
    await choose(new File(['x'], 'notes.txt', { type: 'text/plain' }));
    expect(alertText()).toBe(PREVIEW_MAKER_TEXT.unsupported);
    const huge = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(huge, 'size', { value: 300_000_000 });
    await choose(huge);
    expect(alertText()).toBe(PREVIEW_MAKER_TEXT.tooLargeSource);
    expect(mocks.image).not.toHaveBeenCalled();
    await choose(new File(['x'], 'card.png', { type: 'image/png' }));
    expect(mocks.image).toHaveBeenCalledWith(expect.any(File), '#FFFFFF', expect.any(AbortSignal));
    expect(loadPdfRenderer).not.toHaveBeenCalled();
    // No route file, so no default bucket: Upload stays disabled until one is chosen
    expect(button('Upload image').disabled).toBe(true);
    expect(document.body.textContent).toContain(PREVIEW_MAKER_TEXT.chooseBucket);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('offers every preview image bucket, and asks for one when the file bucket is none', async () => {
    const onCreated = await render({
      file: { bucket: 'bifrost-backups', key: 'cards/annual-report.png' },
    });
    await click('Create image from file');
    expect(bucketSelect().value).toBe('');
    expect([...bucketSelect().options].map(option => option.value)).toEqual([
      '',
      ...previewUploadBuckets(),
    ]);
    expect(previewUploadBuckets()).toEqual([...previewImageBuckets()]);
    await act(async () => {
      bucketSelect().value = 'files';
      bucketSelect().dispatchEvent(new Event('change', { bubbles: true }));
    });
    await clickUpload();
    expect(mocks.upload.mock.calls[0]?.[0]).toBe('files');
    expect(onCreated).toHaveBeenCalled();
  });

  it('a 409 at the hash key is the same image only when its size matches', async () => {
    mocks.upload.mockRejectedValueOnce(objectExists());
    const onCreated = await render();
    await click('Create image from file');
    mocks.meta.mockResolvedValueOnce({ size: jpeg.size });
    await clickUpload();
    await untilShown(() => onCreated.mock.calls.length > 0);
    const [readBucket, readKey] = mocks.meta.mock.calls.at(-1) ?? [];
    expect(readBucket).toBe('assets');
    expect(readKey).toMatch(/^previews\//);
    expect(onCreated).toHaveBeenCalledWith('assets', expect.stringMatching(/^previews\//));
  });

  it('a 409 at the hash key with another size is a conflict, and the image is kept', async () => {
    mocks.upload.mockRejectedValueOnce(objectExists());
    const onCreated = await render();
    await click('Create image from file');
    mocks.meta.mockResolvedValueOnce({ size: jpeg.size + 1 });
    await clickUpload();
    await untilAlert(PREVIEW_MAKER_TEXT.conflict);
    expect(onCreated).not.toHaveBeenCalled();
    expect(madeImage()).toBe('blob:made');
    // The size check itself failing is shown too, by the storage API's message
    mocks.upload.mockRejectedValueOnce(objectExists());
    mocks.meta.mockRejectedValueOnce(new ApiError(500, 'Meta failed for previews/x.jpg'));
    await clickUpload();
    await untilAlert(PREVIEW_MAKER_TEXT.failed);
  });

  it('an upload refused offline says so, and the image is kept (v1.51.7)', async () => {
    mocks.upload.mockRejectedValueOnce(new OfflineWriteError());
    const onCreated = await render();
    await click('Create image from file');
    await clickUpload();
    await untilAlert(PREVIEW_MAKER_TEXT.offline);
    expect(onCreated).not.toHaveBeenCalled();
    expect(madeImage()).toBe('blob:made');
  });

  it('a 409 without the object-exists code is never taken for the same image', async () => {
    mocks.upload.mockRejectedValueOnce(new ApiError(409, 'conflict on previews/x.jpg'));
    const onCreated = await render();
    await click('Create image from file');
    mocks.meta.mockResolvedValueOnce({ size: jpeg.size });
    const metaCalls = mocks.meta.mock.calls.length;
    await clickUpload();
    await untilAlert(PREVIEW_MAKER_TEXT.failed);
    expect(onCreated).not.toHaveBeenCalled();
    expect(mocks.meta.mock.calls.length).toBe(metaCalls);
  });

  it('a refused replacement of a route preview image is never taken for the same image', async () => {
    // v1.48.0: the 409 for an object a route shows as its
    // preview image. Even with a stored object of the very same byte length,
    // it is shown with the server's message, and nothing is filled in
    const message = 'This object is the link-preview image of a route, so it cannot be replaced.';
    mocks.upload.mockRejectedValueOnce(
      new ApiError(409, message, undefined, { code: 'STORE_PREVIEW_IMAGE_IN_USE' }),
    );
    const onCreated = await render();
    await click('Create image from file');
    mocks.meta.mockResolvedValueOnce({ size: jpeg.size });
    const metaCalls = mocks.meta.mock.calls.length;
    await clickUpload();
    // A fixed text, never the server's message
    await untilAlert(PREVIEW_MAKER_TEXT.imageInUse);
    expect(onCreated).not.toHaveBeenCalled();
    // The stored object's size was never consulted for it
    expect(mocks.meta.mock.calls.length).toBe(metaCalls);
    expect(madeImage()).toBe('blob:made');
  });

  it('a failed upload keeps the made image so the operator can retry', async () => {
    mocks.upload.mockRejectedValueOnce(new ApiError(400, 'Invalid key: previews/x.jpg'));
    const onCreated = await render();
    await click('Create image from file');
    await clickUpload();
    await untilAlert(PREVIEW_MAKER_TEXT.refusedKey);
    expect(madeImage()).not.toBeNull();
    await clickUpload();
    await untilShown(() => onCreated.mock.calls.length > 0);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('passes on a warning about the note of the stored image', async () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue(1);
    const noteWarning = 'The file was stored. It may show the note of an earlier file: check it.';
    mocks.upload.mockImplementationOnce(async (_bucket, _file, key) => ({ key, noteWarning }));
    const onCreated = await render();
    await click('Create image from file');
    await clickUpload();
    await untilShown(() => onCreated.mock.calls.length > 0);
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      noteWarning,
      expect.objectContaining({ duration: Number.POSITIVE_INFINITY }),
    );
    warning.mockRestore();
  });

  // the answer must name the key asked for; another key, or a
  // success with no stored object, fills nothing, keeps the image, and shows
  // its own text; an upload again recovers
  it.each([
    ['a number key', () => mocks.upload.mockResolvedValueOnce({ key: 42 })],
    ['no key', () => mocks.upload.mockResolvedValueOnce({})],
    ['an empty key', () => mocks.upload.mockResolvedValueOnce({ key: '' })],
    ['another key', () => mocks.upload.mockResolvedValueOnce({ key: 'previews/other.jpg' })],
    ['no answer', () => mocks.upload.mockResolvedValueOnce(null)],
    [
      'a success with no stored object',
      () => mocks.upload.mockRejectedValueOnce(new MalformedAnswerError()),
    ],
  ])('an upload answer with %s fills nothing and keeps the image', async (_label, answer) => {
    answer();
    const onCreated = await render();
    await click('Create image from file');
    await untilShown(() => madeImage() !== null);
    await clickUpload();
    await untilAlert(PREVIEW_MAKER_TEXT.uploadAnswerUnreadable);
    expect(onCreated).not.toHaveBeenCalled();
    expect(madeImage()).toBe('blob:made');
    // Uploading again, with an answer naming the key, fills the form
    await clickUpload();
    await untilShown(
      () => document.body.textContent?.includes('Save the route to use it') ?? false,
    );
    const [, , requested] = mocks.upload.mock.calls.at(-1) ?? [];
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('assets', requested);
    expect(alertText()).toBeNull();
  });

  it.each(['too-large', 'wrong-length'] as const)(
    'a download the client stops (%s) is a changed file: its limit is the stored size',
    async reason => {
      // The client counts the streamed bytes (api-client.upload.test.ts covers
      // it) against the limit the maker gives, the stored size (v1.51.2): a
      // body past it, or not of its own stated length, is not the file the
      // details described
      mocks.download.mockRejectedValue(new DownloadStoppedError(reason));
      await render();
      await click('Create image from file');
      await untilAlert(PREVIEW_MAKER_TEXT.sourceChanged);
      expect(mocks.image).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['shorter', 999],
    ['longer', 1001],
  ])('a download %s than the stored size is a changed file, never drawn', async (_label, bytes) => {
    // A body with no stated length, or one under a content coding, is
    // counted only: the maker holds the bytes to the stored size (v1.51.2)
    mocks.download.mockImplementation(downloadAs(new Blob([new Uint8Array(bytes)])));
    await render();
    await click('Create image from file');
    await untilAlert(PREVIEW_MAKER_TEXT.sourceChanged);
    expect(mocks.image).not.toHaveBeenCalled();
  });

  it.each([
    ['a partial answer (206)', 206, { ETag: '"e1"' }],
    ['another success (203)', 203, { ETag: '"e1"' }],
    ['an answer without the stored entity tag', 200, { 'Content-Length': '1000' }],
  ])('%s is a changed file, never read', async (_label, status, headers) => {
    answerStatus = status;
    answerHeaders = new Headers(headers);
    await render();
    await click('Create image from file');
    await untilAlert(PREVIEW_MAKER_TEXT.sourceChanged);
    expect(mocks.image).not.toHaveBeenCalled();
  });

  it('an answer under a content coding is read: its stated length is the coded one', async () => {
    answerHeaders = new Headers({
      'Content-Encoding': 'gzip',
      'Content-Length': '400',
      'Content-Type': 'image/png',
      ETag: '"e1"',
    });
    await render();
    await click('Create image from file');
    await untilShown(() => madeImage() !== null || alertText() !== null);
    expect(alertText()).toBeNull();
    expect(mocks.image).toHaveBeenCalledTimes(1);
  });

  // the object may change between the details and the download
  it.each([
    [
      'swapped for a film',
      { 'Content-Type': 'video/mp4', 'Content-Length': '1000' },
      PREVIEW_MAKER_TEXT.sourceChanged,
    ],
    [
      'grown past the limit',
      { 'Content-Type': 'image/png', 'Content-Length': '300000000' },
      PREVIEW_MAKER_TEXT.tooLargeSource,
    ],
    [
      'of another length',
      { 'Content-Type': 'image/png', 'Content-Length': '999' },
      PREVIEW_MAKER_TEXT.sourceChanged,
    ],
    [
      'with a malformed length',
      { 'Content-Type': 'image/png', 'Content-Length': '1e3' },
      PREVIEW_MAKER_TEXT.sourceChanged,
    ],
    [
      'with another entity tag',
      { 'Content-Type': 'image/png', 'Content-Length': '1000', ETag: '"e2"' },
      PREVIEW_MAKER_TEXT.sourceChanged,
    ],
    [
      'swapped for a PDF',
      { 'Content-Type': 'application/pdf', 'Content-Length': '1000' },
      PREVIEW_MAKER_TEXT.sourceChanged,
    ],
  ])('an object %s between the two reads is never read', async (_label, headers, shown) => {
    answerHeaders = new Headers(headers);
    await render();
    await click('Create image from file');
    await untilAlert(shown);
    expect(mocks.image).not.toHaveBeenCalled();
  });

  it('the same object, its entity tag quoted or weak, is read', async () => {
    answerHeaders = new Headers({
      'Content-Type': 'image/png',
      'Content-Length': '1000',
      ETag: 'W/"e1"',
    });
    await render();
    await click('Create image from file');
    await untilShown(() => madeImage() !== null || alertText() !== null);
    expect(alertText()).toBeNull();
    expect(mocks.image).toHaveBeenCalledTimes(1);
  });

  it('closing the form ends an image still being drawn, and fills nothing', async () => {
    let seen: AbortSignal | undefined;
    mocks.image.mockImplementation(
      (_blob, _background, signal) =>
        new Promise((_resolve, reject) => {
          seen = signal;
          signal?.addEventListener('abort', () =>
            reject(new PreviewMakerError(PREVIEW_MAKER_TEXT.imageUnreadable)),
          );
        }),
    );
    const onCreated = await render();
    await click('Create image from file', () => mocks.image.mock.calls.length === 1);
    expect(seen?.aborted).toBe(false);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    await turn();
    expect(seen?.aborted).toBe(true);
    expect(mocks.jpeg).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('closing the form aborts the details read and the download', async () => {
    let signal: AbortSignal | undefined;
    mocks.download.mockImplementation(
      (_bucket, _key, options) =>
        new Promise((_resolve, reject) => {
          signal = options?.signal;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const onCreated = await render();
    await click('Create image from file', () => mocks.download.mock.calls.length > 0);
    expect(signal?.aborted).toBe(false);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    expect(signal?.aborted).toBe(true);
    expect(mocks.image).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('closing the form aborts a details read still in flight', async () => {
    let signal: AbortSignal | undefined;
    mocks.meta.mockImplementationOnce(
      (_bucket, _key, received) =>
        new Promise((_resolve, reject) => {
          signal = received;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    await render();
    await click('Create image from file', () => signal !== undefined);
    expect(signal?.aborted).toBe(false);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    expect(signal?.aborted).toBe(true);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('a stored image is in the Storage lists at once: an upload and a reused image refresh them', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const onCreated = await render();
    await click('Create image from file');
    await clickUpload();
    await untilShown(() => onCreated.mock.calls.length === 1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['storage'] });
    invalidate.mockClear();
    // The 409 same-image reuse refreshes them too
    await click('Create image from file');
    mocks.upload.mockRejectedValueOnce(objectExists());
    mocks.meta.mockResolvedValueOnce({ size: jpeg.size });
    await clickUpload();
    await untilShown(() => onCreated.mock.calls.length === 2);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['storage'] });
  });

  it('a failed upload refreshes nothing', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    mocks.upload.mockRejectedValueOnce(new ApiError(400, 'Invalid key'));
    await render();
    await click('Create image from file');
    await clickUpload();
    await untilAlert(PREVIEW_MAKER_TEXT.refusedKey);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each([
    [404, undefined, 'missingFile'],
    [400, undefined, 'failed'],
    [403, undefined, 'failed'],
    [500, undefined, 'failed'],
    [502, 'EDGE_BLOCKED', 'failed'],
  ] as const)(
    'a refused source read %i %s shows a fixed text, never a planted key from its message',
    async (status, code, text) => {
      const planted = 'files/private-folder/planted-key.png';
      mocks.download.mockRejectedValue(
        new ApiError(status, `Refused: ${planted}`, undefined, code ? { code } : {}),
      );
      await render();
      await click('Create image from file');
      await untilAlert(PREVIEW_MAKER_TEXT[text]);
      expect(document.body.textContent).not.toContain(planted);
    },
  );

  it('a refused details read is the source too: a 404 is the missing file', async () => {
    mocks.meta.mockRejectedValue(new ApiError(404, 'Object not found: secret/planted.png'));
    await render();
    await click('Create image from file');
    await untilAlert(PREVIEW_MAKER_TEXT.missingFile);
    expect(document.body.textContent).not.toContain('planted');
  });

  it.each([
    [403, undefined, 'notAllowed'],
    [404, undefined, 'notAllowed'],
    [400, undefined, 'refusedKey'],
    [413, undefined, 'refusedKey'],
    [415, undefined, 'refusedKey'],
    [409, 'STORE_PREVIEW_IMAGE_IN_USE', 'imageInUse'],
    [500, undefined, 'failed'],
  ] as const)(
    'a refused upload %i %s shows its fixed text, never a planted key',
    async (status, code, text) => {
      const planted = 'previews/planted-key.jpg';
      mocks.upload.mockRejectedValueOnce(
        new ApiError(status, `Refused: ${planted}`, undefined, code ? { code } : {}),
      );
      await render();
      await click('Create image from file');
      await clickUpload();
      await untilAlert(PREVIEW_MAKER_TEXT[text]);
      expect(document.body.textContent).not.toContain(planted);
    },
  );

  it('a refused read-back after the 409 is the generic text, whatever its status', async () => {
    mocks.upload.mockRejectedValueOnce(objectExists());
    await render();
    await click('Create image from file');
    mocks.meta.mockRejectedValueOnce(new ApiError(404, 'gone: previews/x.jpg'));
    await clickUpload();
    await untilAlert(PREVIEW_MAKER_TEXT.failed);
    // Not the upload's 404 text, nor the source's
    expect(alertText()).not.toBe(PREVIEW_MAKER_TEXT.notAllowed);
    expect(alertText()).not.toBe(PREVIEW_MAKER_TEXT.missingFile);
  });

  it("with no file the button's hint says why: no target, or one the API would not read", async () => {
    await render({ file: null });
    expect(hoverText('Create image from file')).toBe(PREVIEW_MAKER_TEXT.targetFirst);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    await render({ file: null, targetUnreadable: true });
    expect(hoverText('Create image from file')).toBe(PREVIEW_MAKER_TEXT.targetUnreadable);
    expect(button('Create image from file').disabled).toBe(true);
    expect(button('Use a local image').disabled).toBe(false);
  });

  it('a drawing that finishes after the form closed is dropped: nothing filled, no blob URL', async () => {
    let finishDraw: (value: unknown) => void = noop;
    mocks.image.mockImplementation(
      () =>
        new Promise(resolve => {
          finishDraw = resolve;
        }),
    );
    const onCreated = await render();
    await click('Create image from file', () => mocks.image.mock.calls.length > 0);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    vi.mocked(URL.createObjectURL).mockClear();
    finishDraw(canvas);
    await turn();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(mocks.jpeg).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('an upload in flight is aborted when the form closes, and a late answer fills nothing', async () => {
    let finishUpload: (value: { key: string }) => void = noop;
    let signal: AbortSignal | undefined;
    mocks.upload.mockImplementation(
      (_bucket, _file, _key, options) =>
        new Promise(resolve => {
          signal = options?.signal;
          finishUpload = resolve;
        }),
    );
    const onCreated = await render();
    await click('Create image from file');
    await clickUpload();
    expect(signal?.aborted).toBe(false);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    // the request itself is ended
    expect(signal?.aborted).toBe(true);
    finishUpload({ key: 'previews/annual-report-0000000000000000.jpg' });
    await turn();
    expect(onCreated).not.toHaveBeenCalled();
  });

  describe('retries and time limits', () => {
    it('the local file input is cleared after each choice, so the same file can be chosen again', async () => {
      mocks.jpeg.mockResolvedValueOnce(null);
      await render({ file: null });
      const card = new File(['x'], 'card.png', { type: 'image/png' });
      const input = await chooseLocal(card);
      expect(input.value).toBe('');
      expect(alertText()).toBe(PREVIEW_MAKER_TEXT.tooLargeImage);
      await chooseLocal(card);
      expect(mocks.image).toHaveBeenCalledTimes(2);
      expect(madeImage()).toBe('blob:made');
    });

    it('reports an upload in flight, and its end', async () => {
      let finishUpload: (value: { key: string }) => void = noop;
      mocks.upload.mockImplementation(
        () =>
          new Promise(resolve => {
            finishUpload = resolve;
          }),
      );
      const onUploadingChange = vi.fn<(uploading: boolean) => void>();
      await render({ onUploadingChange });
      await click('Create image from file');
      expect(onUploadingChange).not.toHaveBeenCalled();
      await clickUpload();
      expect(onUploadingChange).toHaveBeenLastCalledWith(true);
      await act(async () => {
        finishUpload({ key: 'previews/annual-report-0000000000000000.jpg' });
        await turn();
      });
      expect(onUploadingChange).toHaveBeenLastCalledWith(false);
      expect(onUploadingChange).toHaveBeenCalledTimes(2);
    });

    describe('a route file read that stops answering', () => {
      it('the details read is given up after 30 seconds, its request aborted', async () => {
        const signals: (AbortSignal | undefined)[] = [];
        mocks.meta.mockImplementationOnce((_bucket, _key, signal) => hangs(signals)(signal));
        await render();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await click('Create image from file', () => signals.length === 1);
        await pass(PREVIEW_SOURCE_DETAILS_TIMEOUT_MS - 1);
        expect(alertText()).toBeNull();
        expect(button('Create image from file').disabled).toBe(true);
        await pass(1);
        expect(alertText()).toBe(PREVIEW_MAKER_TEXT.sourceTimedOut);
        expect(signals[0]?.aborted).toBe(true);
        expect(mocks.download).not.toHaveBeenCalled();
        expect(button('Create image from file').disabled).toBe(false);
        expect(button('Use a local image').disabled).toBe(false);
      });

      it('the download is given up after 300 seconds, body included, its request aborted', async () => {
        const signals: (AbortSignal | undefined)[] = [];
        mocks.download.mockImplementationOnce((_bucket, _key, options) =>
          hangs(signals)(options?.signal),
        );
        await render();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await click('Create image from file', () => signals.length === 1);
        // The details read's own deadline was cleared when it answered
        await pass(PREVIEW_SOURCE_DOWNLOAD_TIMEOUT_MS - 1);
        expect(alertText()).toBeNull();
        expect(signals[0]?.aborted).toBe(false);
        await pass(1);
        expect(alertText()).toBe(PREVIEW_MAKER_TEXT.sourceTimedOut);
        expect(signals[0]?.aborted).toBe(true);
        expect(mocks.image).not.toHaveBeenCalled();
        expect(button('Create image from file').disabled).toBe(false);
      });

      it("a film's address request is given up after 30 seconds too, its request aborted", async () => {
        mocks.meta.mockResolvedValue({ size: 10, httpMetadata: { contentType: 'video/mp4' } });
        const signals: (AbortSignal | undefined)[] = [];
        mocks.mediaAddress.mockImplementationOnce((_bucket, _key, signal) =>
          hangs(signals)(signal),
        );
        await render({ file: { bucket: 'assets', key: 'films/a.mp4' } });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await click('Create image from file', () => signals.length === 1);
        await pass(PREVIEW_SOURCE_DETAILS_TIMEOUT_MS - 1);
        expect(alertText()).toBeNull();
        await pass(1);
        expect(alertText()).toBe(PREVIEW_MAKER_TEXT.sourceTimedOut);
        expect(signals[0]?.aborted).toBe(true);
        expect(mocks.video).not.toHaveBeenCalled();
      });

      it('a request that ignores its signal is still given up at the deadline', async () => {
        mocks.meta.mockImplementationOnce(() => new Promise(() => {}));
        await render();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await click('Create image from file', () => mocks.meta.mock.calls.length === 1);
        await pass(PREVIEW_SOURCE_DETAILS_TIMEOUT_MS);
        expect(alertText()).toBe(PREVIEW_MAKER_TEXT.sourceTimedOut);
      });
    });

    describe('an upload that never settles', () => {
      // Only the timers are faked: the image hash still resolves on its own
      // task, which clickUpload waits for in real task turns; these
      // turns let the state a passed limit sets settle

      it('is given up after the limit: the message, Save released, the image kept for a retry', async () => {
        mocks.upload.mockImplementationOnce(() => new Promise(() => {}));
        const onUploadingChange = vi.fn<(uploading: boolean) => void>();
        const onCreated = await render({ onUploadingChange });
        await click('Create image from file');
        await startUpload();
        expect(onUploadingChange).toHaveBeenLastCalledWith(true);
        expect(button('Uploading…')).toBeTruthy();
        await pass(PREVIEW_UPLOAD_TIMEOUT_MS - 1);
        expect(onUploadingChange).toHaveBeenLastCalledWith(true);
        expect(alertText()).toBeNull();
        await pass(1);
        expect(alertText()).toBe(PREVIEW_MAKER_TEXT.uploadTimedOut);
        expect(onUploadingChange).toHaveBeenLastCalledWith(false);
        expect(madeImage()).toBe('blob:made');
        expect(button('Upload image').disabled).toBe(false);
        // A retry uploads the kept image
        await clickUpload();
        expect(mocks.upload).toHaveBeenCalledTimes(2);
        expect(onCreated).toHaveBeenCalledTimes(1);
        expect(document.body.textContent).toContain('Save the route to use it');
      });

      it('a late answer to the abandoned upload fills nothing', async () => {
        let finishUpload: (value: { key: string }) => void = noop;
        mocks.upload.mockImplementationOnce(
          () =>
            new Promise(resolve => {
              finishUpload = resolve;
            }),
        );
        const onCreated = await render();
        await click('Create image from file');
        await startUpload();
        await pass(PREVIEW_UPLOAD_TIMEOUT_MS);
        expect(alertText()).toBe(PREVIEW_MAKER_TEXT.uploadTimedOut);
        await act(async () => {
          finishUpload({ key: 'previews/annual-report-0000000000000000.jpg' });
          await turns();
        });
        expect(onCreated).not.toHaveBeenCalled();
        expect(alertText()).toBe(PREVIEW_MAKER_TEXT.uploadTimedOut);
        expect(document.body.textContent).not.toContain('Save the route to use it');
      });

      it('a form closed while the upload is pending reports nothing when the limit passes', async () => {
        mocks.upload.mockImplementationOnce(() => new Promise(() => {}));
        const onUploadingChange = vi.fn<(uploading: boolean) => void>();
        await render({ onUploadingChange });
        await click('Create image from file');
        await startUpload();
        await act(async () => {
          root?.unmount();
        });
        root = undefined;
        expect(onUploadingChange).toHaveBeenLastCalledWith(false);
        const calls = onUploadingChange.mock.calls.length;
        await pass(PREVIEW_UPLOAD_TIMEOUT_MS);
        expect(onUploadingChange).toHaveBeenCalledTimes(calls);
      });

      it('an upload that finishes before the limit clears its timer', async () => {
        const onCreated = await render();
        await click('Create image from file');
        await startUpload();
        expect(onCreated).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        await pass(PREVIEW_UPLOAD_TIMEOUT_MS);
        expect(alertText()).toBeNull();
        expect(document.body.textContent).toContain('Save the route to use it');
      });
    });

    it('an upload in flight when the form closes is reported over', async () => {
      mocks.upload.mockImplementation(() => new Promise(() => {}));
      const onUploadingChange = vi.fn<(uploading: boolean) => void>();
      await render({ onUploadingChange });
      await click('Create image from file');
      await clickUpload();
      expect(onUploadingChange).toHaveBeenLastCalledWith(true);
      await act(async () => {
        root?.unmount();
      });
      root = undefined;
      expect(onUploadingChange).toHaveBeenLastCalledWith(false);
    });
  });
});
