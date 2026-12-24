/**
 * Making a link-preview image in the browser (v1.49.0): the pure parts. A
 * frame of the route's film (played from a signed address, never
 * downloaded), an image, or the first page of a PDF (`preview-image-pdf.ts`),
 * is drawn onto a 1200 x 630 canvas, letterboxed on the domain's background
 * colour (never stretched, never cropped), exported as a JPEG within the
 * preview image limit and uploaded under a `previews/` key that carries a
 * short hash of its bytes, so a new image never overwrites an old one.
 *
 *
 * The browser glue (canvas, `toBlob`) is in `preview-image-canvas.ts`; no
 * Cloudflare product is involved.
 */

import {
  getContentTypeFromKey,
  isPreviewImageBucket,
  mediaVideoType,
  normalizeR2Key,
  ownEntry,
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_IMAGE_MAX_KB,
  PREVIEW_SOURCE_MAX_BYTES,
  previewImageBuckets,
  READ_ONLY_BUCKETS,
  storedContentTypeOf,
} from '@bifrost/shared';
import { knownSize } from './stored-values';

/** The texts the "Create image from file" action shows (preview-image-maker.tsx). */
export const PREVIEW_MAKER_TEXT = {
  localPdf:
    "A PDF can't be used as a local image. Choose an image file, or make the PDF the route's file and use Create image from file.",
  localVideo:
    "A video can't be used as a local image. Choose an image file, or make the video the route's file and use Create image from file.",
  videoUnreadable:
    'The browser could not play this video. Try another moment, or choose a local image.',
  filmRefused:
    'The storage API would not open this video for the browser. Try again, or choose a local image.',
  pdfPassword:
    'This PDF is protected with a password, so its first page cannot be drawn. Choose a local image instead.',
  pdfDamaged: 'This PDF could not be read; the file may be damaged. Choose a local image instead.',
  pdfEmpty: 'This PDF has no pages to draw. Choose a local image instead.',
  pdfTimeout: 'Drawing the first page of this PDF took too long. Choose a local image instead.',
  pdfRendererFailed:
    'The PDF reader could not be loaded. Reload the page and try again, or choose a local image.',
  pdfUnsupportedBrowser:
    'This browser cannot draw PDF pages. Update it, or use a current Chrome, Edge, Firefox or Safari, or choose a local image.',
  pdfFailed: 'The first page of this PDF could not be drawn. Choose a local image instead.',
  unsupported: 'This file is not a video, an image or a PDF. Choose a local image instead.',
  tooLargeSource: 'This file is too large to open in the browser. Choose a local image instead.',
  tooLargeImage: `The image could not be made smaller than ${PREVIEW_IMAGE_MAX_KB} KB. Try a simpler image.`,
  chooseBucket: 'Choose a bucket for the image.',
  conflict:
    'Another image already has this name in that bucket. Make the image again or choose another bucket.',
  failed: 'The image could not be made.',
  offline: 'You are offline, so nothing was sent. Connect, then try again.',
  uploadTimedOut: 'The upload took too long. Check your connection and try again.',
  uploadAnswerUnreadable: "The upload's answer could not be read. Upload again to use the image.",
  imageUnreadable: 'The browser could not read this image.',
  imageTooManyPixels:
    'This image has too many pixels to draw in the browser. Choose a smaller image.',
  sourceChanged: 'The file changed while it was being opened. Try again.',
  sourceTimedOut: "Reading the route's file took too long. Check your connection and try again.",
  insecureContext: 'The image maker needs the dashboard to be opened over HTTPS (or on localhost).',
  missingFile: "The route's file was not found in its bucket.",
  imageInUse:
    "An image with this name is a route's link-preview image, so it cannot be replaced. Make the image again or choose another bucket.",
  refusedKey: 'The storage API refused this image. Choose another bucket or make the image again.',
  notAllowed: 'This bucket does not accept uploads. Choose another bucket.',
  targetFirst: 'Enter the route target first',
  fileIsImage:
    "This route's file is already an image: a shared link shows the image itself, so no card is sent and no separate image is needed.",
  checkingFile: 'Checking the file…',
  targetUnreadable:
    'The route target is not a file the storage API can read (a folder, or a name it refuses).',
  noPicture: 'The file has no picture to draw.',
  noCanvas: 'This browser cannot draw the image.',
  // The picture of a link's file (`automatic-picture.ts`)
  pdfTooLargeByItself:
    'This PDF is larger than 25 MB, so no picture is made by itself. You can still make one with Create image from file.',
  pageBlank: 'The first page of this PDF is empty, so it gives no picture.',
  filmBlank:
    'The start of this film shows no picture. Use Create image from file to choose a moment.',
  pictureTimedOut: 'Making a picture of this file took too long.',
} as const;

