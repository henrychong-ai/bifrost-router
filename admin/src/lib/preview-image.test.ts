/**
 * The maker's pure rules (v1.49.0), under the test custom-domain map
 * (`preview-buckets.fixture.ts`: `assets` and `files` may hold an image).
 */

import { previewImageBuckets, R2_BUCKET_CUSTOM_DOMAINS, SUPPORTED_DOMAINS } from '@bifrost/shared';
import { describe, expect, it, vi } from 'vitest';
import { usePreviewBuckets } from './preview-buckets.fixture';
import {
  apiRefusalText,
  defaultPreviewImageBucket,
  encodeWithinLimit,
  fitContain,
  isBlankPicture,
  momentSeconds,
  PREVIEW_BRAND_BACKGROUNDS,
  PREVIEW_JPEG_QUALITIES,
  PREVIEW_MAKER_TEXT,
  previewBackgroundFor,
  previewImageKeyFor,
  previewMakerAvailable,
  previewMomentText,
  previewSourceAnswerProblem,
  previewSourceDecision,
  previewSourceKind,
  previewUploadBuckets,
  requestDeadline,
  shortContentHash,
} from './preview-image';

usePreviewBuckets();

describe('fitContain', () => {
  it('a 16:9 film is letterboxed left and right, full height, centred', () => {
    expect(fitContain(1920, 1080)).toEqual({ x: 40, y: 0, width: 1120, height: 630 });
  });

  it('a portrait page is pillarboxed, never cropped', () => {
    const box = fitContain(1240, 1754);
    expect(box?.height).toBe(630);
    expect(box?.width).toBe(445);
    expect(box?.x).toBe(377);
  });

  it('a wide banner is letterboxed top and bottom', () => {
    expect(fitContain(3000, 500)).toEqual({ x: 0, y: 215, width: 1200, height: 200 });
  });

  it('an exact 1200 x 630 source fills the canvas; a small one is scaled up, never stretched', () => {
    expect(fitContain(1200, 630)).toEqual({ x: 0, y: 0, width: 1200, height: 630 });
    const small = fitContain(400, 210);
    expect(small).toEqual({ x: 0, y: 0, width: 1200, height: 630 });
    const square = fitContain(100, 100);
    expect(square?.width).toBe(square?.height);
  });

  it('keeps the aspect ratio within rounding for any size', () => {
    for (const [w, h] of [
      [333, 777],
      [7680, 4320],
      [640, 480],
      [1080, 1920],
    ] as const) {
      const box = fitContain(w, h)!;
      expect(box.x + box.width).toBeLessThanOrEqual(1200);
      expect(box.y + box.height).toBeLessThanOrEqual(630);
      // One side always touches the canvas edge (contain, not shrink)
      expect(box.width === 1200 || box.height === 630).toBe(true);
      expect(Math.abs(box.width / box.height - w / h) / (w / h)).toBeLessThan(0.01);
    }
  });

  it('an extreme strip is still at least one pixel each way', () => {
    expect(fitContain(9999, 1)).toEqual({ x: 0, y: 314, width: 1200, height: 1 });
    expect(fitContain(1, 9999)?.width).toBe(1);
  });

  it('a source with no size has no box', () => {
    expect(fitContain(0, 100)).toBeNull();
    expect(fitContain(100, Number.NaN)).toBeNull();
  });
});

describe('previewBackgroundFor', () => {
  it('is white for every domain today, and for an unknown or inherited host', () => {
    for (const domain of SUPPORTED_DOMAINS) expect(previewBackgroundFor(domain)).toBe('#FFFFFF');
    expect(previewBackgroundFor('example.org')).toBe('#FFFFFF');
    expect(previewBackgroundFor('constructor')).toBe('#FFFFFF');
    expect(previewBackgroundFor('__proto__')).toBe('#FFFFFF');
  });
});

