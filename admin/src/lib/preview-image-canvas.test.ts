// @vitest-environment happy-dom

/**
 * The canvas half of making a preview image (v1.49.0). happy-dom has no
 * canvas, decoder or media pipeline, so the 2D context, `toBlob`, the image
 * and video elements' sizes and events are stubbed; what is checked is the
 * drawing contract: background first, the source letterboxed, the chosen
 * moment, failures refused, every blob URL released, and a film's element
 * emptied (source removed, reloaded) on every exit.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewMakerError, PREVIEW_MAKER_TEXT as TEXT } from './preview-image';
import {
  canvasToJpeg,
  imagePreviewCanvas,
  isBlankCanvas,
  paintPreviewCanvas,
  previewJpeg,
  videoPreviewCanvas,
} from './preview-image-canvas';

let context: {
  fillStyle: string;
  fillRect: ReturnType<typeof vi.fn>;
  drawImage: ReturnType<typeof vi.fn>;
};
let images: HTMLImageElement[];

beforeEach(() => {
  context = {
    fillStyle: '',
    fillRect: vi.fn<(...args: number[]) => void>(),
    drawImage: vi.fn<(...args: unknown[]) => void>(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  images = [];
  vi.stubGlobal('Image', function StubImage() {
    const image = document.createElement('img');
    images.push(image);
    return image;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function sized(element: HTMLElement, sizes: Record<string, number>) {
  for (const [name, value] of Object.entries(sizes)) {
    Object.defineProperty(element, name, { configurable: true, get: () => value });
  }
}

describe('paintPreviewCanvas', () => {
  it('fills the brand background, then draws the source letterboxed', () => {
    const source = document.createElement('canvas');
    const canvas = paintPreviewCanvas({ source, width: 1920, height: 1080 }, '#FFFFFF');
    expect([canvas.width, canvas.height]).toEqual([1200, 630]);
    expect(context.fillStyle).toBe('#FFFFFF');
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 1200, 630);
    expect(context.drawImage).toHaveBeenCalledWith(source, 40, 0, 1120, 630);
  });

  it('refuses a source with no picture, and a browser with no 2D canvas', () => {
    const source = document.createElement('canvas');
    // Maker errors with their fixed texts
    const noPicture = () => paintPreviewCanvas({ source, width: 0, height: 0 }, '#fff');
    expect(noPicture).toThrow(PreviewMakerError);
    expect(noPicture).toThrow(TEXT.noPicture);
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    const noCanvas = () => paintPreviewCanvas({ source, width: 10, height: 10 }, '#fff');
    expect(noCanvas).toThrow(PreviewMakerError);
    expect(noCanvas).toThrow(TEXT.noCanvas);
  });
});

describe('imagePreviewCanvas', () => {
  it('loads the image from a blob URL, draws it and releases the URL', async () => {
    const pending = imagePreviewCanvas(new Blob(['x']), '#FAFAFA');
    await vi.waitFor(() => expect(images).toHaveLength(1));
    const image = images[0]!;
    expect(image.src).toContain('blob:preview');
    sized(image, { naturalWidth: 1200, naturalHeight: 630 });
    image.dispatchEvent(new Event('load'));
    const canvas = await pending;
    expect(canvas.width).toBe(1200);
    expect(context.drawImage).toHaveBeenCalledWith(image, 0, 0, 1200, 630);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });

  // v1.51.2: the draw is cancellable, and the decoded image is let go on every exit
  it('the image is emptied after a drawing', async () => {
    const pending = imagePreviewCanvas(new Blob(['x']), '#FAFAFA');
    await vi.waitFor(() => expect(images).toHaveLength(1));
    const image = images[0]!;
    sized(image, { naturalWidth: 1200, naturalHeight: 630 });
    image.dispatchEvent(new Event('load'));
    await pending;
    expect(image.getAttribute('src')).toBeNull();
  });

  it('a stop signal ends the load: refused, the image emptied, the URL released', async () => {
    const controller = new AbortController();
    const pending = imagePreviewCanvas(new Blob(['x']), '#FAFAFA', controller.signal);
    await vi.waitFor(() => expect(images).toHaveLength(1));
    controller.abort();
    await expect(pending).rejects.toThrow(TEXT.imageUnreadable);
    expect(images[0]!.getAttribute('src')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    expect(context.drawImage).not.toHaveBeenCalled();
    // A late load event draws nothing
    images[0]!.dispatchEvent(new Event('load'));
    expect(context.drawImage).not.toHaveBeenCalled();
  });

  it('an already stopped signal loads nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(imagePreviewCanvas(new Blob(['x']), '#FAFAFA', controller.signal)).rejects.toThrow(
      TEXT.imageUnreadable,
    );
    expect(images).toHaveLength(0);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('a broken image is refused with a clear message', async () => {
    const pending = imagePreviewCanvas(new Blob(['x']), '#FAFAFA');
    await vi.waitFor(() => expect(images).toHaveLength(1));
    images[0]!.dispatchEvent(new Event('error'));
    await expect(pending).rejects.toBeInstanceOf(PreviewMakerError);
    await expect(pending).rejects.toThrow(TEXT.imageUnreadable);
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    expect(images[0]!.getAttribute('src')).toBeNull();
  });
});

describe('the raster pixel cap', () => {
  it('an image past 50 million pixels is refused before it is drawn', async () => {
    const pending = imagePreviewCanvas(new Blob(['x']), '#FFFFFF');
    const [image] = images;
    if (!image) throw new Error('No image element');
    sized(image, { naturalWidth: 10_000, naturalHeight: 5_001 });
    image.dispatchEvent(new Event('load'));
    await expect(pending).rejects.toThrow(TEXT.imageTooManyPixels);
    expect(context.drawImage).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    expect(image.getAttribute('src')).toBeNull();
  });

  it('exactly 50 million pixels is drawn', async () => {
    const pending = imagePreviewCanvas(new Blob(['x']), '#FFFFFF');
    const [image] = images;
    if (!image) throw new Error('No image element');
    sized(image, { naturalWidth: 10_000, naturalHeight: 5_000 });
    image.dispatchEvent(new Event('load'));
    await expect(pending).resolves.toBeDefined();
    expect(context.drawImage).toHaveBeenCalledTimes(1);
  });
});

describe('videoPreviewCanvas (v1.49.0)', () => {
  const FILM_URL = '/api/storage/assets/objects/films/a.mp4?media=m1.1.AAAA.BBBB';
  const frame = { videoWidth: 1920, videoHeight: 1080 };
  let videos: HTMLVideoElement[];
  let load: ReturnType<typeof vi.spyOn>;
  const nth = (index: number): HTMLVideoElement => {
    const video = videos[index];
    if (!video) throw new Error(`no video ${index}`);
    return video;
  };

  beforeEach(() => {
    videos = [];
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = createElement(tag);
      if (element instanceof HTMLVideoElement) videos.push(element);
      return element;
    });
    load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  it('draws the first frame at 0 seconds without seeking', async () => {
    const pending = videoPreviewCanvas(FILM_URL, 0, '#FAFAFA');
    await vi.waitFor(() => expect(videos).toHaveLength(1));
    const video = nth(0);
    expect(video.muted).toBe(true);
    expect(video.src).toContain(FILM_URL);
    sized(video, { ...frame, duration: 12 });
    video.dispatchEvent(new Event('loadeddata'));
    const { canvas, duration, at } = await pending;
    expect(duration).toBe(12);
    expect(at).toBe(0);
    expect(canvas.height).toBe(630);
    expect(context.drawImage).toHaveBeenCalledWith(video, 40, 0, 1120, 630);
    // Played from the address itself: no blob URL, and the element is emptied
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(video.getAttribute('src')).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('seeks to the chosen moment, clamped to the length', async () => {
    const pending = videoPreviewCanvas(FILM_URL, 99, '#FAFAFA');
    await vi.waitFor(() => expect(videos).toHaveLength(1));
    const video = nth(0);
    sized(video, { ...frame, duration: 10 });
    const seekTo = vi.fn<(value: number) => void>();
    Object.defineProperty(video, 'currentTime', { configurable: true, set: seekTo, get: () => 0 });
    video.dispatchEvent(new Event('loadeddata'));
    await vi.waitFor(() => expect(seekTo).toHaveBeenCalledWith(10));
    video.dispatchEvent(new Event('seeked'));
    await pending;
    expect(context.drawImage).toHaveBeenCalled();
  });

  // v1.51.2: the moment drawn is where the browser landed, not the one asked for
  it.each([
    ['a known length', 10, 8, 6.5],
    ['an unknown length', Number.POSITIVE_INFINITY, 30, 21.25],
  ])('reports where the seek landed, with %s', async (_label, length, asked, landed) => {
    const pending = videoPreviewCanvas(FILM_URL, asked, '#FAFAFA');
    await vi.waitFor(() => expect(videos).toHaveLength(1));
    const video = nth(0);
    sized(video, { ...frame, duration: length });
    let position = 0;
    const seekTo = vi.fn<(value: number) => void>(() => {
      position = landed;
    });
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      set: seekTo,
      get: () => position,
    });
    video.dispatchEvent(new Event('loadeddata'));
    await vi.waitFor(() => expect(seekTo).toHaveBeenCalledWith(asked));
    video.dispatchEvent(new Event('seeked'));
    expect((await pending).at).toBe(landed);
  });

  it('a moment can follow from the length of the film', async () => {
    const moment = vi.fn<(length: number) => number>(length => length / 4);
    const pending = videoPreviewCanvas(FILM_URL, moment, '#FAFAFA');
    await vi.waitFor(() => expect(videos).toHaveLength(1));
    const video = nth(0);
    sized(video, { ...frame, duration: 40 });
    const seekTo = vi.fn<(value: number) => void>();
    Object.defineProperty(video, 'currentTime', { configurable: true, set: seekTo, get: () => 10 });
    video.dispatchEvent(new Event('loadeddata'));
    await vi.waitFor(() => expect(seekTo).toHaveBeenCalledWith(10));
    video.dispatchEvent(new Event('seeked'));
    expect((await pending).at).toBe(10);
    expect(moment).toHaveBeenCalledWith(40);
  });

  it('a position the browser cannot give keeps the moment asked for', async () => {
    const pending = videoPreviewCanvas(FILM_URL, 4, '#FAFAFA');
    await vi.waitFor(() => expect(videos).toHaveLength(1));
    const video = nth(0);
    sized(video, { ...frame, duration: 10 });
    const seekTo = vi.fn<(value: number) => void>();
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      set: seekTo,
      get: () => Number.NaN,
    });
    video.dispatchEvent(new Event('loadeddata'));
    await vi.waitFor(() => expect(seekTo).toHaveBeenCalledWith(4));
    video.dispatchEvent(new Event('seeked'));
    expect((await pending).at).toBe(4);
  });

  it.each([
    ['Infinity', Number.POSITIVE_INFINITY],
    ['NaN', Number.NaN],
  ])(
    'a video of length %s is sought to the typed moment unclamped, length 0',
    async (_l, length) => {
      const pending = videoPreviewCanvas(FILM_URL, 5, '#FAFAFA');
      await vi.waitFor(() => expect(videos).toHaveLength(1));
      const video = nth(0);
      sized(video, { ...frame, duration: length });
      const seekTo = vi.fn<(value: number) => void>();
      Object.defineProperty(video, 'currentTime', {
        configurable: true,
        set: seekTo,
        get: () => 0,
      });
      video.dispatchEvent(new Event('loadeddata'));
      await vi.waitFor(() => expect(seekTo).toHaveBeenCalledWith(5));
      video.dispatchEvent(new Event('seeked'));
      expect((await pending).duration).toBe(0);
      expect(context.drawImage).toHaveBeenCalled();
    },
  );

  it('a video the browser cannot read, or one that never loads, is refused', async () => {
    const broken = videoPreviewCanvas(FILM_URL, 0, '#FAFAFA');
    await vi.waitFor(() => expect(videos).toHaveLength(1));
    nth(0).dispatchEvent(new Event('error'));
    await expect(broken).rejects.toBeInstanceOf(PreviewMakerError);
    await expect(broken).rejects.toThrow(TEXT.videoUnreadable);
    expect(nth(0).getAttribute('src')).toBeNull();

    vi.useFakeTimers();
    const stuck = videoPreviewCanvas(FILM_URL, 0, '#FAFAFA');
    const caught = stuck.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(20_000);
    const timedOut = await caught;
    expect(timedOut).toBeInstanceOf(PreviewMakerError);
    expect((timedOut as Error).message).toBe(TEXT.videoUnreadable);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a stop signal ends loading or seeking, and an already stopped one loads nothing', async () => {
    const controller = new AbortController();
    const loading = videoPreviewCanvas(FILM_URL, 0, '#FAFAFA', controller.signal);
    await vi.waitFor(() => expect(videos).toHaveLength(1));
    controller.abort();
    await expect(loading).rejects.toThrow(TEXT.videoUnreadable);
    expect(nth(0).getAttribute('src')).toBeNull();

    const seeking = new AbortController();
    const pending = videoPreviewCanvas(FILM_URL, 5, '#FAFAFA', seeking.signal);
    await vi.waitFor(() => expect(videos).toHaveLength(2));
    sized(nth(1), { ...frame, duration: 10 });
    nth(1).dispatchEvent(new Event('loadeddata'));
    await new Promise(resolve => setTimeout(resolve, 0));
    seeking.abort();
    await expect(pending).rejects.toThrow(TEXT.videoUnreadable);
    expect(context.drawImage).not.toHaveBeenCalled();

    const stopped = videoPreviewCanvas(FILM_URL, 0, '#FAFAFA', controller.signal);
    await expect(stopped).rejects.toThrow(TEXT.videoUnreadable);
    expect(videos).toHaveLength(2);
  });
});

describe('what was drawn, judged without its background', () => {
  it('reads only the drawn part of the canvas', () => {
    const getImageData = vi.fn<() => { data: Uint8ClampedArray }>(() => ({
      data: new Uint8ClampedArray(400).fill(5),
    }));
    Object.assign(context, { getImageData });
    const source = document.createElement('canvas');
    const canvas = paintPreviewCanvas({ source, width: 100, height: 200 }, '#FAFAFA');
    expect(isBlankCanvas(canvas)).toBe(true);
    expect(getImageData).toHaveBeenCalledWith(442, 0, 315, 630);
    // Not painted here: not judged
    expect(isBlankCanvas(document.createElement('canvas'))).toBe(false);
  });
});

describe('JPEG export', () => {
  it('asks the canvas for a JPEG at each quality until it fits', async () => {
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback, _type, quality) =>
        callback(new Blob([new Uint8Array(quality === 0.9 ? 700_000 : 500_000)])),
      );
    const canvas = document.createElement('canvas');
    expect((await canvasToJpeg(canvas, 0.5))?.size).toBe(500_000);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.5);
    expect((await previewJpeg(canvas))?.quality).toBe(0.82);
  });
});
