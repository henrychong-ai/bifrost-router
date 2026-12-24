/**
 * The response headers a caller may store with an R2 object, with their length caps.
 */

const OBJECT_HEADER_LIMITS = {
  /** The longest Office type is 73 characters */
  contentType: 256,
  cacheControl: 256,
  /** A file name and its encoded form */
  contentDisposition: 1024,
} as const;
export type ObjectHeaderName = keyof typeof OBJECT_HEADER_LIMITS;
export const OBJECT_HEADER_NAMES = ['contentType', 'cacheControl', 'contentDisposition'] as const;

/**
 * Why `value` may not be stored as an R2 object's `name` header, or null: over
 * its cap, or with a control character. A fixed text, never the value. Ask it
 * only of a value a caller sends as new: one already stored is kept as it is.
 * An empty value is fine; it clears the header.
 */
export function objectHeaderError(name: ObjectHeaderName, value: string): string | null {
  const limit = OBJECT_HEADER_LIMITS[name];
  return value.length > limit || /\p{Cc}/u.test(value)
    ? `${name} must be at most ${limit} characters, without control characters`
    : null;
}
