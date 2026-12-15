/**
 * Stored object fields as read from the network (v1.49.0): unvalidated data,
 * so a reader takes only a value of the expected shape and treats anything
 * else as unknown. The stored content type's guard is the shared
 * `storedContentTypeOf` (`@bifrost/shared`).
 */

/** A stored size a size limit can trust: a finite, non-negative number. */
export function knownSize(size: unknown): size is number {
  return typeof size === 'number' && Number.isFinite(size) && size >= 0;
}
