/**
 * GET and HEAD on a file URL. A HEAD reads the object's metadata,
 * never its body, and answers with the status and headers of the same GET; a
 * `Range` is for GET alone (RFC 9110 §14.2).
 *
 * One evaluation decides the preconditions and the Range (`fileAnswer`,
 * src/handlers/r2.ts). The tables send each case through the real Worker over
 * the real local R2, hold it to the status RFC 9110 asks for, and compare
 * EVERY response header of GET and HEAD.
 */
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleR2 } from '../../src/handlers/r2';
import type { AppEnv, Bindings, KVRouteConfig } from '../../src/types';
import {
  clearAllRoutes,
  clearR2,
  createLegacyRecorderTables,
  createSettlingExecutionContext,
  seedR2Object,
  seedRoute,
  TEST_DOMAIN,
} from '../helpers';

const BYTES = '0123456789';
const FILES = env.FILES_BUCKET as R2Bucket;
type HeaderSet = Record<string, string>;

/** The real bucket behind spies, so a test can say which reads a request made. */
function spiedBucket() {
  return {
    get: vi.fn<(key: string, options?: R2GetOptions) => Promise<R2ObjectBody | R2Object | null>>(
      (key, options) => FILES.get(key, options),
    ),
    head: vi.fn<(key: string) => Promise<R2Object | null>>(key => FILES.head(key)),
  };
}

interface Sent {
  status: number;
  headers: HeaderSet;
  body: string;
  /** `[bucket.get calls, bucket.head calls]`. */
  reads: [number, number];
}

/** Send one request through the real Worker, settling its background writes. */
async function send(method: string, url: string, headers: HeaderSet = {}): Promise<Sent> {
  const { default: worker } = await import('../../src/index');
  const files = spiedBucket();
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(url, { method, headers, redirect: 'manual' }),
    { ...(env as unknown as Bindings), FILES_BUCKET: files as unknown as R2Bucket },
    ctx,
  );
  const body = await response.text();
  await settled();
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body,
    reads: [files.get.mock.calls.length, files.head.mock.calls.length],
  };
}

let urlCounter = 0;
/** A file URL with its own edge-cache entry. */
const fileUrl = (path: string) => {
  urlCounter += 1;
  return `https://${TEST_DOMAIN}${path}?case=${urlCounter}`;
};

const route = (path: string, target: string, extra: Partial<KVRouteConfig> = {}) =>
  seedRoute({ path, type: 'r2', target, createdAt: 1, updatedAt: 1, ...extra });

/** Expect a HEAD to answer exactly as the GET does, from metadata alone. */
function expectParity(get: Sent, head: Sent, status: number): void {
  expect(get.status).toBe(status);
  expect(head.status).toBe(status);
  expect(head.headers).toEqual(get.headers);
  expect(head.body).toBe('');
  expect(head.reads).toEqual([0, 1]);
}

const downloads = async () =>
  (await env.DB.prepare('SELECT r2_key, file_size, cache_status FROM file_downloads').all())
    .results;

interface Validators {
  /** The quoted ETag a client was sent. */
  tag: string;
  /** The raw, unquoted hash. */
  raw: string;
  /** An HTTP-date `seconds` away from the object's Last-Modified. */
  date: (seconds: number) => string;
}

async function validatorsOf(key: string): Promise<Validators> {
  const object = await FILES.head(key);
  if (!object) throw new Error('not seeded');
  const uploaded = Math.floor(object.uploaded.getTime() / 1000) * 1000;
  return {
    tag: object.httpEtag,
    raw: object.etag,
    date: seconds => new Date(uploaded + seconds * 1000).toUTCString(),
  };
}

type Case = [name: string, status: number, headers: (v: Validators) => HeaderSet];

