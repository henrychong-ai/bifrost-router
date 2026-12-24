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
import { toast } from 'sonner';
import { api } from '@/lib/api-client';
import { ApiError, isUncertainAnswer } from '@/lib/api-error';
import { STAYS } from '@/lib/note-warning';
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

/** Where a picture lies, as one comparable text. */
const placeOf = ({ bucket, key }: StoredPicture): string => JSON.stringify([bucket, key]);

/**
 * What the writes of this page did with a picture they named: `writing` while nobody
 * knows yet, `kept` once a link has it, or may have it. None of these is ever removed
 * from here.
 */
const named = new Map<string, 'writing' | 'kept'>();
/** Pictures to be removed if the write that names them is refused. */
const goIfRefused = new Map<string, StoredPicture>();
/** Removals that go on: they can be called off. */
const removals = new Map<string, { off: boolean; asking: Promise<unknown> }>();

/** When a removal is asked for: at once, and again after a failure. */
const REMOVE_AFTER_MS: readonly number[] = [0, 3000, 15_000];
/** The same for an upload that was given up: it may still arrive after the first of them. */
const REMOVE_GIVEN_UP_AFTER_MS: readonly number[] = [2000, 8000, 20_000];

/** Said when a picture could not be removed; the lists of the Worker may not know of it. */
const mayBeLeft = ({ bucket, key }: StoredPicture) =>
  `A picture that no link shows could not be removed, and may still be public. Delete it on the Storage page: ${bucket}/${key}`;

/**
 * Remove a picture that no link is to show. The Worker refuses it while one does, except
 * one saved elsewhere within the last minute, which KV may not show yet; its card then has
 * the domain's image. An answer that settles it ends this; else it is asked again, and in
 * the end the page says what may be left. Without a version (`REMOVE_GIVEN_UP_AFTER_MS`) nobody knows whether
 * the picture was stored, so "not found" may only be too early.
 */
async function remove(picture: StoredPicture, pauses: readonly number[]): Promise<void> {
  const place = placeOf(picture);
  const { bucket, key, version } = picture;
  const self = { off: false, asking: Promise.resolve() as Promise<unknown> };
  removals.set(place, self);
  let failed = false;
  for (const pause of pauses) {
    if (pause > 0) await new Promise(resolve => setTimeout(resolve, pause));
    if (self.off) return;
    const asking = api.storage.deleteObject(bucket, key, version).then(
      () => 'done' as const,
      (error: unknown) => {
        if (!(error instanceof ApiError) || error.status >= 500) return 'failed' as const;
        return error.status === 404 && !version ? ('early' as const) : ('done' as const);
      },
    );
    self.asking = asking;
    const outcome = await asking;
    if (outcome === 'done') {
      failed = false;
      break;
    }
    failed = outcome === 'failed';
  }
  if (removals.get(place) === self) removals.delete(place);
  if (failed && !self.off) toast.warning(mayBeLeft(picture), STAYS);
}

/**
 * This picture is stored anew: what the page knew of it is over, and no removal of an
 * earlier try may take it away.
 */
export async function startAnew(picture: StoredPicture): Promise<void> {
  const place = placeOf(picture);
  goIfRefused.delete(place);
  const removal = removals.get(place);
  if (!removal) return;
  removal.off = true;
  removals.delete(place);
  await removal.asking;
}

/**
 * Store a picture for the save that is about to name it: null if it is not there after
 * {@link PICTURE_STORE_LIMIT_MS} at the latest. Never rejects. One that is there already
 * under this name is the same image. The Worker stores it only while its file is still
 * the one that was drawn. When it was given up (`stop`, the limit) or has no clear
 * answer, it may be stored all the same: then its removal is asked for.
 */
export async function storeAutomaticPicture(
  { of, bucket, key, image }: AutomaticPicture,
  stop: AbortSignal,
): Promise<StoredPicture | null> {
  const file = new File([image], key.split('/').pop() ?? 'picture.jpg', { type: 'image/jpeg' });
  let isSent = false;
  try {
    return await limited(stop, PICTURE_STORE_LIMIT_MS, 'uploadTimedOut', async signal => {
      await startAnew({ bucket, key });
      if (stop.aborted || signal.aborted) return null;
      isSent = true;
      const answer = await api.storage.uploadObject(bucket, file, key, { pictureOf: of, signal });
      if (answer.key !== key) return null;
      named.delete(placeOf({ bucket, key }));
      return { bucket, key, version: answer.version };
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'STORE_OBJECT_EXISTS') return { bucket, key };
    const mayBeStored = isSent && isUncertainAnswer(error);
    if (mayBeStored && !named.has(placeOf({ bucket, key }))) {
      void remove({ bucket, key }, REMOVE_GIVEN_UP_AFTER_MS);
    }
    return null;
  }
}

/**
 * Remove a picture this page stored, for a link that was then not saved with it: left
 * out after all, refused, or its form was closed. One a link has, or may have, stays;
 * while its write is on the way it goes only when that is refused.
 */
export function removeUnusedPicture(picture: StoredPicture): void {
  if (!picture.version) return;
  const place = placeOf(picture);
  const state = named.get(place);
  if (state === 'writing') goIfRefused.set(place, picture);
  if (state === undefined) void remove(picture, REMOVE_AFTER_MS);
}

/** Run `write`, which names the picture at `place`, and keep what became of it. */
async function writeNaming<Result>(place: string, write: () => Promise<Result>): Promise<Result> {
  const before = named.get(place);
  named.set(place, 'writing');
  try {
    const result = await write();
    named.set(place, 'kept');
    goIfRefused.delete(place);
    return result;
  } catch (error) {
    if (isUncertainAnswer(error) || before === 'kept') {
      named.set(place, 'kept');
      goIfRefused.delete(place);
      throw error;
    }
    named.delete(place);
    const picture = goIfRefused.get(place);
    goIfRefused.delete(place);
    if (picture) removeUnusedPicture(picture);
    throw error;
  }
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
  const { previewImageBucket: bucket = '', previewImageKey: key } = data;
  if (!isAutomaticPictureKey(key)) return write(data);
  try {
    return await writeNaming(placeOf({ bucket, key }), () => write(data));
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 400 || isOther(error)) throw error;
    const result = await write({ ...data, previewImageBucket: '', previewImageKey: '' });
    onWithout();
    return result;
  }
}