/** One of the maker's fixed texts: only these compile where a text is shown. */
export type PreviewMakerText = (typeof PREVIEW_MAKER_TEXT)[keyof typeof PREVIEW_MAKER_TEXT];

/**
 * A failure of the maker's own whose message is always one of the fixed
 * texts above (the parameter type allows nothing else): the maker
 * shows this message, the fixed text for a storage API refusal
 * (`apiRefusalText`), or `PREVIEW_MAKER_TEXT.failed` for anything else
 * thrown (a `TypeError` or a schema error from an unexpected value
 * included), never a raw text.
 */
export class PreviewMakerError extends Error {
  override name = 'PreviewMakerError';
  /** The same text as `message`, typed as a fixed text. */
  readonly text: PreviewMakerText;

  constructor(text: PreviewMakerText) {
    super(text);
    this.text = text;
  }
}

/** The card size every platform reads (Meta, X, LinkedIn, WhatsApp, Apple). */
export const PREVIEW_CANVAS_WIDTH = 1200;
export const PREVIEW_CANVAS_HEIGHT = 630;

/**
 * The most pixels a source may have before it is decoded or drawn (50
 * million): a raster image is refused past it, and a PDF's
 * embedded images are skipped past it (pdf.js `maxImageSize`).
 */
export const PREVIEW_MAX_SOURCE_PIXELS = 50_000_000;

/**
 * The largest source file the dashboard makes an image from (250 MB, by its
 * metadata, by the download's own length and by the bytes received): an
 * image or a PDF is downloaded and held whole in memory.
 */
export { PREVIEW_SOURCE_MAX_BYTES };

/**
 * How long an image upload may stay pending (120 seconds):
 * past it the maker gives the upload up, keeps the made image for a retry,
 * and stops holding the form's Save. A late answer to the abandoned request
 * fills nothing.
 */
export const PREVIEW_UPLOAD_TIMEOUT_MS = 120_000;

/**
 * How long the PDF renderer's chunk may take to load (30 seconds)
 * before the maker gives it up with its fixed message.
 */
export const PREVIEW_RENDERER_LOAD_TIMEOUT_MS = 30_000;

/**
 * How long reading the route's file details may take (30 seconds, as the
 * renderer load), and the whole download, body included (300 seconds: a file
 * may be 250 MB). Past either the request is aborted and the maker shows
 * `sourceTimedOut`, so a connection that stops answering never leaves it
 * busy until the form is closed.
 */
export const PREVIEW_SOURCE_DETAILS_TIMEOUT_MS = 30_000;
export const PREVIEW_SOURCE_DOWNLOAD_TIMEOUT_MS = 300_000;

/**
 * A request's own deadline: `signal` aborts when `stop` aborts (the maker
 * going away) or after `ms`; `expired` rejects with `sourceTimedOut` at that
 * moment, so a request that ignores its signal is still given up. `clear`
 * ends both once the request has settled.
 */
export function requestDeadline(
  stop: AbortSignal,
  ms: number,
): { signal: AbortSignal; expired: Promise<never>; clear: () => void } {
  const controller = new AbortController();
  const onStop = () => controller.abort();
  if (stop.aborted) controller.abort();
  else stop.addEventListener('abort', onStop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      // Settled before the abort, so a race with the request ends on this
      // fixed text rather than on the request's own abort error
      reject(new PreviewMakerError(PREVIEW_MAKER_TEXT.sourceTimedOut));
      controller.abort();
    }, ms);
  });
  // Never left without a handler: it may fire after the request settled
  expired.catch(() => {});
  return {
    signal: controller.signal,
    expired,
    clear: () => {
      clearTimeout(timer);
      stop.removeEventListener('abort', onStop);
    },
  };
}

/**
 * Whether this page may make an image at all: the upload key carries a
 * SHA-256 of the image (`shortContentHash`), and `crypto.subtle` exists only
 * in a secure context (HTTPS, or localhost). The dashboard may be opened over
 * plain HTTP from a LAN name, where it is absent.
 */
export function previewMakerAvailable(
  scope: { crypto?: { subtle?: unknown } | undefined } = globalThis,
): boolean {
  const subtle = scope.crypto?.subtle;
  return subtle !== undefined && subtle !== null;
}