const CONDITIONAL_CASES: Case[] = [
  ['If-None-Match: the strong tag', 304, v => ({ 'If-None-Match': v.tag })],
  ['If-None-Match: the weak form', 304, v => ({ 'If-None-Match': `W/${v.tag}` })],
  ['If-None-Match: *', 304, () => ({ 'If-None-Match': '*' })],
  ['If-None-Match: another tag', 200, () => ({ 'If-None-Match': '"x"' })],
  ['If-None-Match: a list that has it', 304, v => ({ 'If-None-Match': `"x", W/"y",${v.tag}` })],
  ['If-None-Match: a list without it', 200, () => ({ 'If-None-Match': '"x", W/"y"' })],
  ['If-None-Match: empty list members', 304, v => ({ 'If-None-Match': `, ,${v.tag},` })],
  ['If-None-Match: a list ending in *', 304, () => ({ 'If-None-Match': '"x", *' })],
  ['If-None-Match: a comma inside a tag', 200, v => ({ 'If-None-Match': `"x,${v.raw}"` })],
  ['If-None-Match: the unquoted tag', 200, v => ({ 'If-None-Match': v.raw })],
  ['If-None-Match: an unclosed quote', 200, v => ({ 'If-None-Match': `${v.tag}, "x` })],
  ['If-None-Match: no comma between tags', 200, v => ({ 'If-None-Match': `"x" ${v.tag}` })],
  ['If-None-Match: a tag after junk', 200, v => ({ 'If-None-Match': `"x", junk, ${v.tag}` })],
  ['If-None-Match: a lower-case weak tag', 200, v => ({ 'If-None-Match': `w/${v.tag}` })],
  ['If-Modified-Since: the same second', 304, v => ({ 'If-Modified-Since': v.date(0) })],
  ['If-Modified-Since: a second earlier', 200, v => ({ 'If-Modified-Since': v.date(-1) })],
  ['If-Modified-Since: later', 304, v => ({ 'If-Modified-Since': v.date(1) })],
  ['If-Modified-Since: in the future', 304, v => ({ 'If-Modified-Since': v.date(86_400 * 400) })],
  ['If-Modified-Since: malformed', 200, () => ({ 'If-Modified-Since': 'yesterday' })],
  [
    'If-None-Match misses, If-Modified-Since would match: the tag wins',
    200,
    v => ({ 'If-None-Match': '"x"', 'If-Modified-Since': v.date(1) }),
  ],
  [
    'If-None-Match matches, If-Modified-Since would not: the tag wins',
    304,
    v => ({ 'If-None-Match': v.tag, 'If-Modified-Since': v.date(-1) }),
  ],
  [
    'an unusable If-None-Match drops the date with it',
    200,
    v => ({ 'If-None-Match': v.raw, 'If-Modified-Since': v.date(1) }),
  ],
  ['If-Match: the strong tag', 200, v => ({ 'If-Match': v.tag })],
  ['If-Match: *', 200, () => ({ 'If-Match': '*' })],
  ['If-Match: a list that has it', 200, v => ({ 'If-Match': `"x", ${v.tag}` })],
  ['If-Match: the weak form', 412, v => ({ 'If-Match': `W/${v.tag}` })],
  ['If-Match: another tag', 412, () => ({ 'If-Match': '"x"' })],
  ['If-Match: empty, so it names no version', 412, () => ({ 'If-Match': '' })],
  ['If-Match: the unquoted tag', 200, v => ({ 'If-Match': v.raw })],
  ['If-Match: another unquoted tag', 412, () => ({ 'If-Match': 'stale' })],
  [
    'an unusable If-None-Match does not excuse a failed If-Match',
    412,
    v => ({ 'If-Match': '"x"', 'If-None-Match': v.raw }),
  ],
  [
    'If-Match misses before If-None-Match matches',
    412,
    v => ({ 'If-Match': '"x"', 'If-None-Match': v.tag }),
  ],
  [
    'If-Match and If-None-Match both match',
    304,
    v => ({ 'If-Match': v.tag, 'If-None-Match': v.tag }),
  ],
  [
    'If-Match holds, so an earlier If-Unmodified-Since is not looked at',
    200,
    v => ({ 'If-Match': v.tag, 'If-Unmodified-Since': v.date(-1) }),
  ],
  ['If-Unmodified-Since: later', 200, v => ({ 'If-Unmodified-Since': v.date(1) })],
  // RFC 9110 §13.1.4: the exact Last-Modified holds, and a bad date is ignored
  ['If-Unmodified-Since: the same second', 200, v => ({ 'If-Unmodified-Since': v.date(0) })],
  ['If-Unmodified-Since: malformed', 200, () => ({ 'If-Unmodified-Since': 'yesterday' })],
  // `Date.parse` reads both as dates, the first long past and the second to come
  ['If-Unmodified-Since: text with a number', 200, () => ({ 'If-Unmodified-Since': 'version 3' })],
  ['If-Modified-Since: text with a year', 200, () => ({ 'If-Modified-Since': 'foo 2099' })],
  ['If-Modified-Since: ISO 8601', 200, () => ({ 'If-Modified-Since': '2099-01-01T00:00:00Z' })],
  [
    'If-Modified-Since: an RFC 850 date to come',
    304,
    () => ({ 'If-Modified-Since': 'Friday, 01-Jan-49 00:00:00 GMT' }),
  ],
  [
    'If-Unmodified-Since: an RFC 850 date gone by',
    412,
    () => ({ 'If-Unmodified-Since': 'Sunday, 06-Nov-94 08:49:37 GMT' }),
  ],
  [
    'If-Unmodified-Since: an asctime date gone by',
    412,
    () => ({ 'If-Unmodified-Since': 'Sun Nov  6 08:49:37 1994' }),
  ],
  ['If-Unmodified-Since: earlier', 412, v => ({ 'If-Unmodified-Since': v.date(-1) })],
  [
    'If-Unmodified-Since holds, If-Modified-Since says current',
    304,
    v => ({ 'If-Unmodified-Since': v.date(1), 'If-Modified-Since': v.date(1) }),
  ],
];

