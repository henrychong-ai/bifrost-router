/**
 * The picture of a link's file: the first page of a PDF or a moment of a film, drawn here
 * while the route form is filled in, shown there, and stored only when the person who
 * saves the link agrees to this very image. Its name is made of the file and of the image
 * (`shared/src/automatic-picture.ts`), so what was agreed to is what the card shows, or
 * nothing.
 *
 * It never costs a save anything but its time limit: a picture that cannot be drawn,
 * stored or used leaves the card with the domain's default image.
 */

import { automaticPictureKey, isAutomaticPictureKey } from '@bifrost/shared';
import { api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import {
  PREVIEW_MAKER_TEXT,
  PreviewMakerError,
  previewBackgroundFor,
  previewSourceDecision,
} from '@/lib/preview-image';
import { type FilmMoment, isBlankCanvas, previewJpeg } from '@/lib/preview-image-canvas';
import { pdfRendererSupported } from '@/lib/preview-image-pdf-loader';
import {
  downloadFile,
  filmFileFrame,
  makerFailureText,
  type PreviewMakerFile,
  pdfFileCanvas,
  readFileDetails,
} from '@/lib/preview-image-source';
import type { UpdateRouteInput } from '@/lib/schemas';

/** The largest PDF drawn without being asked: it is downloaded whole. */
export const AUTOMATIC_PDF_MAX_BYTES = 25_000_000;
/** How long making one may take, from the first request to the image. */
export const AUTOMATIC_PICTURE_TIMEOUT_MS = 30_000;
/** How long a save waits for its picture to be stored; then it goes without. */
export const PICTURE_STORE_LIMIT_MS = 10_000;

/** A picture that can be shown and stored. */
export interface AutomaticPicture {
  /** The key of the file it is of, in the same bucket. */
  of: string;
  bucket: string;
  key: string;
  image: Blob;
}

/** Where in a film to look for a picture: many start black, none ends well. */
const FILM_MOMENTS: readonly FilmMoment[] = [
  length => (length > 0 ? Math.min(length * 0.1, 3) : 1),
  length => (length > 0 ? length * 0.25 : 5),
  length => (length > 0 ? length * 0.5 : 10),
];

/** The first of those moments that shows something. */
async function filmCanvas(
  file: PreviewMakerFile,
  background: string,
  signal: AbortSignal,
): Promise<HTMLCanvasElement> {
  for (const moment of FILM_MOMENTS) {
    const { canvas } = await filmFileFrame(file, moment, background, signal);
    if (!isBlankCanvas(canvas)) return canvas;
  }
  throw new PreviewMakerError(PREVIEW_MAKER_TEXT.filmBlank);
}

/** A failure with one of the maker's fixed texts. */
const fail = (text: keyof typeof PREVIEW_MAKER_TEXT) =>
  new PreviewMakerError(PREVIEW_MAKER_TEXT[text]);

/** An entity tag as stored, or '' when the details carry none that can be used. */
export const etagOf = (value: unknown): string => (typeof value === 'string' ? value : '');

async function make(
  file: PreviewMakerFile,
  host: string,
  signal: AbortSignal,
): Promise<AutomaticPicture> {
  const details = await readFileDetails(file, signal);
  const decision = previewSourceDecision(details.httpMetadata?.contentType, file.key, details.size);
  if ('refusal' in decision) throw new PreviewMakerError(decision.refusal);
  const { kind } = decision;
  const etag = etagOf(details.etag);
  if (kind === 'image') throw fail('unsupported');
  if (etag === '') throw fail('failed');

  const background = previewBackgroundFor(host);
  let canvas: HTMLCanvasElement;
  if (kind === 'video') {
    canvas = await filmCanvas(file, background, signal);
    // A film is read piece by piece: it must still be the one its name says
    if (etagOf((await readFileDetails(file, signal)).etag) !== etag) throw fail('sourceChanged');
  } else {
    if (Number(details.size) > AUTOMATIC_PDF_MAX_BYTES) throw fail('pdfTooLargeByItself');
    if (!pdfRendererSupported()) throw fail('pdfUnsupportedBrowser');
    const bytes = await downloadFile(file, kind, details, signal);
    canvas = await pdfFileCanvas(bytes, background, signal);
    if (isBlankCanvas(canvas)) throw fail('pageBlank');
  }
  const encoded = await previewJpeg(canvas);
  if (!encoded) throw fail('tooLargeImage');
  const image = encoded.blob;
  const key = await automaticPictureKey(etag, background, await image.arrayBuffer());
  return { of: file.key, bucket: file.bucket, key, image };
}

/** {@link make}, whose every failure has one of the maker's fixed texts. */
const makeOrSay = async (...args: Parameters<typeof make>): Promise<AutomaticPicture> => {
  try {
    return await make(...args);
  } catch (error) {
    throw new PreviewMakerError(makerFailureText(error, 'source'));
  }
};

/** `work` under a limit of its own: at the limit, or when `stop` ends, its signal does. */
async function limited<T>(
  stop: AbortSignal,
  ms: number,
  timedOut: keyof typeof PREVIEW_MAKER_TEXT,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onStop: (() => void) | undefined;
  const ended = new Promise<never>((_resolve, reject) => {
    onStop = () => reject(fail('failed'));
    timer = setTimeout(() => reject(fail(timedOut)), ms);
  });
  if (stop.aborted) onStop?.();
  stop.addEventListener('abort', onStop as () => void, { once: true });
  try {
    return await Promise.race([work(controller.signal), ended]);
  } finally {
    clearTimeout(timer);
    stop.removeEventListener('abort', onStop as () => void);
    controller.abort();
  }
}

/**
 * Make the picture of `file` for a link on `host`. Stores nothing. Rejects with a maker
 * error, whose text can be shown, also when `stop` ends.
 */
export const makeAutomaticPicture = (
  file: PreviewMakerFile,
  host: string,
  stop: AbortSignal,
): Promise<AutomaticPicture> =>
  limited(stop, AUTOMATIC_PICTURE_TIMEOUT_MS, 'pictureTimedOut', signal =>
    makeOrSay(file, host, signal),
  );

/** A picture as it lies in its bucket; with its `version` where this very save put it there. */
export interface StoredPicture {
  bucket: string;
  key: string;
  version?: string | undefined;
}

/**
 * Store a picture for the save that is about to name it: null if it is not there after
 * {@link PICTURE_STORE_LIMIT_MS} at the latest. Never rejects. One that is there already
 * under this name is the same image. The Worker stores it only while its file is still
 * the one that was drawn.
 */
export async function storeAutomaticPicture(
  { of, bucket, key, image }: AutomaticPicture,
  stop: AbortSignal,
): Promise<StoredPicture | null> {
  const file = new File([image], key.split('/').pop() ?? 'picture.jpg', { type: 'image/jpeg' });
  try {
    return await limited(stop, PICTURE_STORE_LIMIT_MS, 'uploadTimedOut', async signal => {
      const answer = await api.storage.uploadObject(bucket, file, key, { pictureOf: of, signal });
      return answer.key === key ? { bucket, key, version: answer.version } : null;
    });
  } catch (error) {
    const isThere = error instanceof ApiError && error.code === 'STORE_OBJECT_EXISTS';
    return isThere ? { bucket, key } : null;
  }
}

/**
 * Remove a picture this page stored for a link that was then not saved with it. Best
 * effort, and nobody is told: the Worker refuses it while a link shows the picture, and
 * one left behind goes with its file.
 */
export function removeUnusedPicture({ bucket, key, version }: StoredPicture): void {
  if (version) api.storage.deleteObject(bucket, key, version).catch(() => {});
}

/**
 * Write a link, and once more without the picture of its file when the write with it is
 * refused (400, so nothing was stored): the picture may have gone with a replaced file
 * meanwhile. A refusal for another reason comes again. `isOther` tells a refusal that is
 * certainly not the picture's.
 */
export async function writeWithPicture<
  Data extends Pick<UpdateRouteInput, 'previewImageBucket' | 'previewImageKey'>,
  Result,
>(
  data: Data,
  write: (data: Data) => Promise<Result>,
  { isOther, onWithout }: { isOther: (error: unknown) => boolean; onWithout: () => void },
): Promise<Result> {
  try {
    return await write(data);
  } catch (error) {
    if (
      !isAutomaticPictureKey(data.previewImageKey) ||
      !(error instanceof ApiError) ||
      error.status !== 400 ||
      isOther(error)
    ) {
      throw error;
    }
    const result = await write({ ...data, previewImageBucket: '', previewImageKey: '' });
    onWithout();
    return result;
  }
}
