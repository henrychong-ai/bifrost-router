/**
 * The browser half of making a link-preview image (v1.49.0): draw a frame of
 * a film, or an image, onto a 1200 x 630 canvas and export a JPEG within the
 * preview image limit. The pure rules (fit, background, qualities, key) are
 * in `preview-image.ts`.
 *
 * An image is drawn from a `blob:` URL (a file downloaded through the storage
 * API, or a local file); a film is played from a signed same-origin address
 * of the storage download, which the browser loads by byte range as it
 * needs, never first whole into a blob. Both are same-origin, so the canvas
 * is never tainted, and the dashboard's policy needs `img-src blob:` and
 * `media-src 'self'`, no `blob:` media. No script, worker or WebAssembly is
 * loaded here.
 */

import {
  encodeWithinLimit,
  type FitBox,
  fitContain,
  isBlankPicture,
  PREVIEW_CANVAS_HEIGHT,
  PREVIEW_CANVAS_WIDTH,
  PREVIEW_MAKER_TEXT,
  PREVIEW_MAX_SOURCE_PIXELS,
  PreviewMakerError,
  type PreviewMakerText,
} from './preview-image';

/** How long a source may take to load or seek before the attempt fails. */
export const PREVIEW_SOURCE_TIMEOUT_MS = 20_000;

/** Something the canvas can draw, with its pixel size. */
interface Drawable {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/** Resolve on `event`; reject on `error`, on `signal`'s abort, or after the timeout. */
function waitFor(
  element: HTMLElement,
  event: string,
  failure: PreviewMakerText,
  signal?: AbortSignal,
): Promise<void> {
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
      signal?.removeEventListener('abort', onError);
    }
    // A signal already aborted fires no event (v1.51.2)
    if (signal?.aborted) {
      onError();
      return;
    }
    element.addEventListener(event, onEvent);
    element.addEventListener('error', onError);
    signal?.addEventListener('abort', onError);
  });
}

/** Where each painted canvas has its source: the rest is background. */
const drawnBoxes = new WeakMap<HTMLCanvasElement, FitBox>();

/** Whether what was painted on `canvas` shows nothing (`isBlankPicture`). */
export function isBlankCanvas(canvas: HTMLCanvasElement): boolean {
  const box = drawnBoxes.get(canvas);
  const context = canvas.getContext('2d');
  if (!box || !context) return false;
  return isBlankPicture(context.getImageData(box.x, box.y, box.width, box.height).data);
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
  drawnBoxes.set(canvas, box);
  return canvas;
}

/**
 * An image file drawn onto the preview canvas. `signal` ends the attempt early
 * (the maker closed), with the unreadable failure (v1.51.2). On every exit the
 * image's source is removed, which ends a load still running and lets go of
 * the decoded picture, and its blob URL is released.
 */
export async function imagePreviewCanvas(
  blob: Blob,
  background: string,
  signal?: AbortSignal,
): Promise<HTMLCanvasElement> {
  if (signal?.aborted) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.imageUnreadable);
  const url = URL.createObjectURL(blob);
  const image = new Image();
  try {
    image.src = url;
    await waitFor(image, 'load', PREVIEW_MAKER_TEXT.imageUnreadable, signal);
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
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

/** A moment of a film: in seconds, or worked out from its length (0 when unknown). */
export type FilmMoment = number | ((duration: number) => number);

/**
 * A frame of the film at `src` at `seconds` (clamped to its length) drawn onto
 * the preview canvas, with the film's length for the moment control
 * (v1.49.0) and the moment actually drawn (`at`, v1.51.2): after a seek,
 * where the browser landed, which can be short of the moment asked for.
 * `src` is a same-origin address (the storage download's signed
 * media address): the element fetches the metadata and the frames it needs
 * by byte range. On every exit the element's source is removed and reloaded,
 * which ends its network activity; `signal` ends the attempt early (the maker
 * closed), with the same failure. A refused or failed load has no status the
 * page can read, so every failure is `videoUnreadable`; nothing here logs or
 * shows the address.
 */
export async function videoPreviewCanvas(
  src: string,
  seconds: FilmMoment,
  background: string,
  signal?: AbortSignal,
): Promise<{ canvas: HTMLCanvasElement; duration: number; at: number }> {
  if (signal?.aborted) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable);
  const video = document.createElement('video');
  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = src;
    await waitFor(video, 'loadeddata', PREVIEW_MAKER_TEXT.videoUnreadable, signal);
    // A length that is not finite (Infinity or NaN, as MediaRecorder WebM
    // files report) cannot clamp the moment: the typed seconds are sought as
    // they are and the browser clamps to what it can seek. The length
    // reported back is 0 then, so the label names no "up to"
    const known = Number.isFinite(video.duration);
    const duration = known ? video.duration : 0;
    // A moment that is not a finite number is the first frame
    const asked = typeof seconds === 'number' ? seconds : seconds(duration);
    const wanted = Number.isFinite(asked) ? Math.max(0, asked) : 0;
    let at = known ? Math.min(wanted, duration) : wanted;
    if (at > 0) {
      const seeked = waitFor(video, 'seeked', PREVIEW_MAKER_TEXT.videoUnreadable, signal);
      video.currentTime = at;
      await seeked;
      // The browser says where it landed: it can stop short of the moment
      // asked for, whether or not it knows the length
      const landed = video.currentTime;
      if (Number.isFinite(landed) && landed >= 0) at = landed;
    }
    const canvas = paintPreviewCanvas(
      { source: video, width: video.videoWidth, height: video.videoHeight },
      background,
    );
    return { canvas, duration, at };
  } finally {
    video.removeAttribute('src');
    video.load();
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