describe('PREVIEW_BRAND_BACKGROUNDS covers every supported domain', () => {
  it('classifies exactly the supported domains, each null or a colour', () => {
    expect(Object.keys(PREVIEW_BRAND_BACKGROUNDS).toSorted()).toEqual(
      [...SUPPORTED_DOMAINS].toSorted(),
    );
    for (const colour of Object.values(PREVIEW_BRAND_BACKGROUNDS)) {
      expect(colour === null || /^#[0-9A-F]{6}$/.test(colour)).toBe(true);
    }
  });
});

describe('previewSourceKind', () => {
  it.each([
    ['video/mp4', '', 'video'],
    ['VIDEO/WEBM; codecs=vp9', '', 'video'],
    ['image/png', '', 'image'],
    ['application/pdf', '', 'pdf'],
    ['', 'films/a.mp4', 'video'],
    ['', 'docs/a.pdf', 'pdf'],
    ['image/svg+xml', '', null],
    ['text/html', '', null],
    ['', 'unknown.bin', null],
  ])('%s %s is %s', (type, key, kind) => {
    expect(previewSourceKind(type, key)).toBe(kind);
  });
});

describe('previewSourceKind reads the stored type as unvalidated data', () => {
  it.each([
    ['a number', 42],
    ['an object', { type: 'image/png' }],
    ['a list', ['image/png']],
    ['a boolean', true],
    ['null', null],
    ['undefined', undefined],
  ])('%s is no stored type: the key decides, nothing throws', (_label, type) => {
    expect(previewSourceKind(type, 'films/a.mp4')).toBe('video');
    expect(previewSourceKind(type, 'cards/a.png')).toBe('image');
    expect(previewSourceKind(type, 'docs/a.pdf')).toBe('pdf');
    expect(previewSourceKind(type, 'files/a.zip')).toBeNull();
  });

  it.each([['video/'], ['video/*'], ['video/ mp4'], ['video/-x']])(
    'a film is only a well-formed video type (the shared mediaVideoType): %s on a .mp4 key is none',
    type => {
      expect(previewSourceKind(type, 'films/a.mp4')).toBeNull();
    },
  );

  it('a key naming an inherited name is no type, and nothing throws', () => {
    expect(previewSourceKind(undefined, 'files/a.constructor')).toBeNull();
    expect(previewSourceKind(undefined, 'files/a.toString')).toBeNull();
  });

  it('a blank or parameter-only stored type falls back to the key', () => {
    expect(previewSourceKind('  ', 'films/a.mp4')).toBe('video');
    expect(previewSourceKind('; charset=utf-8', 'docs/a.pdf')).toBe('pdf');
  });
});

const blobOf = (size: number) => new Blob([new Uint8Array(size)]);

describe('encodeWithinLimit', () => {
  it('steps quality down until the image fits', async () => {
    const sizes: Record<number, number> = { 0.9: 900_000, 0.82: 700_000, 0.74: 590_000 };
    const encode = vi.fn<(quality: number) => Promise<Blob>>(async quality =>
      blobOf(sizes[quality] ?? 100),
    );
    const result = await encodeWithinLimit(encode);
    expect(result?.quality).toBe(0.74);
    expect(result?.blob.size).toBe(590_000);
    expect(encode.mock.calls.map(([quality]) => quality)).toEqual([0.9, 0.82, 0.74]);
  });

  it('takes the first quality when it already fits, at exactly the limit', async () => {
    const result = await encodeWithinLimit(async () => blobOf(600_000));
    expect(result?.quality).toBe(0.9);
  });

  it('refuses when even the lowest quality is too large, or the encoder gives nothing', async () => {
    const encode = vi.fn<() => Promise<Blob>>(async () => blobOf(600_001));
    expect(await encodeWithinLimit(encode)).toBeNull();
    expect(encode).toHaveBeenCalledTimes(PREVIEW_JPEG_QUALITIES.length);
    expect(await encodeWithinLimit(async () => null)).toBeNull();
    expect(await encodeWithinLimit(async () => blobOf(0))).toBeNull();
  });
});

describe('preview image keys', () => {
  it('is previews/<route path slug>-<hash>.jpg in normalised form', () => {
    expect(previewImageKeyFor('/reports/Annual-Report', 'a1b2c3d4')).toBe(
      'previews/reports-annual-report-a1b2c3d4.jpg',
    );
    expect(previewImageKeyFor('/films/*', 'deadbeef')).toBe('previews/films-deadbeef.jpg');
    expect(previewImageKeyFor('/', '00ff00ff')).toBe('previews/root-00ff00ff.jpg');
    expect(previewImageKeyFor('', '00ff00ff')).toBe('previews/root-00ff00ff.jpg');
  });

  it('the hash is 16 hex digits of SHA-256 and differs for different bytes', async () => {
    const a = await shortContentHash(new TextEncoder().encode('one image').buffer);
    const b = await shortContentHash(new TextEncoder().encode('another image').buffer);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).not.toBe(b);
    // SHA-256("abc") starts ba7816bf8f01cfea
    expect(await shortContentHash(new TextEncoder().encode('abc').buffer)).toBe('ba7816bf8f01cfea');
  });
});

