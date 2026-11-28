import type { MediaGrant } from '../types';
import { isValidR2Bucket } from '../types';
import { CodedHTTPException } from '../utils/coded-http-exception';
import {
  MEDIA_TOKEN_PARAM,
  mediaTokenIsCurrent,
  parseMediaToken,
  verifyMediaToken,
} from '../utils/media-address';

/** The machine code of every refused media address. */
export const MEDIA_ADDRESS_INVALID = 'AUTH_MEDIA_ADDRESS_INVALID';

/**
 * The one answer to every refused media address (v1.49.0): expired,
 * altered, for another object or version,
 * not a film or over the size limit, gone, not a same-origin video request,
 * another method or path, or another query parameter beside it. It names
 * nothing, so it tells a caller nothing about why.
 */
export const MEDIA_ADDRESS_REFUSED_MESSAGE = 'This media address is not valid.';

/** Why an address was refused: a fixed word for the log line, never a value. */
export type MediaRefusalReason =
  | 'method'
  | 'path'
  | 'query'
  | 'malformed'
  | 'expired'
  | 'fetch'
  | 'bucket'
  | 'signature'
  | 'gone'
  | 'version'
  | 'type';

/**
 * Refuse a media address with the fixed 403, logging only the reason word
 * (the log rule: never the token, the key or the URL).
 */
export function refuseMediaAddress(reason: MediaRefusalReason): never {
  console.warn(JSON.stringify({ level: 'warn', message: 'media-address-refused', reason }));
  throw new CodedHTTPException(403, MEDIA_ADDRESS_INVALID, MEDIA_ADDRESS_REFUSED_MESSAGE);
}

/**
 * Whether this /api request carries a `media` query parameter at all (any
 * method, any path, any number of them). Every such request is judged by the
 * media-address rule alone: it is served only as the one film its address
 * names, or refused. The dashboard nginx judges the same requests by its own
 * media rule (`$bifrost_media_request`), and lets through without the
 * dashboard header only a query of exactly one `media=<token>`.
 */
export function hasMediaParameter(url: URL): boolean {
  return url.searchParams.has(MEDIA_TOKEN_PARAM);
}

/** `/api/storage/<bucket>/objects/<key…>`, from the URL's own (undecoded) path. */
const DOWNLOAD_PATH = /^\/api\/storage\/([^/]+)\/objects\/(.+)$/;

function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * Check a media-address request (v1.49.0) and return what it may read. It
 * runs AFTER the admin key check, which is unchanged: the dashboard nginx
 * adds the key to every /api request it forwards, this one included, so the
 * address does not replace the key; it narrows what a keyed request that the
 * nginx media rule let through may read.
 *
 * In order: GET or HEAD only; the URL's path must be the storage download of
 * a catalogue bucket (never `bifrost-backups`) and its query the one `media`
 * parameter; the token's shape and expiry; a same-origin video load
 * (`Sec-Fetch-Dest: video`, `Sec-Fetch-Site: same-origin`, which nginx also
 * requires and forwards), so a navigation, a script or style load, or a
 * request from another site never reaches the object; the MAC (constant
 * time) over the URL's bucket and key and the token's version and expiry.
 * Every refusal is the one fixed 403. The download then requires the object
 * to still be a film within the size limit at that version.
 */
export async function authenticateMediaAddress(request: {
  method: string;
  url: URL;
  header: (name: string) => string | undefined;
  /** The Worker's `ADMIN_API_KEY`, from which the MAC key is derived. */
  adminKey: string | undefined;
}): Promise<MediaGrant> {
  const { method, url, header } = request;
  if (method !== 'GET' && method !== 'HEAD') return refuseMediaAddress('method');

  const match = DOWNLOAD_PATH.exec(url.pathname);
  const bucket = match?.[1] === undefined ? null : decoded(match[1]);
  const key = match?.[2] === undefined ? null : decoded(match[2]);
  if (!bucket || !key) return refuseMediaAddress('path');

  // The address itself and nothing else: no second selector (a `domain`, a
  // repeated `media`) reaches the checks below or the download
  const params = url.searchParams;
  if (
    [...params.keys()].some(name => name !== MEDIA_TOKEN_PARAM) ||
    params.getAll(MEDIA_TOKEN_PARAM).length !== 1
  ) {
    return refuseMediaAddress('query');
  }

  // Shape and clock first: no key work for a token that cannot pass
  const parsed = parseMediaToken(params.get(MEDIA_TOKEN_PARAM) ?? '');
  if (!parsed) return refuseMediaAddress('malformed');
  if (!mediaTokenIsCurrent(parsed, Date.now())) return refuseMediaAddress('expired');

  if (header('Sec-Fetch-Dest') !== 'video' || header('Sec-Fetch-Site') !== 'same-origin') {
    return refuseMediaAddress('fetch');
  }

  if (!isValidR2Bucket(bucket)) return refuseMediaAddress('bucket');

  // The admin key check ran before this, so the key is set
  const secret = request.adminKey;
  if (!secret || !(await verifyMediaToken(secret, parsed, { bucket, key }))) {
    return refuseMediaAddress('signature');
  }

  return { bucket, key, version: parsed.version };
}
