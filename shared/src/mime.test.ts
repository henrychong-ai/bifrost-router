import { describe, expect, it } from 'vitest';
import {
  getContentTypeFromKey,
  mediaVideoType,
  PREVIEW_SOURCE_MAX_BYTES,
  storedContentTypeOf,
} from './mime.js';

describe('storedContentTypeOf (v1.49.0)', () => {
  it('keeps a non-empty string and nothing else', () => {
    expect(storedContentTypeOf('application/pdf')).toBe('application/pdf');
    for (const value of ['', 42, null, undefined, {}, ['video/mp4'], true]) {
      expect(storedContentTypeOf(value)).toBeUndefined();
    }
  });
});

describe('mediaVideoType (v1.49.0)', () => {
  it('reads the stored type without parameters, else the key', () => {
    expect(mediaVideoType('video/mp4; codecs="avc1"', 'a.bin')).toBe('video/mp4');
    expect(mediaVideoType(' VIDEO/WebM ', 'a.bin')).toBe('video/webm');
    expect(mediaVideoType(undefined, 'films/clip.mp4')).toBe('video/mp4');
    expect(mediaVideoType('', 'films/clip.webm')).toBe('video/webm');
  });

  it('a stored type that is not a film wins over a film key', () => {
    expect(mediaVideoType('application/pdf', 'clip.mp4')).toBeNull();
  });

  it('refuses a type that is not a well-formed video type', () => {
    expect(mediaVideoType('video/', 'a.bin')).toBeNull();
    expect(mediaVideoType('video/*', 'a.bin')).toBeNull();
    expect(mediaVideoType('image/png', 'a.png')).toBeNull();
    expect(mediaVideoType(undefined, 'report.pdf')).toBeNull();
  });
});

describe('PREVIEW_SOURCE_MAX_BYTES', () => {
  it('is 250 MB', () => {
    expect(PREVIEW_SOURCE_MAX_BYTES).toBe(250_000_000);
    expect(getContentTypeFromKey('a.pdf')).toBe('application/pdf');
  });
});
