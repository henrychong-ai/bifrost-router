/**
 * The picture of a file on its link's card: the first page of a PDF or a moment
 * of a film. It is drawn in the dashboard, seen there by the person who saves the
 * link, and stored beside the file only when that person agrees.
 *
 * OFF by default, and on per domain: {@link AUTOMATIC_PICTURE_DOMAINS}.
 *
 * Its name says which file it is of and which image it is:
 * `previews/auto/v2-<file>-<background>-<image>.jpg`. So a picture of an earlier
 * file, or of another one, is known by its name and left out, whoever changed the
 * file; and no other image can ever stand at a name that somebody agreed to.
 *
 * One module for the Worker (what is stored, served, and goes with a file) and the
 * dashboard (what is drawn and shown).
 */

import {
  type AutomaticCardKind,
  automaticPreview,
  mayHaveAutomaticCard,
} from './automatic-card.js';
import {
  AUTOMATIC_PICTURE_FOLDER,
  isAutomaticPictureKey,
  isCardEligibleFile,
  isPreviewImageBucket,
  isServableImageRef,
  PREVIEW_DEFAULT_IMAGES,
  type PreviewDefaultImages,
  type PreviewImageRef,
  type RoutePreviewFields,
  type ServablePreview,
} from './link-preview.js';

/**
 * The domains whose cards may show a picture of the link's file. OPERATOR
 * CONFIGURATION, shipped empty: no part of a file is published.
 *
 * Naming a domain here does not publish anything by itself: the route dialog then
 * offers the picture, and asks before each one is stored. But a page of a document
 * then lies at a public address and is shown in every chat its link is posted in,
 * to people who never open the link. Leave out a domain that serves files not meant
 * for that. The file's bucket needs a custom domain (`R2_BUCKET_CUSTOM_DOMAINS`).
 * Taking a domain out again hides its pictures at once; it deletes none.
 */
export const AUTOMATIC_PICTURE_DOMAINS: readonly string[] = [];

/** Whether cards of links on `host` may show a picture of the file at all. */
export const automaticPicturesOn = (host: string): boolean =>
  AUTOMATIC_PICTURE_DOMAINS.includes(host);

/**
 * Whether a link on `host` has a card that a picture of its file can be on: one
 * somebody wrote, or the automatic one, on a domain with pictures. A link that can have
 * none any more drops its picture when it is saved.
 */
export function hasCardForPicture(
  route: Parameters<typeof mayHaveAutomaticCard>[0] & { bucket?: string | undefined },
  host: string,
): boolean {
  return (
    automaticPicturesOn(host) &&
    isPreviewImageBucket(route.bucket ?? 'files') &&
    !route.previewMode &&
    (route.previewTitle ? isCardEligibleFile(route, '') : mayHaveAutomaticCard(route, host))
  );
}

/**
 * Whether the image a link names lies in the bucket of its file, as a picture of that
 * file does: only there is it removed with the file.
 */
export const isPictureBesideFile = (route: {
  bucket?: string | undefined;
  previewImageBucket?: string | undefined;
}): boolean => route.previewImageBucket === (route.bucket ?? 'files');

/** The first 16 hexadecimal digits of the SHA-256 of `data`. */
async function shortHash(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest).subarray(0, 8), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

/** What the names of all pictures of the file with this R2 ETag start with. */
export async function automaticPicturePrefix(etag: string): Promise<string> {
  return `${AUTOMATIC_PICTURE_FOLDER}v2-${await shortHash(new TextEncoder().encode(etag))}-`;
}

/** The name of `image`, a picture of that file on a `#RRGGBB` background. */
export async function automaticPictureKey(
  etag: string,
  background: string,
  image: ArrayBuffer,
): Promise<string> {
  const colour = background.replace('#', '').toLowerCase();
  return `${await automaticPicturePrefix(etag)}${colour}-${await shortHash(image)}.jpg`;
}

/** Whether `image` is the very one that `key`, the name of a picture, was given to. */
export const isPictureNamed = async (key: string, image: ArrayBuffer): Promise<boolean> =>
  key.endsWith(`-${await shortHash(image)}.jpg`);

/**
 * The picture a stored link on `host` names, where it may be shown at all, or null.
 * Whether it is one of the link's file as it is now, the caller asks
 * {@link automaticPicturePrefix} with the file's ETag.
 */
export function storedAutomaticPicture(
  route: RoutePreviewFields & { bucket?: string | undefined },
  host: string,
): PreviewImageRef | null {
  if (!automaticPicturesOn(host) || route.previewMode) return null;
  if (!isAutomaticPictureKey(route.previewImageKey) || !isPictureBesideFile(route)) return null;
  const picture = {
    bucket: route.previewImageBucket ?? '',
    key: route.previewImageKey,
    width: route.previewImageWidth ?? 0,
    height: route.previewImageHeight ?? 0,
  };
  return isServableImageRef(picture) ? picture : null;
}

/**
 * The preview of a file link: the one somebody wrote (`written`, its servable form),
 * else the automatic one, or null. `picture` is the picture that fits the file, if any:
 * it stands in for the one the link names, so one that does not fit leaves the card
 * with the domain's default image. `automatic`: nobody wrote the card.
 */
export function linkCardPreview(
  route: Parameters<typeof automaticPreview>[0],
  written: ServablePreview | null,
  host: string,
  contentType: string,
  picture: PreviewImageRef | null,
  defaults: PreviewDefaultImages = PREVIEW_DEFAULT_IMAGES,
): { preview: ServablePreview; automatic: AutomaticCardKind | null } | null {
  if (written) {
    if (!isAutomaticPictureKey(written.image?.key)) return { preview: written, automatic: null };
    const { image: _named, ...text } = written;
    return { preview: picture ? { ...text, image: picture } : text, automatic: null };
  }
  const automatic = automaticPreview(route, host, contentType, defaults);
  if (!automatic) return null;
  const { kind, ...text } = automatic;
  return { preview: picture ? { ...text, image: picture } : text, automatic: kind };
}
