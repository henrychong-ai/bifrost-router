/**
 * How the dashboard gets at a stored file to draw it: its details, its bytes, a frame of
 * a film, the first page of a PDF. Shared by "Create image from file"
 * (`preview-image-maker.tsx`) and the picture of a link's file (`automatic-picture.ts`).
 * Every step ends with the caller's signal, and every failure has one of the maker's
 * fixed texts ({@link makerFailureText}).
 */

import { api } from '@/lib/api-client';
import { ApiError, DownloadStoppedError, OfflineWriteError } from '@/lib/api-error';
import {
  apiRefusalText,
  PREVIEW_MAKER_TEXT,
  PREVIEW_RENDERER_LOAD_TIMEOUT_MS,
  PREVIEW_SOURCE_DETAILS_TIMEOUT_MS,
  PREVIEW_SOURCE_DOWNLOAD_TIMEOUT_MS,
  PreviewMakerError,
  type PreviewMakerText,
  previewSourceAnswerProblem,
  requestDeadline,
} from '@/lib/preview-image';
import { type FilmMoment, videoPreviewCanvas } from '@/lib/preview-image-canvas';
import { loadPdfRenderer } from '@/lib/preview-image-pdf-loader';

/** A stored file. */
export interface PreviewMakerFile {
  bucket: string;
  key: string;
}

/** A file's stored details, as far as they are read here: unvalidated data. */
export interface SourceDetails {
  size: unknown;
  etag?: unknown;
  httpMetadata?: { contentType?: unknown };
}

/**
 * How many times one frame's film load is tried, each with a fresh signed
 * address (v1.49.0): the first, and one more after a failed load, whatever
 * its cause.
 */
const FILM_LOAD_ATTEMPTS = 2;

/**
 * The text shown for a failure: always one of the maker's fixed texts,
 * never the storage API's own message, which can name an object key. A maker
 * error shows its text, a storage API refusal the text for its request, status
 * and code (`apiRefusalText`), a download stopped past the size limit `tooLargeSource` (the route file's own
 * download maps every stop to `sourceChanged` itself, v1.51.2), an upload or
 * a film's address refused offline `offline` (v1.51.7); anything else
 * thrown (a `TypeError`, a schema error from an unexpected metadata answer,
 * an aborted request) is `failed`.
 */
export const makerFailureText = (
  error: unknown,
  request: 'source' | 'upload',
): PreviewMakerText => {
  if (error instanceof PreviewMakerError) return error.text;
  if (error instanceof ApiError) return apiRefusalText(request, error.status, error.code);
  if (error instanceof OfflineWriteError) return PREVIEW_MAKER_TEXT.offline;
  if (error instanceof DownloadStoppedError && error.reason === 'too-large') {
    return PREVIEW_MAKER_TEXT.tooLargeSource;
  }
  return PREVIEW_MAKER_TEXT.failed;
};

/** One request under its own deadline: a connection that stops answering ends in a fixed text. */
async function within<T>(
  stop: AbortSignal,
  ms: number,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = requestDeadline(stop, ms);
  try {
    return await Promise.race([request(deadline.signal), deadline.expired]);
  } finally {
    deadline.clear();
  }
}

/** The file's stored details. */
export const readFileDetails = (
  file: PreviewMakerFile,
  stop: AbortSignal,
): Promise<SourceDetails> =>
  within(stop, PREVIEW_SOURCE_DETAILS_TIMEOUT_MS, signal =>
    api.storage.getObjectMeta(file.bucket, file.key, signal),
  );

/**
 * The bytes of the very object `details` describe: the answer's own status and headers
 * are checked before its body is read, and the body is counted as it streams, never past
 * the stored size (itself within the limit), so a file swapped for a film or a larger one
 * between the two reads is never read past it. Any other number of bytes than the stored
 * size is a changed file (v1.51.2).
 */
export async function downloadFile(
  file: PreviewMakerFile,
  kind: 'image' | 'pdf',
  details: SourceDetails,
  stop: AbortSignal,
): Promise<Blob> {
  let answerProblem: PreviewMakerText | null = null;
  const expected = { kind, key: file.key, size: Number(details.size), etag: details.etag };
  let blob: Blob;
  try {
    blob = await within(stop, PREVIEW_SOURCE_DOWNLOAD_TIMEOUT_MS, signal =>
      api.storage.downloadObject(file.bucket, file.key, {
        signal,
        maxBytes: expected.size,
        check: (headers, status) =>
          (answerProblem = previewSourceAnswerProblem({ status, headers }, expected)) === null,
      }),
    );
  } catch (error) {
    if (!(error instanceof DownloadStoppedError)) throw error;
    const refused = error.reason === 'refused' ? answerProblem : null;
    throw new PreviewMakerError(refused ?? PREVIEW_MAKER_TEXT.sourceChanged);
  }
  if (blob.size !== expected.size) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.sourceChanged);
  return blob;
}

/**
 * The first page of a PDF on the canvas; the renderer is loaded only now. The stop signal
 * is taken before the load, so closing the form while the renderer is still loading means
 * no document is ever opened.
 */
export async function pdfFileCanvas(
  blob: Blob,
  background: string,
  stop: AbortSignal,
): Promise<HTMLCanvasElement> {
  let renderer: Awaited<ReturnType<typeof loadPdfRenderer>>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A chunk that never arrives fails like one that cannot be fetched
    renderer = await Promise.race([
      loadPdfRenderer(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), PREVIEW_RENDERER_LOAD_TIMEOUT_MS);
      }),
    ]);
  } catch {
    throw new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfRendererFailed);
  } finally {
    clearTimeout(timer);
  }
  if (stop.aborted) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.pdfFailed);
  return renderer.pdfPreviewCanvas(blob, background, { signal: stop });
}

/**
 * A signed address of a film (v1.49.0), asked for under the details deadline: a refusal
 * of the request shows the address request's own fixed text (`apiRefusalText('film', …)`),
 * never the API's message; an answer of another shape is `failed`.
 */
async function filmAddress(film: PreviewMakerFile, stop: AbortSignal): Promise<string> {
  try {
    return await within(stop, PREVIEW_SOURCE_DETAILS_TIMEOUT_MS, signal =>
      api.storage.mediaAddress(film.bucket, film.key, signal),
    );
  } catch (error) {
    if (error instanceof ApiError) {
      throw new PreviewMakerError(apiRefusalText('film', error.status, error.code));
    }
    throw error;
  }
}

/**
 * A frame of a film at `at`, played from a fresh signed address (v1.49.0) so that only the
 * bytes the frame needs are fetched, never the whole file. A load that fails, whatever the
 * cause, is tried once more with another fresh address (`FILM_LOAD_ATTEMPTS`); an aborted
 * load is not. The address is never logged, shown or kept past this attempt.
 */
export async function filmFileFrame(
  film: PreviewMakerFile,
  at: FilmMoment,
  background: string,
  stop: AbortSignal,
): ReturnType<typeof videoPreviewCanvas> {
  for (let attempt = 1; ; attempt += 1) {
    const src = await filmAddress(film, stop);
    if (stop.aborted) throw new PreviewMakerError(PREVIEW_MAKER_TEXT.videoUnreadable);
    try {
      return await videoPreviewCanvas(src, at, background, stop);
    } catch (error) {
      const loadFailed =
        error instanceof PreviewMakerError && error.text === PREVIEW_MAKER_TEXT.videoUnreadable;
      if (attempt >= FILM_LOAD_ATTEMPTS || !loadFailed || stop.aborted) throw error;
    }
  }
}
