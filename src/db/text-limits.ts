import { MAX_ROUTE_TARGET_LENGTH } from '@bifrost/shared';

/**
 * The most text one visit may leave in the database, in UTF-16 units. A request
 * can carry a 16 KB address and 128 KB of headers, and its row is kept until
 * somebody deletes it. The limits are far above anything ordinary traffic sends.
 */
export const TEXT_LIMITS = {
  /** RFC 1035 allows a host name 253 characters. */
  domain: 253,
  /** A path, a slug or an R2 object key. */
  path: 1024,
  /** What a route may store as its target. */
  target: MAX_ROUTE_TARGET_LENGTH,
  queryString: 2048,
  referrer: 1024,
  userAgent: 512,
  ipAddress: 64,
  /** A short label: a country, a city, a time zone, a content type. */
  label: 255,
} as const;

/** At most `maxLength` UTF-16 units of `value`, never half of a character made of two. */
export function cutText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const splitsPair = /[\uD800-\uDBFF]/.test(value.charAt(maxLength - 1));
  return value.slice(0, splitsPair ? maxLength - 1 : maxLength);
}
