/**
 * The browser half of making a link-preview image (v1.49.0): draw an image onto a 1200 x 630 canvas and
 * export a JPEG within the preview image limit. The pure rules (fit,
 * background, qualities, key) are in `preview-image.ts`.
 *
 * An image is drawn from a `blob:` URL (a file downloaded through the storage
 * API, or a local file), so the canvas is never tainted and the dashboard's
 * policy needs only `img-src blob:`, which it has. No frame is taken from a
 * film (films are not supported yet). No script, worker or WebAssembly is
 * loaded here.
 */

import {
  encodeWithinLimit,
  fitContain,
  PREVIEW_CANVAS_HEIGHT,
  PREVIEW_CANVAS_WIDTH,
  PREVIEW_MAKER_TEXT,
  PREVIEW_MAX_SOURCE_PIXELS,
  PreviewMakerError,
  type PreviewMakerText,
} from './preview-image';

/** How long a source may take to load before the attempt fails. */
export const PREVIEW_SOURCE_TIMEOUT_MS = 20_000;

/** Something the canvas can draw, with its pixel size. */
interface Drawable {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/** Resolve on `event`; reject on `error` or after the timeout. */
function waitFor(element: HTMLElement, event: string, failure: PreviewMakerText): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new PreviewMakerError(failure));
    }, PREVIEW_SOURCE_TIMEOUT_MS);
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new PreviewMakerError(failure));
    };
    function cleanup() {
      clearTimeout(timer);
      element.removeEventListener(event, onEvent);
      element.removeEventListener('error', onError);
    }
    element.addEventListener(event, onEvent);
    element.addEventListener('error', onError);
  });
}

/** Paint `drawable` letterboxed on `background` onto a new 1200 x 630 canvas. */
export function paintPreviewCanvas(drawable: Drawable, background: string): HTMLCanvasElement {
  const box = fitContain(drawable.width, drawable.height);
  if (!box) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.noPicture);
  const canvas = document.createElement('canvas');
  canvas.width = PREVIEW_CANVAS_WIDTH;
  canvas.height = PREVIEW_CANVAS_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.noCanvas);
  context.fillStyle = background;
  context.fillRect(0, 0, PREVIEW_CANVAS_WIDTH, PREVIEW_CANVAS_HEIGHT);
  context.drawImage(drawable.source, box.x, box.y, box.width, box.height);
  return canvas;
}

/** An image file drawn onto the preview canvas. */
export async function imagePreviewCanvas(
  blob: Blob,
  background: string,
): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await waitFor(image, 'load', PREVIEW_MAKER_TEXT.imageUnreadable);
    // Refused before it is drawn, which is when the browser decodes it in
    // full (the PDF path's cap, for raster images too)
    if (image.naturalWidth * image.naturalHeight > PREVIEW_MAX_SOURCE_PIXELS) {
      throw new PreviewMakerError(PREVIEW_MAKER_TEXT.imageTooManyPixels);
    }
    return paintPreviewCanvas(
      { source: image, width: image.naturalWidth, height: image.naturalHeight },
      background,
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The canvas as a JPEG at `quality`, or null when the browser gives none. */
export function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/** The canvas as a JPEG within the preview image limit, or null when none fits. */
export async function previewJpeg(
  canvas: HTMLCanvasElement,
): Promise<{ blob: Blob; quality: number } | null> {
  return encodeWithinLimit(quality => canvasToJpeg(canvas, quality));
}
