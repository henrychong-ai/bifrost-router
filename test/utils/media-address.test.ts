/**
 * Media address tokens (v1.49.0). The binding is the bucket, the key, the R2
 * version and the expiry; the key is derived from ADMIN_API_KEY, so the
 * derivation's separation from the key itself is pinned.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  issueMediaToken,
  MEDIA_ADDRESS_CLOCK_GRACE_SECONDS,
  MEDIA_ADDRESS_TTL_SECONDS,
  MEDIA_KEY_INFO,
  type MediaBinding,
  mediaTokenIsCurrent,
  parseMediaToken,
  resetMediaKeyForTesting,
  verifyMediaToken,
} from '../../src/utils/media-address';

const SECRET = 'test-media-admin-key-0123456789abcdef'; // gitleaks:allow
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const BINDING: MediaBinding = {
  bucket: 'files',
  key: 'films/20261128-film.mp4',
  version: 'version-0123456789abcdef',
};
const { version: _version, ...TARGET } = BINDING;

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

async function issued() {
  const { token, expiresAt } = await issueMediaToken(SECRET, BINDING, NOW);
  const parsed = parseMediaToken(token);
  if (!parsed) throw new Error('issued token did not parse');
  return { token, expiresAt, parsed };
}

describe('media address tokens (v1.49.0)', () => {
  beforeEach(() => resetMediaKeyForTesting());

  it('issues a token of the documented shape that verifies for its binding', async () => {
    const { token, expiresAt, parsed } = await issued();
    expect(token).toMatch(/^m1\.\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(expiresAt).toBe(NOW + MEDIA_ADDRESS_TTL_SECONDS * 1000);
    expect(parsed.version).toBe(BINDING.version);
    expect(await verifyMediaToken(SECRET, parsed, TARGET)).toBe(true);
    // Neither the admin key nor the object key is in the token
    expect(token).not.toContain(SECRET);
    expect(token).not.toContain('films');
  });

  it.each([
    ['bucket', { bucket: 'assets' }],
    ['key', { key: 'films/other.mp4' }],
    ['key in another case', { key: 'films/20261128-FILM.mp4' }],
  ])('refuses a token presented for another %s', async (_label, change) => {
    const { parsed } = await issued();
    expect(await verifyMediaToken(SECRET, parsed, { ...TARGET, ...change })).toBe(false);
  });

  it('refuses a token whose version, expiry or MAC was altered, or another key', async () => {
    const { token, parsed } = await issued();
    const [, exp, version, mac] = token.split('.');
    const otherVersion = parseMediaToken(
      `m1.${exp}.${b64url(new TextEncoder().encode('ffffffffffffffffffffffffffffffff'))}.${mac}`,
    );
    const laterExp = parseMediaToken(`m1.${Number(exp) + 1}.${version}.${mac}`);
    const macBytes = new Uint8Array(parsed.mac);
    macBytes[0] = (macBytes[0] ?? 0) ^ 1;
    expect(otherVersion && (await verifyMediaToken(SECRET, otherVersion, TARGET))).toBe(false);
    expect(laterExp && (await verifyMediaToken(SECRET, laterExp, TARGET))).toBe(false);
    expect(await verifyMediaToken(SECRET, { ...parsed, mac: macBytes }, TARGET)).toBe(false);
    expect(await verifyMediaToken(`${SECRET}-rotated`, parsed, TARGET)).toBe(false);
    // The memo follows the key: the original still verifies afterwards
    expect(await verifyMediaToken(SECRET, parsed, TARGET)).toBe(true);
  });

  it('signs with a key derived for this purpose, never the admin key itself', async () => {
    const { parsed } = await issued();
    const signed = new TextEncoder().encode(
      JSON.stringify(['m1', BINDING.bucket, BINDING.key, BINDING.version, parsed.exp]),
    );
    const raw = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(SECRET),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const withAdminKey = new Uint8Array(await crypto.subtle.sign('HMAC', raw, signed));
    expect(await verifyMediaToken(SECRET, { ...parsed, mac: withAdminKey }, TARGET)).toBe(false);
    // The label is this repository's own, used for nothing else
    expect(MEDIA_KEY_INFO).toBe('bifrost-router/storage-media-address/v1');
  });

  it('is current only within its lifetime, with a small grace for a slower clock', async () => {
    const { parsed } = await issued();
    expect(mediaTokenIsCurrent(parsed, NOW)).toBe(true);
    expect(mediaTokenIsCurrent(parsed, NOW + (MEDIA_ADDRESS_TTL_SECONDS - 1) * 1000)).toBe(true);
    expect(mediaTokenIsCurrent(parsed, NOW + MEDIA_ADDRESS_TTL_SECONDS * 1000)).toBe(false);
    // A checker whose clock is behind the issuer's, within the grace
    const grace = MEDIA_ADDRESS_CLOCK_GRACE_SECONDS * 1000;
    expect(mediaTokenIsCurrent(parsed, NOW - grace)).toBe(true);
    // An expiry further ahead than one lifetime plus the grace was never issued
    expect(mediaTokenIsCurrent(parsed, NOW - grace - 1000)).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['too long', `m1.1.${'a'.repeat(600)}.b`],
    ['three parts', 'm1.1.abc'],
    ['five parts', `m1.1764158400.YWJj.${'A'.repeat(43)}.x`],
    ['another version', 'm2.1764158400.YWJj.AAAA'],
    ['a non-numeric expiry', 'm1.soon.YWJj.AAAA'],
    ['a zero-padded expiry', 'm1.0123.YWJj.AAAA'],
    ['a version that is not base64url', 'm1.1764158400.a+b.AAAA'],
    ['a version of impossible base64 length', `m1.1764158400.a.${'A'.repeat(43)}`],
    ['an empty version', `m1.1764158400..${'A'.repeat(43)}`],
    [
      'a version that is not UTF-8',
      `m1.1764158400.${b64url(new Uint8Array([0xff]))}.${'A'.repeat(43)}`,
    ],
    [
      'an over-long version',
      `m1.1764158400.${b64url(new Uint8Array(129).fill(97))}.${'A'.repeat(43)}`,
    ],
    ['a short MAC', 'm1.1764158400.YWJj.AAAA'],
  ])('does not parse %s', (_label, token) => {
    expect(parseMediaToken(token)).toBeNull();
  });
});
