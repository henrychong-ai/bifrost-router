// @vitest-environment happy-dom

/**
 * The canvas half of making a preview image (v1.49.0; no frame is taken
 * from a film, since films are not supported yet). happy-dom has no canvas or decoder, so the
 * 2D context, `toBlob` and the image element's size and events are stubbed;
 * what is checked is the drawing contract: background first, the source
 * letterboxed, failures refused, every blob URL released.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewMakerError, PREVIEW_MAKER_TEXT as TEXT } from './preview-image';
import * as canvasModule from './preview-image-canvas';
import {
  canvasToJpeg,
  imagePreviewCanvas,
  paintPreviewCanvas,
  previewJpeg,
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

  it('a broken image is refused with a clear message', async () => {
    const pending = imagePreviewCanvas(new Blob(['x']), '#FAFAFA');
    await vi.waitFor(() => expect(images).toHaveLength(1));
    images[0]!.dispatchEvent(new Event('error'));
    await expect(pending).rejects.toBeInstanceOf(PreviewMakerError);
    await expect(pending).rejects.toThrow(TEXT.imageUnreadable);
    expect(URL.revokeObjectURL).toHaveBeenCalled();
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

describe('no film frame', () => {
  it('the module has no film drawing', () => {
    expect('videoPreviewCanvas' in canvasModule).toBe(false);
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
