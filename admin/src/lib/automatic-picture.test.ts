// @vitest-environment happy-dom

/**
 * Making, storing and saving with the picture of a link's file. The drawing
 * itself is stubbed: happy-dom has no canvas or decoder.
 */

import { automaticPictureKey } from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api-error';
import {
  AUTOMATIC_PDF_MAX_BYTES,
  AUTOMATIC_PICTURE_TIMEOUT_MS,
  makeAutomaticPicture,
  PICTURE_STORE_LIMIT_MS,
  removeUnusedPicture,
  type StoredPicture,
  storeAutomaticPicture,
  writeWithPicture,
} from './automatic-picture';
import { previewBackgroundFor, PREVIEW_MAKER_TEXT as TEXT } from './preview-image';
import type * as SourceModule from './preview-image-source';

const mocks = vi.hoisted(() => ({
  details: vi.fn<(...args: unknown[]) => unknown>(),
  upload: vi.fn<(...args: unknown[]) => unknown>(),
  remove: vi.fn<(...args: unknown[]) => unknown>(),
  film: vi.fn<(...args: unknown[]) => unknown>(),
  pdf: vi.fn<(...args: unknown[]) => unknown>(),
  file: vi.fn<(...args: unknown[]) => unknown>(),
  jpeg: vi.fn<(...args: unknown[]) => unknown>(),
  blank: vi.fn<(...args: unknown[]) => unknown>(),
  supported: true,
}));
vi.mock('@/lib/api-client', () => ({
  api: {
    storage: {
      uploadObject: mocks.upload,
      deleteObject: mocks.remove,
    },
  },
}));
vi.mock('@/lib/preview-image-source', async original => ({
  ...(await original<typeof SourceModule>()),
  readFileDetails: mocks.details,
  downloadFile: mocks.file,
  filmFileFrame: mocks.film,
  pdfFileCanvas: mocks.pdf,
}));
vi.mock('@/lib/preview-image-canvas', () => ({
  isBlankCanvas: mocks.blank,
  previewJpeg: mocks.jpeg,
}));
vi.mock('@/lib/preview-image-pdf-loader', () => ({ pdfRendererSupported: () => mocks.supported }));

const PDF = { bucket: 'files', key: 'docs/a.pdf' };
const FILM = { bucket: 'files', key: 'films/a.mp4' };
const details = (contentType = 'application/pdf', size = 1000, etag = 'e1') => ({
  size,
  etag,
  httpMetadata: { contentType },
});
const IMAGE = new Blob(['jpeg']);
const make = (file = PDF, host = 'example.com', signal = new AbortController().signal) =>
  makeAutomaticPicture(file, host, signal);
const refusal = (status: number, code?: string, message = 'refused') =>
  new ApiError(status, message, undefined, code ? { code } : {});

