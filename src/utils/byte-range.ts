/**
 * A single `Range: bytes=` request read against an object's size (RFC 9110
 * §14.1.2), for the Admin API storage download (v1.49.0). The public serving
 * handler hands the header to R2 instead; the download decides itself, so that
 * an unsatisfiable range is a 416 and the rest of the header's grammar has one
 * reading.
 *
 *  - `none`: no usable range (absent, another unit, several ranges, a
 *    malformed or reversed range, or an over-long header). RFC 9110 lets a
 *    server ignore such a Range and send the whole representation (200).
 *  - `unsatisfiable`: a well-formed range that selects no byte of this object
 *    (first byte at or past the end, a zero-length suffix, an empty object):
 *    416, whose Content-Range names only the object's size.
 *  - `range`: the absolute offset and length to serve as a 206.
 */
export type ByteRange =
  | { kind: 'none' }
  | { kind: 'unsatisfiable' }
  | { kind: 'range'; offset: number; length: number };

/** Longer headers are not read (served whole). */
const MAX_RANGE_HEADER_LENGTH = 200;
const SINGLE_BYTE_RANGE = /^bytes[ \t]*=[ \t]*([0-9]*)[ \t]*-[ \t]*([0-9]*)$/i;

const NONE: ByteRange = { kind: 'none' };
const UNSATISFIABLE: ByteRange = { kind: 'unsatisfiable' };

export function parseByteRange(header: string, size: number): ByteRange {
  if (header.length > MAX_RANGE_HEADER_LENGTH) return NONE;
  const match = SINGLE_BYTE_RANGE.exec(header.trim());
  if (!match) return NONE;
  const [, first, last] = match;
  if (first === '' && last === '') return NONE;

  if (first === '') {
    // Suffix range: the last N bytes
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return UNSATISFIABLE;
    const length = Math.min(suffix, size);
    return { kind: 'range', offset: size - length, length };
  }

  const start = Number(first);
  if (last !== '' && Number(last) < start) return NONE;
  if (start >= size) return UNSATISFIABLE;
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  return { kind: 'range', offset: start, length: end - start + 1 };
}

/**
 * Whether a thrown R2 read error is R2's refusal of a range the object cannot
 * satisfy: R2 error code 10039 (InvalidRange). The Workers R2 binding throws a
 * plain `Error` whose message ends with the code, as in
 * `get: The requested range is not satisfiable (10039)` (identified by reading
 * the runtime's own error for an offset past the end; checked by
 * `test/utils/byte-range.test.ts`). Every other
 * error is not this.
 */
export function isR2InvalidRange(error: unknown): boolean {
  return error instanceof Error && error.message.endsWith('(10039)');
}