/** How far from the ground, of 255, a pixel must be to be seen. */
const BLANK_CONTRAST = 16;
/** The share of such pixels under which a picture is blank. */
const BLANK_SHARE = 0.0005;

/**
 * Whether the pixels (RGBA) show nothing: hardly any differ from the commonest
 * brightness. A page needs about a line of text, however faint; a page number alone, or
 * the noise of a black frame, is nothing.
 */
export function isBlankPicture(pixels: Uint8ClampedArray): boolean {
  const counts = new Uint32Array(256);
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [red, green, blue] = [pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0];
    const brightness = Math.round(0.299 * red + 0.587 * green + 0.114 * blue);
    counts[brightness] = (counts[brightness] ?? 0) + 1;
  }
  const ground = counts.indexOf(Math.max(...counts));
  let [seen, all] = [0, 0];
  counts.forEach((count, brightness) => {
    all += count;
    if (Math.abs(brightness - ground) >= BLANK_CONTRAST) seen += count;
  });
  return seen < all * BLANK_SHARE;
}

/** JPEG qualities tried in order until the image fits the limit. */
export const PREVIEW_JPEG_QUALITIES = [0.9, 0.82, 0.74, 0.66, 0.58, 0.5, 0.42, 0.35] as const;

/** Where the source is drawn on the canvas. */
export interface FitBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The box that fits `sourceWidth` x `sourceHeight` inside the target without
 * stretching or cropping (CSS `object-fit: contain`), centred; the rest of
 * the canvas is the background. Null for a source with no size.
 */
export function fitContain(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth = PREVIEW_CANVAS_WIDTH,
  targetHeight = PREVIEW_CANVAS_HEIGHT,
): FitBox | null {
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) return null;
  const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  // At least one pixel each way: an extreme strip is still drawn, not lost
  const width = Math.max(1, Math.min(targetWidth, Math.round(sourceWidth * scale)));
  const height = Math.max(1, Math.min(targetHeight, Math.round(sourceHeight * scale)));
  return {
    x: Math.floor((targetWidth - width) / 2),
    y: Math.floor((targetHeight - height) / 2),
    width,
    height,
  };
}

/**
 * The letterbox colour per supported domain (a CSS colour such as
 * `'#0B1F3A'`), or null for none (white). An operator map, like the site
 * names and default images in `shared/src/link-preview.ts`: the template
 * ships every domain white. Every supported domain is classified, the admin
 * host included (`preview-image.test.ts`); a new supported domain is added
 * here too (AGENTS.md, "Adding a New Supported Domain", item 8).
 */
export const PREVIEW_BRAND_BACKGROUNDS: Readonly<Record<string, string | null>> = {
  'example.com': null,
  'links.example.com': null,
  'bifrost.example.com': null,
  'secondary.example.net': null,
  'user1.example.com': null,
  'user2.example.com': null,
  'user3.example.com': null,
  'user4.example.com': null,
  'user5.example.com': null,
};

/** The letterbox colour for a link on `host`: its domain's background, else white. */
export function previewBackgroundFor(host: string): string {
  // Own entries only: a host such as `constructor` names no colour
  return ownEntry(PREVIEW_BRAND_BACKGROUNDS, host) || '#FFFFFF';
}

/** What a source can be drawn from: a film's frame, an image, a PDF page. */
export type PreviewSourceKind = 'video' | 'image' | 'pdf';

/**
 * The kind of a source by its content type (or its key's type), or null.
 * The type is read as unvalidated data: one that is not text is no type,
 * through the shared `storedContentTypeOf` guard, so the key decides. A
 * film is judged by the shared `mediaVideoType` rule, the rule the Worker
 * issues and serves a media address by, so the maker never asks for an
 * address the Worker refuses.
 */
export function previewSourceKind(contentType: unknown, key = ''): PreviewSourceKind | null {
  const stored = storedContentTypeOf(contentType);
  if (mediaVideoType(stored, key) !== null) return 'video';
  const fromKey = getContentTypeFromKey(key);
  const type =
    ((stored ?? '').split(';')[0] ?? '').trim().toLowerCase() ||
    // A key naming an inherited name (`.constructor`) reads back a function
    (typeof fromKey === 'string' ? fromKey : '').toLowerCase();
  if (type === 'application/pdf') return 'pdf';
  // SVG is left out: it may reference other resources and render differently
  if (type.startsWith('image/') && type !== 'image/svg+xml') return 'image';
  return null;
}