beforeEach(() => {
  mocks.supported = true;
  mocks.details.mockResolvedValue(details());
  mocks.file.mockResolvedValue(new Blob(['%PDF']));
  mocks.pdf.mockResolvedValue('page');
  mocks.film.mockResolvedValue({ canvas: 'frame' });
  mocks.blank.mockReturnValue(false);
  mocks.jpeg.mockResolvedValue({ blob: IMAGE, quality: 0.9 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('making one', () => {
  it('draws the first page on the background of the domain, under the name of the file and image', async () => {
    const background = previewBackgroundFor('example.com');
    expect(await make()).toEqual({
      of: 'docs/a.pdf',
      bucket: 'files',
      key: await automaticPictureKey('e1', background, await IMAGE.arrayBuffer()),
      image: IMAGE,
    });
    expect(mocks.pdf).toHaveBeenCalledWith(expect.any(Blob), background, expect.any(AbortSignal));
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('another image of the same file has another name', async () => {
    const first = await make();
    mocks.jpeg.mockResolvedValue({ blob: new Blob(['jpeh']), quality: 0.9 });
    expect((await make()).key).not.toBe(first.key);
  });

  it('takes the first moment of a film that shows something', async () => {
    mocks.details.mockResolvedValue(details('video/mp4'));
    mocks.blank.mockReturnValueOnce(true);
    expect(await make(FILM)).toMatchObject({ image: IMAGE });
    expect(mocks.film).toHaveBeenCalledTimes(2);
    mocks.blank.mockReturnValue(true);
    await expect(make(FILM)).rejects.toThrow(TEXT.filmBlank);
    const moments = mocks.film.mock.calls
      .slice(2)
      .map(([, moment]) => moment as (n: number) => number);
    expect(moments.map(moment => [moment(100), moment(8), moment(0)])).toEqual([
      [3, 0.8, 1],
      [25, 2, 5],
      [50, 4, 10],
    ]);
  });

  it('gives a film that was replaced while it was read no picture', async () => {
    mocks.details.mockResolvedValueOnce(details('video/mp4'));
    mocks.details.mockResolvedValueOnce(details('video/mp4', 1000, 'e2'));
    await expect(make(FILM)).rejects.toThrow(TEXT.sourceChanged);
  });

  it.each<[string, () => void, string]>([
    ['an empty first page', () => mocks.blank.mockReturnValue(true), TEXT.pageBlank],
    [
      'a large PDF',
      () =>
        mocks.details.mockResolvedValue(details('application/pdf', AUTOMATIC_PDF_MAX_BYTES + 1)),
      TEXT.pdfTooLargeByItself,
    ],
    [
      'a film too large to open',
      () => mocks.details.mockResolvedValue(details('video/mp4', 1e12)),
      TEXT.tooLargeSource,
    ],
    ['an image', () => mocks.details.mockResolvedValue(details('image/png')), TEXT.unsupported],
    ['no ETag', () => mocks.details.mockResolvedValue(details(undefined, 1, '')), TEXT.failed],
    ['an old browser', () => void (mocks.supported = false), TEXT.pdfUnsupportedBrowser],
    [
      'a picture that stays too heavy',
      () => mocks.jpeg.mockResolvedValue(null),
      TEXT.tooLargeImage,
    ],
    ['any other failure', () => mocks.pdf.mockRejectedValue(new Error('secret')), TEXT.failed],
    ['a refusal', () => mocks.details.mockRejectedValue(refusal(404)), TEXT.missingFile],
  ])('says why there is none: %s', async (_label, arrange, text) => {
    arrange();
    await expect(make()).rejects.toThrow(text);
  });

  it('gives up after its limit, and ends what it started', async () => {
    vi.useFakeTimers();
    let ended: AbortSignal | undefined;
    mocks.details.mockImplementation((...args) => {
      ended = args[1] as AbortSignal;
      return new Promise(() => {});
    });
    const failed = make().catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(AUTOMATIC_PICTURE_TIMEOUT_MS);
    expect(await failed).toBe(TEXT.pictureTimedOut);
    expect(ended?.aborted).toBe(true);
  });
});

describe('storing one', () => {
  const picture = {
    of: 'docs/a.pdf',
    bucket: 'files',
    key: 'previews/auto/v2-0-f-0.jpg',
    image: IMAGE,
  };
  const store = () => storeAutomaticPicture(picture, new AbortController().signal);

  const place = { bucket: 'files', key: picture.key };

  it('uploads it as the picture of its file, never over another', async () => {
    mocks.upload.mockResolvedValueOnce({ key: picture.key, version: 'v1' });
    expect(await store()).toEqual({ ...place, version: 'v1' });
    const [bucket, file, key, options] = mocks.upload.mock.calls[0] ?? [];
    expect([bucket, (file as File).type, key]).toEqual(['files', 'image/jpeg', picture.key]);
    expect(options).toMatchObject({ pictureOf: 'docs/a.pdf' });
    expect(options).not.toHaveProperty('overwrite');
  });

  it('one that is there already is the same image, and not of this save', async () => {
    mocks.upload.mockRejectedValue(refusal(409, 'STORE_OBJECT_EXISTS'));
    expect(await store()).toEqual(place);
  });

  it('a refusal, a broken line or another key is no picture, and no error', async () => {
    mocks.upload.mockRejectedValueOnce(refusal(409, 'STORE_OBJECT_CHANGED'));
    mocks.upload.mockRejectedValueOnce(new TypeError('offline'));
    mocks.upload.mockResolvedValueOnce({ key: 'other.jpg' });
    expect([await store(), await store(), await store()]).toEqual([null, null, null]);
  });

  it('only what this save stored is removed again; a refusal is no error', async () => {
    mocks.remove.mockRejectedValueOnce(refusal(409));
    removeUnusedPicture(place);
    removeUnusedPicture({ ...place, version: 'v1' });
    await Promise.resolve();
    expect(mocks.remove.mock.calls).toEqual([['files', picture.key, 'v1']]);
  });

  it('keeps a save waiting for the limit and no longer', async () => {
    vi.useFakeTimers();
    mocks.upload.mockImplementation(() => new Promise(() => {}));
    let answer: StoredPicture | null | undefined;
    void store().then(stored => (answer = stored));
    await vi.advanceTimersByTimeAsync(PICTURE_STORE_LIMIT_MS - 1);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
    expect(
      (mocks.upload.mock.calls[0]?.[3] as { signal: AbortSignal } | undefined)?.signal.aborted,
    ).toBe(true);
  });
});

const isOther = (error: unknown) => (error as Error).message === 'credential';

describe('saving with one', () => {
  const KEY = 'previews/auto/v2-0123456789abcdef-fafafa-0123456789abcdef.jpg';
  const data = { target: 'a.pdf', previewImageBucket: 'files', previewImageKey: KEY } as const;
  const save = (write: (sent: object) => Promise<string>, sent: object = data) => {
    const onWithout = vi.fn<() => void>();
    return { result: writeWithPicture(sent, write, { isOther, onWithout }), onWithout };
  };

  it('a write refused with it is made once more without it, and says so', async () => {
    const write = vi
      .fn<(sent: object) => Promise<string>>()
      .mockRejectedValueOnce(refusal(400))
      .mockResolvedValueOnce('saved');
    const { result, onWithout } = save(write);
    expect(await result).toBe('saved');
    expect(write.mock.calls).toEqual([
      [data],
      [{ target: 'a.pdf', previewImageBucket: '', previewImageKey: '' }],
    ]);
    expect(onWithout).toHaveBeenCalledTimes(1);
  });

  it('a refusal for another reason comes back as it was', async () => {
    const write = vi
      .fn<(sent: object) => Promise<string>>()
      .mockRejectedValue(refusal(400, undefined, 'address taken'));
    const { result, onWithout } = save(write);
    await expect(result).rejects.toThrow('address taken');
    expect(onWithout).not.toHaveBeenCalled();
  });

  it.each<[string, unknown, object]>([
    ['an answer that may hide a stored link', refusal(500), data],
    ['no answer', new TypeError('offline'), data],
    ['a refusal that is not the picture’s', refusal(400, undefined, 'credential'), data],
    ['a link without one', refusal(400), { target: 'a.pdf' }],
    ['an image somebody chose', refusal(400), { ...data, previewImageKey: 'previews/a.jpg' }],
  ])('is written once: %s', async (_label, error, sent) => {
    const write = vi.fn<(sent: object) => Promise<string>>().mockRejectedValue(error);
    await expect(save(write, sent).result).rejects.toBe(error);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