describe('upload buckets and the default (one admin key)', () => {
  it('every preview image bucket can be uploaded to; none is read-only', () => {
    expect(previewUploadBuckets()).toEqual([...previewImageBuckets()]);
    expect(previewUploadBuckets()).toEqual(['files', 'assets']);
    expect(previewUploadBuckets()).not.toContain('bifrost-backups');
  });

  it('follows the custom-domain map when it is read, never once at load', () => {
    const saved = R2_BUCKET_CUSTOM_DOMAINS['files-user1'];
    R2_BUCKET_CUSTOM_DOMAINS['files-user1'] = ['user1-files.example.com'];
    try {
      expect(previewUploadBuckets()).toContain('files-user1');
      expect(defaultPreviewImageBucket('files-user1')).toBe('files-user1');
    } finally {
      if (saved === undefined) delete R2_BUCKET_CUSTOM_DOMAINS['files-user1'];
      else R2_BUCKET_CUSTOM_DOMAINS['files-user1'] = saved;
    }
    expect(previewUploadBuckets()).not.toContain('files-user1');
  });

  it("is the file's own bucket when it qualifies and can be uploaded to, else null", () => {
    expect(defaultPreviewImageBucket('assets')).toBe('assets');
    expect(defaultPreviewImageBucket('files')).toBe('files');
    expect(defaultPreviewImageBucket('files-user2')).toBeNull();
    expect(defaultPreviewImageBucket('bifrost-backups')).toBeNull();
    expect(defaultPreviewImageBucket('assets', ['files'])).toBeNull();
    expect(defaultPreviewImageBucket('nope')).toBeNull();
  });
});