type RangeCase = [
  name: string,
  status: 200 | 206 | 416,
  body: string,
  contentRange: string | undefined,
  headers: (v: Validators) => HeaderSet,
];
const RANGE_CASES: RangeCase[] = [
  ['closed', 206, '0123', 'bytes 0-3/10', () => ({ Range: 'bytes=0-3' })],
  ['open', 206, '456789', 'bytes 4-9/10', () => ({ Range: 'bytes=4-' })],
  ['the whole file', 206, BYTES, 'bytes 0-9/10', () => ({ Range: 'bytes=0-' })],
  ['suffix', 206, '789', 'bytes 7-9/10', () => ({ Range: 'bytes=-3' })],
  ['end past the file', 206, '56789', 'bytes 5-9/10', () => ({ Range: 'bytes=5-99' })],
  ['suffix longer than the file', 206, BYTES, 'bytes 0-9/10', () => ({ Range: 'bytes=-99' })],
  // Well formed, but it selects no byte (RFC 9110 §15.5.17)
  ['start past the file', 416, '', 'bytes */10', () => ({ Range: 'bytes=10-' })],
  ['zero-length suffix', 416, '', 'bytes */10', () => ({ Range: 'bytes=-0' })],
  // Not a range this server uses: ignored (RFC 9110 §14.2), a plain 200
  ['reversed', 200, BYTES, undefined, () => ({ Range: 'bytes=5-2' })],
  ['several ranges', 200, BYTES, undefined, () => ({ Range: 'bytes=0-1,4-5' })],
  ['a list with a zero-length part', 200, BYTES, undefined, () => ({ Range: 'bytes=0-3,-0' })],
  ['another unit', 200, BYTES, undefined, () => ({ Range: 'items=0-1' })],
  ['a tab inside the value', 206, '0123', 'bytes 0-3/10', () => ({ Range: 'bytes=\t0-3' })],
  ['malformed', 200, BYTES, undefined, () => ({ Range: 'nonsense' })],
  [
    'If-Range: the tag',
    206,
    '0123',
    'bytes 0-3/10',
    v => ({
      Range: 'bytes=0-3',
      'If-Range': v.tag,
    }),
  ],
  [
    'If-Range: the date',
    206,
    '0123',
    'bytes 0-3/10',
    v => ({
      Range: 'bytes=0-3',
      'If-Range': v.date(0),
    }),
  ],
  ['If-Range: stale', 200, BYTES, undefined, () => ({ Range: 'bytes=0-3', 'If-Range': '"x"' })],
  ['If-Range: empty', 200, BYTES, undefined, () => ({ Range: 'bytes=0-3', 'If-Range': '' })],
  [
    'If-Range: the weak form',
    200,
    BYTES,
    undefined,
    v => ({
      Range: 'bytes=0-3',
      'If-Range': `W/${v.tag}`,
    }),
  ],
  [
    'If-Range: stale, and a range past the file',
    200,
    BYTES,
    undefined,
    () => ({
      Range: 'bytes=10-',
      'If-Range': '"x"',
    }),
  ],
  [
    'a precondition that holds',
    206,
    '0123',
    'bytes 0-3/10',
    () => ({
      Range: 'bytes=0-3',
      'If-None-Match': '"x"',
    }),
  ],
  [
    'a precondition that holds, and a range past the file',
    416,
    '',
    'bytes */10',
    v => ({
      Range: 'bytes=10-',
      'If-Match': v.tag,
    }),
  ],
  [
    'an unusable precondition drops the Range with it',
    200,
    BYTES,
    undefined,
    v => ({
      Range: 'bytes=0-3',
      'If-None-Match': v.raw,
    }),
  ],
];