/**
 * The one decision on whether a source may be opened, and as what: its kind
 * first, then its size. A kind with no picture gets `unsupported`; a size the
 * check cannot trust gets `failed` and one past PREVIEW_SOURCE_MAX_BYTES
 * `tooLargeSource` (for a film, the same limit the Worker's media address
 * has). `local` is a file picked on this computer: a film or a PDF there is
 * refused (only the route's own film or PDF is drawn).
 */
export function previewSourceDecision(
  contentType: unknown,
  key: string,
  size: unknown,
  { local = false }: { local?: boolean } = {},
): { kind: PreviewSourceKind } | { refusal: PreviewMakerText } {
  const kind = previewSourceKind(contentType, key);
  if (kind === null) return { refusal: PREVIEW_MAKER_TEXT.unsupported };
  if (kind === 'video' && local) return { refusal: PREVIEW_MAKER_TEXT.localVideo };
  if (kind === 'pdf' && local) return { refusal: PREVIEW_MAKER_TEXT.localPdf };
  if (!knownSize(size)) return { refusal: PREVIEW_MAKER_TEXT.failed };
  if (size > PREVIEW_SOURCE_MAX_BYTES) return { refusal: PREVIEW_MAKER_TEXT.tooLargeSource };
  return { kind };
}

/**
 * A typed film moment as seconds: a finite number of at least 0, else 0. A
 * decimal comma counts as a decimal point (`2,5` is 2.5).
 */