describe('PREVIEW_MAKER_TEXT', () => {
  it('has fixed texts for a film that plays, is refused or cannot play (v1.49.0)', () => {
    expect(Object.keys(PREVIEW_MAKER_TEXT)).not.toContain('filmUnsupported');
    expect(PREVIEW_MAKER_TEXT.videoUnreadable).toMatch(/could not play this video/);
    expect(PREVIEW_MAKER_TEXT.filmRefused).toMatch(/would not open this video/);
    expect(PREVIEW_MAKER_TEXT.localVideo).toMatch(/make the video the route's file/);
    expect(PREVIEW_MAKER_TEXT.unsupported).toMatch(/not a video, an image or a PDF/);
  });
});

describe('previewSourceDecision: kind first, then size', () => {
  it("a route's film within the limit is a film (v1.49.0); a local film its own text", () => {
    expect(previewSourceDecision('video/mp4', 'a.mp4', 250_000_000)).toEqual({ kind: 'video' });
    expect(previewSourceDecision(undefined, 'a.webm', 10)).toEqual({ kind: 'video' });
    // The Worker's address limit: past it, or a size that cannot be trusted
    expect(previewSourceDecision('video/mp4', 'a.mp4', 250_000_001)).toEqual({
      refusal: PREVIEW_MAKER_TEXT.tooLargeSource,
    });
    expect(previewSourceDecision('video/mp4', 'a.mp4', 'not a size')).toEqual({
      refusal: PREVIEW_MAKER_TEXT.failed,
    });
    expect(previewSourceDecision('video/mp4', 'a.mp4', 10, { local: true })).toEqual({
      refusal: PREVIEW_MAKER_TEXT.localVideo,
    });
    // Not a film type the Worker accepts: no address is asked for
    expect(previewSourceDecision('video/', 'a.bin', 10)).toEqual({
      refusal: PREVIEW_MAKER_TEXT.unsupported,
    });
  });

  it('reads a typed moment as seconds, a decimal comma as a point', () => {
    expect(momentSeconds('2,5')).toBe(2.5);
    expect(momentSeconds(' 12.25 ')).toBe(12.25);
    for (const typed of ['', 'x', '-3', 'Infinity', 'NaN', '1e400']) {
      expect(momentSeconds(typed)).toBe(0);
    }
  });

  it('a kind with no picture is unsupported whatever its size; a local PDF is refused', () => {
    expect(previewSourceDecision('application/zip', 'a.zip', 300_000_000)).toEqual({
      refusal: PREVIEW_MAKER_TEXT.unsupported,
    });
    expect(previewSourceDecision('application/pdf', 'a.pdf', 10, { local: true })).toEqual({
      refusal: PREVIEW_MAKER_TEXT.localPdf,
    });
  });

  it('then the size: untrusted, or past the limit, is refused', () => {
    expect(previewSourceDecision('image/png', 'a.png', '10')).toEqual({
      refusal: PREVIEW_MAKER_TEXT.failed,
    });
    expect(previewSourceDecision('image/png', 'a.png', 250_000_001)).toEqual({
      refusal: PREVIEW_MAKER_TEXT.tooLargeSource,
    });
    expect(previewSourceDecision('image/png', 'a.png', 250_000_000)).toEqual({ kind: 'image' });
    expect(previewSourceDecision(undefined, 'a.pdf', 0)).toEqual({ kind: 'pdf' });
  });
});

describe('previewSourceAnswerProblem', () => {
  const expected = { kind: 'image' as const, key: 'a.png', size: 1000, etag: 'e1' };
  const answer = (headers: Record<string, string>, status = 200) =>
    previewSourceAnswerProblem({ status, headers: new Headers(headers) }, expected);

  it('accepts the same object, and an answer that leaves its type and length out', () => {
    expect(answer({ ETag: '"e1"' })).toBeNull();
    expect(
      answer({ 'Content-Type': 'image/png', 'Content-Length': '1000', ETag: '"e1"' }),
    ).toBeNull();
    expect(answer({ ETag: 'W/"e1"' })).toBeNull();
  });

  it('refuses another kind, a film, a file of no picture, a length or tag that differs', () => {
    const tag = { ETag: '"e1"' };
    // A film answer to an image download is a changed file: films are never downloaded
    expect(answer({ ...tag, 'Content-Type': 'video/webm' })).toBe(PREVIEW_MAKER_TEXT.sourceChanged);
    expect(answer({ ...tag, 'Content-Type': 'application/zip' })).toBe(
      PREVIEW_MAKER_TEXT.unsupported,
    );
    expect(answer({ ...tag, 'Content-Type': 'application/pdf' })).toBe(
      PREVIEW_MAKER_TEXT.sourceChanged,
    );
    expect(answer({ ...tag, 'Content-Length': '250000001' })).toBe(
      PREVIEW_MAKER_TEXT.tooLargeSource,
    );
    expect(answer({ ...tag, 'Content-Length': '1001' })).toBe(PREVIEW_MAKER_TEXT.sourceChanged);
    expect(answer({ ...tag, 'Content-Length': '-1' })).toBe(PREVIEW_MAKER_TEXT.sourceChanged);
    expect(answer({ ...tag, 'Content-Length': 'x' })).toBe(PREVIEW_MAKER_TEXT.sourceChanged);
    expect(answer({ ETag: '"e2"' })).toBe(PREVIEW_MAKER_TEXT.sourceChanged);
  });

  it('an object the details gave no tag for is not compared by tag', () => {
    const untagged = { ...expected, etag: undefined };
    expect(
      previewSourceAnswerProblem({ status: 200, headers: new Headers({ ETag: '"x"' }) }, untagged),
    ).toBeNull();
    expect(
      previewSourceAnswerProblem({ status: 200, headers: new Headers() }, untagged),
    ).toBeNull();
  });

  // v1.51.2: the Worker always sends the tag, so an answer without it is not its word on this file
  it('refuses an answer without the tag the details gave', () => {
    expect(answer({})).toBe(PREVIEW_MAKER_TEXT.sourceChanged);
    expect(answer({ 'Content-Type': 'image/png', 'Content-Length': '1000' })).toBe(
      PREVIEW_MAKER_TEXT.sourceChanged,
    );
  });

  // v1.51.2: no range is asked for, so only a 200 is the whole file
  it.each([206, 203, 204, 304, 0])('refuses an answer of status %i', status => {
    expect(
      answer({ 'Content-Type': 'image/png', 'Content-Length': '1000', ETag: '"e1"' }, status),
    ).toBe(PREVIEW_MAKER_TEXT.sourceChanged);
  });

  // v1.51.2: under a content coding the stated length is the coded one
  it('does not compare the length of an answer under a content coding', () => {
    const coded = { 'Content-Type': 'image/png', ETag: '"e1"', 'Content-Length': '400' };
    expect(answer({ ...coded, 'Content-Encoding': 'gzip' })).toBeNull();
    expect(answer({ ...coded, 'Content-Encoding': ' BR ' })).toBeNull();
    // `identity` is no coding: the length is the file's and is compared
    expect(answer({ ...coded, 'Content-Encoding': 'identity' })).toBe(
      PREVIEW_MAKER_TEXT.sourceChanged,
    );
    expect(answer({ ...coded, 'Content-Encoding': '' })).toBe(PREVIEW_MAKER_TEXT.sourceChanged);
    // The kind and the tag are still checked
    expect(answer({ ...coded, 'Content-Encoding': 'gzip', ETag: '"e2"' })).toBe(
      PREVIEW_MAKER_TEXT.sourceChanged,
    );
    expect(answer({ ...coded, 'Content-Encoding': 'gzip', 'Content-Type': 'video/mp4' })).toBe(
      PREVIEW_MAKER_TEXT.sourceChanged,
    );
  });
});

describe('previewMomentText', () => {
  it('gives seconds to the millisecond', () => {
    expect(previewMomentText(0)).toBe('0');
    expect(previewMomentText(4.2501)).toBe('4.25');
    expect(previewMomentText(12.3456)).toBe('12.346');
    expect(previewMomentText(7)).toBe('7');
  });
});

describe('apiRefusalText: fixed texts for storage API refusals, by request', () => {
  it.each([
    // Reading the route's file: only a missing file has its own text
    ['source', 404, undefined, 'missingFile'],
    ['source', 400, undefined, 'failed'],
    ['source', 403, undefined, 'failed'],
    ['source', 409, 'STORE_OBJECT_EXISTS', 'failed'],
    ['source', 413, undefined, 'failed'],
    ['source', 500, undefined, 'failed'],
    ['source', 0, undefined, 'failed'],
    // Asking for a film's media address (v1.49.0)
    ['film', 404, undefined, 'missingFile'],
    ['film', 413, undefined, 'tooLargeSource'],
    ['film', 400, undefined, 'filmRefused'],
    ['film', 403, 'AUTH_MEDIA_ADDRESS_INVALID', 'filmRefused'],
    ['film', 403, undefined, 'filmRefused'],
    ['film', 409, 'STORE_OBJECT_EXISTS', 'failed'],
    ['film', 500, undefined, 'failed'],
    ['film', 0, undefined, 'failed'],
    // Storing the made image
    ['upload', 409, 'STORE_PREVIEW_IMAGE_IN_USE', 'imageInUse'],
    ['upload', 409, 'STORE_OBJECT_EXISTS', 'conflict'],
    ['upload', 409, undefined, 'failed'],
    ['upload', 403, undefined, 'notAllowed'],
    ['upload', 404, undefined, 'notAllowed'],
    ['upload', 400, undefined, 'refusedKey'],
    ['upload', 413, undefined, 'refusedKey'],
    ['upload', 415, undefined, 'refusedKey'],
    ['upload', 500, undefined, 'failed'],
    ['upload', 0, undefined, 'failed'],
  ] as const)('%s %i %s is %s', (request, status, code, text) => {
    expect(apiRefusalText(request, status, code)).toBe(PREVIEW_MAKER_TEXT[text]);
  });
});

describe('previewMakerAvailable: a secure context only', () => {
  it('needs crypto.subtle, which only HTTPS or localhost gives', () => {
    expect(previewMakerAvailable({ crypto: { subtle: {} } })).toBe(true);
    expect(previewMakerAvailable({ crypto: {} })).toBe(false);
    expect(previewMakerAvailable({ crypto: { subtle: null } })).toBe(false);
    expect(previewMakerAvailable({})).toBe(false);
    expect(previewMakerAvailable()).toBe(true);
  });
});

describe('requestDeadline', () => {
  it('aborts its signal and rejects with the fixed text at the deadline', async () => {
    vi.useFakeTimers();
    try {
      const stop = new AbortController();
      const deadline = requestDeadline(stop.signal, 1000);
      const settled = deadline.expired.catch((error: unknown) => error);
      vi.advanceTimersByTime(999);
      expect(deadline.signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(deadline.signal.aborted).toBe(true);
      expect(await settled).toMatchObject({ text: PREVIEW_MAKER_TEXT.sourceTimedOut });
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows the maker's stop, and once cleared neither fires", () => {
    vi.useFakeTimers();
    try {
      const stop = new AbortController();
      const first = requestDeadline(stop.signal, 1000);
      stop.abort();
      expect(first.signal.aborted).toBe(true);
      first.clear();
      const other = new AbortController();
      const second = requestDeadline(other.signal, 1000);
      second.clear();
      other.abort();
      vi.advanceTimersByTime(5000);
      expect(second.signal.aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      // A stop already aborted aborts at once
      expect(requestDeadline(stop.signal, 1000).signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** 100 x 100 pixels of `ground`, the first `count` of them of `ink`. */
const pixels = (ground: number, ink: number, count: number) => {
  const data = new Uint8ClampedArray(40_000).fill(ground);
  data.fill(ink, 0, count * 4);
  return data;
};

describe('isBlankPicture', () => {
  it.each<[string, number, number, number, boolean]>([
    ['an empty page', 255, 255, 0, true],
    ['a black frame', 0, 0, 0, true],
    ['a black frame with noise', 4, 14, 5000, true],
    ['a page with a page number alone', 255, 0, 4, true],
    ['a faint letterhead', 255, 235, 50, false],
    ['a dark slide with little text', 20, 200, 30, false],
    ['a page half dark', 255, 0, 5000, false],
  ])('%s', (_label, ground, ink, count, blank) => {
    expect(isBlankPicture(pixels(ground, ink, count))).toBe(blank);
  });
});
