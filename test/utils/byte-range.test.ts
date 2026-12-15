import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { isR2InvalidRange, parseByteRange } from '../../src/utils/byte-range';

describe('parseByteRange (v1.49.0)', () => {
  it.each([
    ['bytes=0-3', 10, { kind: 'range', offset: 0, length: 4 }],
    ['bytes=2-', 10, { kind: 'range', offset: 2, length: 8 }],
    ['bytes=5-100', 10, { kind: 'range', offset: 5, length: 5 }],
    ['bytes=9-9', 10, { kind: 'range', offset: 9, length: 1 }],
    ['bytes=-3', 10, { kind: 'range', offset: 7, length: 3 }],
    ['bytes=-30', 10, { kind: 'range', offset: 0, length: 10 }],
    ['Bytes = 1 - 2', 10, { kind: 'range', offset: 1, length: 2 }],
    ['  bytes=0-0  ', 10, { kind: 'range', offset: 0, length: 1 }],
  ])('%s of %i bytes is a range', (header, size, expected) => {
    expect(parseByteRange(header, size)).toEqual(expected);
  });

  it.each([
    ['bytes=10-', 10],
    ['bytes=10-20', 10],
    [`bytes=${'9'.repeat(40)}-`, 10],
    ['bytes=-0', 10],
    ['bytes=-5', 0],
    ['bytes=0-', 0],
  ])('%s of %i bytes is unsatisfiable', (header, size) => {
    expect(parseByteRange(header, size)).toEqual({ kind: 'unsatisfiable' });
  });

  it.each([
    'bytes=-',
    'bytes=5-2',
    'bytes=0-1,4-5',
    'items=0-1',
    'bytes 0-1',
    'bytes=a-b',
    '',
    `bytes=0-${'1'.repeat(200)}`,
  ])('%j is ignored (served whole)', header => {
    expect(parseByteRange(header, 10)).toEqual({ kind: 'none' });
  });
});

describe('isR2InvalidRange (v1.49.0)', () => {
  it("recognises the runtime's own error for a range past the end", async () => {
    await env.FILES_BUCKET.put('range-probe.bin', 'abc');
    try {
      const error = await env.FILES_BUCKET.get('range-probe.bin', {
        range: { offset: 10, length: 2 },
      }).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(Error);
      expect(isR2InvalidRange(error)).toBe(true);
    } finally {
      await env.FILES_BUCKET.delete('range-probe.bin');
    }
  });

  it.each([
    new Error('get: Internal error (10001)'),
    new Error('The requested range is not satisfiable'),
    new Error('get: (10039) then more'),
    new TypeError('network connection lost'),
    'get: The requested range is not satisfiable (10039)',
    null,
  ])('does not take %j for it', error => {
    expect(isR2InvalidRange(error)).toBe(false);
  });
});