export function momentSeconds(typed: string): number {
  const value = Number(typed.trim().replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** A film's moment as the moment box shows it: seconds, to the millisecond (v1.51.2). */
export function previewMomentText(seconds: number): string {
  return String(Math.round(seconds * 1000) / 1000);
}

/** An entity tag without its weak prefix and quotes, for comparing two forms of it. */
function bareEntityTag(tag: string): string {
  return tag.trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
}

/**
 * Whether the download's answer is the object the details described, read
 * from its status and headers before its body:
 *
 * - status 200 (v1.51.2): no range is asked for, so a partial or any other
 *   answer is not the file;
 * - the same kind by its own `Content-Type` (a file of no picture is refused,
 *   and a film answer to an image or PDF download is a changed file: films
 *   are never downloaded);
 * - a `Content-Length` within the limit and equal to the stored size, when
 *   the answer has no content coding (or `identity`). Under a coding
 *   (v1.51.2) the stated length is the coded one, not the file's, so it is
 *   not compared: the bytes are counted as they arrive and must come to the
 *   stored size (`preview-image-maker.tsx`). A length left out is not
 *   compared either, for the same reason;
 * - the stored entity tag, with quotes and `W/` ignored. When the details
 *   gave one, the answer must carry it (v1.51.2): the Worker always sends
 *   it, so an answer without one is not the Worker's word on this file.
 *
 * Returns the fixed text to show, or null when the answer may be read.
 */
export function previewSourceAnswerProblem(
  answer: { status: number; headers: Headers },
  expected: { kind: 'image' | 'pdf'; key: string; size: number; etag?: unknown },
): PreviewMakerText | null {
  const { status, headers } = answer;
  if (status !== 200) return PREVIEW_MAKER_TEXT.sourceChanged;
  const answered = previewSourceDecision(
    headers.get('Content-Type') ?? undefined,
    expected.key,
    expected.size,
  );
  if ('refusal' in answered) return answered.refusal;
  if (answered.kind !== expected.kind) return PREVIEW_MAKER_TEXT.sourceChanged;
  const coding = headers.get('Content-Encoding')?.trim().toLowerCase() ?? '';
  const length = headers.get('Content-Length');
  if (length !== null && (coding === '' || coding === 'identity')) {
    const bytes = /^\d+$/.test(length.trim()) ? Number(length) : Number.NaN;
    if (!Number.isSafeInteger(bytes)) return PREVIEW_MAKER_TEXT.sourceChanged;
    if (bytes > PREVIEW_SOURCE_MAX_BYTES) return PREVIEW_MAKER_TEXT.tooLargeSource;
    if (bytes !== expected.size) return PREVIEW_MAKER_TEXT.sourceChanged;
  }
  if (typeof expected.etag === 'string' && expected.etag !== '') {
    const tag = headers.get('ETag');
    if (tag === null || bareEntityTag(tag) !== bareEntityTag(expected.etag)) {
      return PREVIEW_MAKER_TEXT.sourceChanged;
    }
  }
  return null;
}

/**
 * The fixed text for a storage API refusal: the API's own
 * message can carry an object key or a bucket name, so it is never shown.
 * The text depends on which request was refused:
 *
 * - `source`, reading the route's file (its details or its bytes): 404 is the
 *   missing file; anything else (a 400, the dashboard gate's 403, a 5xx) is
 *   the generic `failed`.
 * - `film`, asking for a film's media address (v1.49.0): 404 is the missing
 *   file, 413 a film too large to open; 400 (the file is no longer a film,
 *   or its bucket takes no addresses) and 403 (the dashboard gate) are
 *   `filmRefused`; anything else is `failed`. A refused film load itself has
 *   no status the page can read: it is `videoUnreadable`
 *   (`preview-image-canvas.ts`).
 * - `upload`, storing the made image: the two 409s keep their texts (an image
 *   in use; the "object exists" conflict, whose same-image reuse the maker
 *   tries first); 403 and 404 (a read-only bucket, a bucket the Worker does
 *   not know) are `notAllowed`; 400, 413 and 415 are `refusedKey`; anything
 *   else is `failed`.
 */
export function apiRefusalText(
  request: 'source' | 'film' | 'upload',
  status: number,
  code: string | undefined,
): PreviewMakerText {
  if (request === 'source') {
    return status === 404 ? PREVIEW_MAKER_TEXT.missingFile : PREVIEW_MAKER_TEXT.failed;
  }
  if (request === 'film') {
    if (status === 404) return PREVIEW_MAKER_TEXT.missingFile;
    if (status === 413) return PREVIEW_MAKER_TEXT.tooLargeSource;
    if (status === 400 || status === 403) return PREVIEW_MAKER_TEXT.filmRefused;
    return PREVIEW_MAKER_TEXT.failed;
  }
  if (status === 409 && code === 'STORE_PREVIEW_IMAGE_IN_USE') return PREVIEW_MAKER_TEXT.imageInUse;
  if (status === 409 && code === 'STORE_OBJECT_EXISTS') return PREVIEW_MAKER_TEXT.conflict;
  if (status === 403 || status === 404) return PREVIEW_MAKER_TEXT.notAllowed;
  if (status === 400 || status === 413 || status === 415) return PREVIEW_MAKER_TEXT.refusedKey;
  return PREVIEW_MAKER_TEXT.failed;
}

/**
 * Encode at each quality in turn until the result is at most `maxBytes`:
 * the first that fits, with its quality, or null when even the lowest does
 * not (or the encoder gives nothing).
 */
export async function encodeWithinLimit(
  encode: (quality: number) => Promise<Blob | null>,
  maxBytes = PREVIEW_IMAGE_MAX_BYTES,
  qualities: readonly number[] = PREVIEW_JPEG_QUALITIES,
): Promise<{ blob: Blob; quality: number } | null> {
  for (const quality of qualities) {
    const blob = await encode(quality);
    if (blob && blob.size > 0 && blob.size <= maxBytes) return { blob, quality };
  }
  return null;
}

/** The first 16 hex digits (64 bits) of the SHA-256 of `bytes`. */
export async function shortContentHash(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The key a made image is uploaded under: `previews/<route path as a
 * slug>-<hash>.jpg`, in the server's normalised form (lowercase kebab), so
 * the upload stores it unchanged. A different image has a different hash, so
 * it never overwrites an image another route may still show.
 */
export function previewImageKeyFor(routePath: string, hash: string): string {
  const slug = routePath.replace(/\*/g, '').split('/').filter(Boolean).join('-');
  return normalizeR2Key(`previews/${slug || 'root'}-${hash}.jpg`);
}

/**
 * The buckets a made image may be uploaded to: every preview image bucket
 * (`previewImageBuckets()`, the file buckets with an R2 custom domain) that
 * is not read-only. One admin key writes every bucket, so there is no
 * per-person rule. Read from the map each call, as the shared rules are: with
 * the template's empty map there are none, and the route form does not
 * offer the maker.
 */
export function previewUploadBuckets(): string[] {
  return previewImageBuckets().filter(
    bucket => !(READ_ONLY_BUCKETS as readonly string[]).includes(bucket),
  );
}

/**
 * The bucket a made image goes to by default: the file's own bucket when a
 * preview image may come from it and it can be uploaded to, else null (the
 * operator chooses).
 */
export function defaultPreviewImageBucket(
  fileBucket: string,
  uploadBuckets: readonly string[] = previewUploadBuckets(),
): string | null {
  return isPreviewImageBucket(fileBucket) && uploadBuckets.includes(fileBucket) ? fileBucket : null;
}
