/**
 * Signed media addresses for the storage download (v1.49.0).
 *
 * The dashboard's preview image maker draws one frame of a route's film in the
 * browser. A `<video src>` cannot send the dashboard's `X-Bifrost-Dashboard`
 * header, which the dashboard nginx requires on every `/api` call before it
 * adds the admin key (`admin/nginx.conf.template`, the `/api` gate). So the
 * dashboard asks `POST /api/storage/:bucket/media-address` (an ordinary gated
 * call) for an address of ONE object, and nginx lets exactly one request shape
 * through without the header: a same-origin video GET or HEAD of the download
 * carrying only `?media=<token>`. The media element then loads the film with
 * Range requests instead of downloading the whole file.
 *
 * The token is `m1.<exp>.<b64url(version)>.<b64url(HMAC-SHA256)>`. The MAC
 * covers, as one JSON array (no delimiter ambiguity): the format, the bucket,
 * the key, the object's R2 `version` (unique per upload, so a re-upload of the
 * same bytes is another version) and the expiry. The address binds the
 * object and the expiry.
 *
 * Key: HKDF-SHA256 from the Worker's existing `ADMIN_API_KEY` (no new
 * secret) with a label used for nothing else
 * (`MEDIA_KEY_INFO`), so the MAC key is never the admin key itself and a
 * token reveals nothing about it. Rotating the admin key ends only the
 * addresses outstanding at that moment: each lives
 * `MEDIA_ADDRESS_TTL_SECONDS`, and the dashboard asks for a new one for every
 * frame it draws.
 */

const encoder = new TextEncoder();

/** The query parameter carrying the token on the storage download. */
export const MEDIA_TOKEN_PARAM = 'media';

/**
 * Lifetime of an address: 120 seconds. The dashboard asks for a fresh one for
 * every frame it draws, and loading plus seeking a film is bounded by two
 * 20-second waits in the maker, so two minutes covers one drawing with
 * room to spare while keeping a leaked address short-lived. Issue and use are
 * both judged by the Worker's clock.
 */
export const MEDIA_ADDRESS_TTL_SECONDS = 120;

const TOKEN_VERSION = 'm1';
/** HKDF label: used for this purpose only. */
export const MEDIA_KEY_INFO = 'bifrost-router/storage-media-address/v1';
const MEDIA_KEY_SALT = 'bifrost-router/media-address-salt/v1';
/** Longer tokens are refused unread (the dashboard nginx admits no longer one either). */
export const MAX_MEDIA_TOKEN_LENGTH = 512;
/** An R2 object version id is a short opaque string (32 hex today). */
const MAX_VERSION_LENGTH = 128;
const B64URL = /^[A-Za-z0-9_-]+$/;
const EXPIRY = /^[1-9][0-9]{0,11}$/;

/** What an address is bound to. */
export interface MediaBinding {
  bucket: string;
  /** The object key exactly as the download receives it (sanitised). */
  key: string;
  /** The R2 `version` of the object the address serves. */
  version: string;
}

function bytesToB64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(value: string): Uint8Array | null {
  if (!B64URL.test(value)) return null;
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, ch => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

let cachedKey: { secret: string; key: CryptoKey } | null = null;

/** The HMAC key derived from `secret` for media addresses (memoised per secret). */
async function mediaKey(secret: string): Promise<CryptoKey> {
  if (cachedKey?.secret === secret) return cachedKey.key;
  const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveKey',
  ]);
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(MEDIA_KEY_SALT),
      info: encoder.encode(MEDIA_KEY_INFO),
    },
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
  cachedKey = { secret, key };
  return key;
}

function signedBytes(binding: MediaBinding, exp: number): Uint8Array {
  return encoder.encode(
    JSON.stringify([TOKEN_VERSION, binding.bucket, binding.key, binding.version, exp]),
  );
}

/** Sign an address token for `binding`, valid from `nowMs` for the lifetime. */
export async function issueMediaToken(
  secret: string,
  binding: MediaBinding,
  nowMs: number,
): Promise<{ token: string; expiresAt: number }> {
  const exp = Math.floor(nowMs / 1000) + MEDIA_ADDRESS_TTL_SECONDS;
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', await mediaKey(secret), signedBytes(binding, exp)),
  );
  const version = bytesToB64url(encoder.encode(binding.version));
  return {
    token: `${TOKEN_VERSION}.${exp}.${version}.${bytesToB64url(mac)}`,
    expiresAt: exp * 1000,
  };
}

/** A token's readable parts, or null when it is not of the token's shape. */
export interface ParsedMediaToken {
  exp: number;
  version: string;
  mac: Uint8Array;
}

/** Read a token's shape only: no key, no clock. */
export function parseMediaToken(token: string): ParsedMediaToken | null {
  if (token.length > MAX_MEDIA_TOKEN_LENGTH) return null;
  const parts = token.split('.');
  const [format, expiry, versionPart, macPart] = parts;
  if (
    parts.length !== 4 ||
    format !== TOKEN_VERSION ||
    expiry === undefined ||
    !EXPIRY.test(expiry) ||
    versionPart === undefined ||
    macPart === undefined
  ) {
    return null;
  }
  const versionBytes = b64urlToBytes(versionPart);
  const mac = b64urlToBytes(macPart);
  if (!versionBytes || versionBytes.length === 0 || versionBytes.length > MAX_VERSION_LENGTH) {
    return null;
  }
  if (!mac || mac.length !== 32) return null;
  let version: string;
  try {
    version = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(versionBytes);
  } catch {
    return null;
  }
  return { exp: Number(expiry), version, mac };
}

/**
 * Clock grace on the expiry's upper bound: an address checked by another
 * isolate whose clock is a little behind the issuer's is still current.
 */
export const MEDIA_ADDRESS_CLOCK_GRACE_SECONDS = 5;

/**
 * Whether a parsed token is still within its lifetime at `nowMs`. An expiry
 * further ahead than one lifetime (plus the clock grace) was never issued by
 * this code and is refused too.
 */
export function mediaTokenIsCurrent(parsed: ParsedMediaToken, nowMs: number): boolean {
  const nowSec = Math.floor(nowMs / 1000);
  return (
    parsed.exp > nowSec &&
    parsed.exp <= nowSec + MEDIA_ADDRESS_TTL_SECONDS + MEDIA_ADDRESS_CLOCK_GRACE_SECONDS
  );
}

/**
 * Verify a parsed token's MAC for the bucket and key, with the object version
 * the token itself carries (the download then requires the object it reads to
 * have that version). Constant-time (WebCrypto `verify`).
 */
export async function verifyMediaToken(
  secret: string,
  parsed: ParsedMediaToken,
  target: Omit<MediaBinding, 'version'>,
): Promise<boolean> {
  return crypto.subtle.verify(
    'HMAC',
    await mediaKey(secret),
    new Uint8Array(parsed.mac),
    signedBytes({ ...target, version: parsed.version }, parsed.exp),
  );
}

/** Reset the derived-key memo — test-only. */
export function resetMediaKeyForTesting(): void {
  cachedKey = null;
}