describe('GET and HEAD on a file route', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    await createLegacyRecorderTables();
  });

  beforeEach(async () => {
    await clearAllRoutes();
    await clearR2();
    await env.DB.prepare('DELETE FROM file_downloads').run();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await seedR2Object('head/a.txt', BYTES, 'text/plain');
    await route('/h-file', 'head/a.txt');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a HEAD has the headers of a GET for every kind of file route', async () => {
    await seedR2Object('head/report.pdf', BYTES, 'application/pdf');
    await seedR2Object('head/empty.txt', '', 'text/plain');
    await FILES.put('head/untyped.svg', '<svg/>');
    await route('/h-cached', 'head/a.txt', { cacheControl: 'public, max-age=60' });
    await route('/h-forced', 'head/a.txt', { forceDownload: true });
    await route('/h-pdf', 'head/report.pdf');
    await route('/h-inline', 'head/report.pdf', { forceDownload: false });
    await route('/h-empty', 'head/empty.txt');
    await route('/h-untyped', 'head/untyped.svg');
    await route('/h-wild/*', 'head/a.txt');

    const answers: Record<string, HeaderSet> = {};
    for (const path of [
      '/h-file',
      '/h-cached',
      '/h-forced',
      '/h-pdf',
      '/h-inline',
      '/h-empty',
      '/h-untyped',
      '/h-wild/any',
    ]) {
      const get = await send('GET', fileUrl(path));
      const head = await send('HEAD', fileUrl(path));
      expectParity(get, head, 200);
      answers[path] = head.headers;
    }

    // The headers themselves, so the comparison above is not vacuous
    const { tag, date } = await validatorsOf('head/a.txt');
    expect(answers['/h-file']).toMatchObject({
      'content-type': 'text/plain',
      'content-length': '10',
      etag: tag,
      'last-modified': date(0),
      'cache-control': 'public, max-age=3600',
      'accept-ranges': 'bytes',
      'x-cache-status': 'MISS',
    });
    expect(answers['/h-cached']?.['cache-control']).toBe('public, max-age=60');
    expect(answers['/h-pdf']?.['content-disposition']).toBe('attachment; filename="report.pdf"');
    expect(answers['/h-inline']?.['content-disposition']).toBeUndefined();
    expect(answers['/h-empty']?.['content-length']).toBe('0');
    expect(answers['/h-untyped']?.['content-type']).toBe('image/svg+xml');
  });

  it.each(CONDITIONAL_CASES)('%s: %i', async (_name, status, headersOf) => {
    const headers = headersOf(await validatorsOf('head/a.txt'));
    const get = await send('GET', fileUrl('/h-file'), headers);
    const head = await send('HEAD', fileUrl('/h-file'), headers);
    expectParity(get, head, status);
    expect(get.body).toBe(status === 200 ? BYTES : '');
    expect(head.headers['content-length']).toBe(status === 200 ? '10' : undefined);
    expect(head.headers['cache-control']).toBe(
      status === 412 ? 'no-store' : 'public, max-age=3600',
    );
  });

  it.each(RANGE_CASES)('Range, %s: %i', async (_name, status, body, contentRange, headersOf) => {
    const headers = headersOf(await validatorsOf('head/a.txt'));
    const get = await send('GET', fileUrl('/h-file'), headers);
    expect(get.status).toBe(status);
    expect(get.body).toBe(body);
    expect(get.headers['content-range']).toBe(contentRange);
    expect(get.headers['content-length']).toBe(status === 416 ? undefined : `${body.length}`);
    expect(get.headers['accept-ranges']).toBe('bytes');
    expect(get.headers['cache-control']).toBe(status === 416 ? 'no-store' : 'public, max-age=3600');

    // The same HEAD is about the whole file: a Range is defined for GET only
    const head = await send('HEAD', fileUrl('/h-file'), headers);
    expect(head.status).toBe(200);
    expect(head.headers['content-range']).toBeUndefined();
    expect(head.headers['content-length']).toBe('10');
    expect(head.reads).toEqual([0, 1]);
  });

  it('a range of an empty file is a 416, and a plain request a 200', async () => {
    await seedR2Object('head/empty.txt', '', 'text/plain');
    await route('/h-empty', 'head/empty.txt');
    const range = await send('GET', fileUrl('/h-empty'), { Range: 'bytes=0-' });
    expect(range.status).toBe(416);
    expect(range.headers['content-range']).toBe('bytes */0');
    expect((await send('GET', fileUrl('/h-empty'))).status).toBe(200);
  });

  it('a precondition that fails answers before the Range', async () => {
    const { tag } = await validatorsOf('head/a.txt');
    for (const [headers, status] of [
      [{ Range: 'bytes=0-3', 'If-None-Match': tag }, 304],
      [{ Range: 'bytes=0-3', 'If-Match': '"x"' }, 412],
      [{ Range: 'bytes=10-', 'If-Match': '"x"' }, 412],
    ] as const) {
      const get = await send('GET', fileUrl('/h-file'), headers);
      const head = await send('HEAD', fileUrl('/h-file'), headers);
      expectParity(get, head, status);
      expect(head.headers['content-range']).toBeUndefined();
    }
  });

  it('a missing file is a 404, and a 412 for If-Match', async () => {
    await route('/h-missing', 'head/none.txt');
    for (const [headers, status] of [
      [{}, 404],
      [{ 'If-None-Match': '*' }, 404],
      [{ 'If-Match': '"x"' }, 412],
    ] as Array<[HeaderSet, number]>) {
      const get = await send('GET', fileUrl('/h-missing'), headers);
      const head = await send('HEAD', fileUrl('/h-missing'), headers);
      expectParity(get, head, status);
    }
    expect(await downloads()).toEqual([]);
  });

  // An ordinary request is ONE read (every video seek and resumed download is a
  // range); another is made only where R2's own reading cannot give the answer
  it.each([
    ['a plain GET', 200, 1, () => ({})],
    ['a range', 206, 1, () => ({ Range: 'bytes=0-3' })],
    ['an open range', 206, 1, () => ({ Range: 'bytes=4-' })],
    ['a suffix', 206, 1, () => ({ Range: 'bytes=-3' })],
    ['a range of the whole file', 206, 1, () => ({ Range: 'bytes=0-' })],
    ['a revalidation by tag, unchanged', 304, 1, v => ({ 'If-None-Match': v.tag })],
    ['a revalidation by tag, changed', 200, 1, () => ({ 'If-None-Match': '"x"' })],
    ['a revalidation by date', 304, 1, v => ({ 'If-Modified-Since': v.date(0) })],
    ['If-Match', 200, 1, v => ({ 'If-Match': v.tag })],
    ['a failed If-Match', 412, 1, () => ({ 'If-Match': '"x"' })],
    ['If-Range with the current tag', 206, 1, v => ({ Range: 'bytes=0-3', 'If-Range': v.tag })],
    [
      'If-Range with the current date',
      206,
      1,
      v => ({ Range: 'bytes=0-3', 'If-Range': v.date(0) }),
    ],
    ['an unusable range', 200, 1, () => ({ Range: 'bytes=0-1,4-5' })],
    ['a range outside the file', 416, 1, () => ({ Range: 'bytes=10-' })],
    ['a stale If-Range', 200, 2, () => ({ Range: 'bytes=0-3', 'If-Range': '"x"' })],
    [
      'If-Unmodified-Since equal to Last-Modified',
      200,
      2,
      v => ({ 'If-Unmodified-Since': v.date(0) }),
    ],
    ['a malformed If-Unmodified-Since', 200, 2, () => ({ 'If-Unmodified-Since': 'yesterday' })],
    ['an unquoted tag', 200, 2, v => ({ 'If-None-Match': v.raw })],
  ] as Array<[string, number, number, (v: Validators) => HeaderSet]>)(
    'R2 reads for %s: %i in %i',
    async (_name, status, reads, headersOf) => {
      const headers = headersOf(await validatorsOf('head/a.txt'));
      const get = await send('GET', fileUrl('/h-file'), headers);
      expect(get.status).toBe(status);
      expect(get.reads).toEqual([reads, 0]);
    },
  );

  it('If-Unmodified-Since that holds, with a range: the slice, in two reads', async () => {
    const { date } = await validatorsOf('head/a.txt');
    const headers = { Range: 'bytes=2-4', 'If-Unmodified-Since': date(0) };
    const get = await send('GET', fileUrl('/h-file'), headers);
    expect(get.status).toBe(206);
    expect(get.body).toBe('234');
    expect(get.headers['content-range']).toBe('bytes 2-4/10');
    expect(get.reads).toEqual([2, 0]);
  });

  it('a HEAD stores nothing in the edge cache, and can be answered from it', async () => {
    const url = fileUrl('/h-file');
    const put = vi.spyOn(caches.default, 'put');
    expect((await send('HEAD', url)).headers['x-cache-status']).toBe('MISS');
    expect((await send('HEAD', url)).headers['x-cache-status']).toBe('MISS');
    expect(put).not.toHaveBeenCalled();

    const first = await send('GET', url);
    expect(first.headers['x-cache-status']).toBe('MISS');
    expect(first.body).toBe(BYTES);

    const get = await send('GET', url);
    const head = await send('HEAD', url);
    expect(get.headers['x-cache-status']).toBe('HIT');
    expect(head.status).toBe(200);
    expect(head.headers).toEqual(get.headers);
    expect(head.body).toBe('');
    expect(head.reads).toEqual([0, 0]);

    // The HEAD stored nothing over the entry: the bytes are still there
    expect((await send('GET', url)).body).toBe(BYTES);
    expect(put).toHaveBeenCalledOnce();
  });

  it('only a GET of the whole file counts as a download', async () => {
    const { tag } = await validatorsOf('head/a.txt');
    for (const headers of [
      {},
      { 'If-None-Match': tag },
      { 'If-Match': '"x"' },
      { Range: 'bytes=0-3' },
      { Range: 'bytes=10-' },
    ] as HeaderSet[]) {
      await send('HEAD', fileUrl('/h-file'), headers);
      if (Object.keys(headers).length > 0) await send('GET', fileUrl('/h-file'), headers);
    }
    expect(await downloads()).toEqual([]);
    await send('GET', fileUrl('/h-file'));
    expect(await downloads()).toEqual([
      { r2_key: 'head/a.txt', file_size: 10, cache_status: 'MISS' },
    ]);
  });

  it('a failed link-preview read carries on to the metadata read, never the body', async () => {
    const bucket = spiedBucket();
    bucket.head.mockRejectedValueOnce(new Error('R2 down'));
    const app = new Hono<AppEnv>();
    app.all('/h-preview', c =>
      handleR2(c, {
        path: '/h-preview',
        type: 'r2',
        target: 'head/a.txt',
        previewTitle: 'Report',
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const response = await app.fetch(
      new Request(`https://${TEST_DOMAIN}/h-preview`, {
        method: 'HEAD',
        headers: { 'User-Agent': 'WhatsApp/2.23.20.0 A' },
      }),
      { ENVIRONMENT: 'development', FILES_BUCKET: bucket as unknown as R2Bucket },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/plain');
    expect(bucket.head).toHaveBeenCalledTimes(2);
    expect(bucket.get).not.toHaveBeenCalled();
  });

  it('a failed metadata read is the fixed 500: a HEAD never falls back to the body', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const bucket = spiedBucket();
    bucket.head.mockRejectedValue(new Error('R2 down'));
    const app = new Hono<AppEnv>();
    app.all('/media', c =>
      handleR2(c, { path: '/media', type: 'r2', target: 'head/a.txt', createdAt: 1, updatedAt: 1 }),
    );
    for (const headers of [{}, { 'If-None-Match': '"x"' }, { Range: 'bytes=0-3' }] as HeaderSet[]) {
      const response = await app.fetch(
        new Request('http://localhost/media', { method: 'HEAD', headers }),
        { ENVIRONMENT: 'development', FILES_BUCKET: bucket as unknown as R2Bucket },
      );
      expect(response.status).toBe(500);
    }
    expect(bucket.head).toHaveBeenCalledTimes(3);
    expect(bucket.get).not.toHaveBeenCalled();
  });
});
