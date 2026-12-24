/**
 * A file route's second and third read of R2 (`readFile`, `src/handlers/r2.ts`).
 *
 * R2 opens what it makes of the request's headers, so the handler reads again
 * when that is not what the answer sends, and the file can be replaced in
 * between. The local R2 (`r2-head.test.ts`) cannot be made to do either on
 * demand, so the bucket here answers from a script. Every body it opens is
 * either sent whole or given back.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from '../../src/types';
import {
  clearAllRoutes,
  createFileDownloadsTable,
  createSettlingExecutionContext,
  seedRoute,
  TEST_DOMAIN,
} from '../helpers';

/** After both versions were stored, so an If-Unmodified-Since with it holds. */
const LATER = 'Fri, 02 Jan 2026 00:00:00 GMT';

interface Stored {
  version: string;
  bytes: string;
  /** What R2 opened; the whole file when left out. */
  range?: { offset: number; length: number };
}

/** An object as a read returns it, and whether its body was given back. */
function opened({ version, bytes, range }: Stored) {
  const cancelled = vi.fn<() => void>();
  const sent = range ? bytes.slice(range.offset, range.offset + range.length) : bytes;
  // Nothing is read ahead: a stream that has ended no longer reports a cancel
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        controller.enqueue(new TextEncoder().encode(sent));
        controller.close();
      },
      cancel: cancelled,
    },
    { highWaterMark: 0 },
  );
  return { object: { ...details({ version, bytes }), body, ...(range && { range }) }, cancelled };
}

/** The same without a body: R2 declined to open the file. */
function details({ version, bytes }: Stored) {
  return {
    key: 'file.txt',
    version,
    size: bytes.length,
    etag: version,
    httpEtag: `"${version}"`,
    uploaded: new Date('2026-01-01T00:00:00Z'),
    httpMetadata: { contentType: 'text/plain' },
    writeHttpMetadata: (headers: Headers) => headers.set('Content-Type', 'text/plain'),
  };
}

type BucketGet = (key: string, options?: R2GetOptions) => Promise<unknown>;

/** One GET through the whole Worker; `reads` answers the bucket's reads in turn. */
async function send(headers: Record<string, string>, reads: BucketGet[]) {
  const { default: worker } = await import('../../src/index');
  const { ctx, settled } = createSettlingExecutionContext();
  let asked = 0;
  const get = vi.fn<BucketGet>(async (key, options) => {
    const read = reads[asked];
    asked += 1;
    if (!read) throw new Error('one read too many');
    return read(key, options);
  });
  const response = await worker.fetch(
    new Request(`https://${TEST_DOMAIN}/again`, { headers }),
    { ...(env as unknown as Bindings), FILES_BUCKET: { get } as unknown as R2Bucket },
    ctx,
  );
  const body = await response.text();
  await settled();
  expect(get).toHaveBeenCalledTimes(reads.length);
  return { response, body, options: get.mock.calls.map(([, given]) => given) };
}

const OLD = { version: 'old', bytes: '0123456789' };

/** What R2 throws for a range outside the file. */
const outside: BucketGet = async () => {
  throw new Error('get: The requested range is not satisfiable (10039)');
};

describe('a file read again', () => {
  beforeEach(async () => {
    await createFileDownloadsTable();
    await clearAllRoutes();
    await seedRoute({
      path: '/again',
      type: 'r2',
      target: 'file.txt',
      createdAt: 1,
      updatedAt: 1,
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends the new version whole when the file is replaced after a stale If-Range', async () => {
    const slice = opened({ ...OLD, range: { offset: 0, length: 4 } });
    const second = opened({ version: 'new', bytes: 'abcdef' });
    const third = opened({ version: 'new', bytes: 'abcdef' });
    const { response, body } = await send({ Range: 'bytes=0-3', 'If-Range': '"stale"' }, [
      async () => slice.object,
      async () => second.object,
      async () => third.object,
    ]);
    expect(response.status).toBe(200);
    expect(body).toBe('abcdef');
    expect(response.headers.get('ETag')).toBe('"new"');
    expect(response.headers.get('Content-Length')).toBe('6');
    expect(response.headers.get('Content-Range')).toBeNull();
    expect(slice.cancelled).toHaveBeenCalledOnce();
    expect(second.cancelled).toHaveBeenCalledOnce();
    expect(third.cancelled).not.toHaveBeenCalled();
  });

  describe('when the slice no longer fits the file', () => {
    const headers = { Range: 'bytes=5-8', 'If-Unmodified-Since': LATER };

    it('judges the range against the shorter file that took its place', async () => {
      const shorter = opened({ version: 'new', bytes: 'abc' });
      const { response, body, options } = await send(headers, [
        async () => details(OLD),
        outside,
        async () => shorter.object,
      ]);
      expect(options.slice(1)).toEqual([{ range: { offset: 5, length: 4 } }, undefined]);
      expect(response.status).toBe(416);
      expect(response.headers.get('Content-Range')).toBe('bytes */3');
      expect(body).toBe('');
      expect(shorter.cancelled).toHaveBeenCalledOnce();
    });

    it('answers 404 when the file is gone by then', async () => {
      const { response, body } = await send(headers, [
        async () => details(OLD),
        outside,
        async () => null,
      ]);
      expect(response.status).toBe(404);
      expect(JSON.parse(body)).toEqual({ error: 'File not found' });
    });
  });

  it('reads the asked bytes when R2 opened as many from another place', async () => {
    const elsewhere = opened({ ...OLD, range: { offset: 0, length: 4 } });
    const asked = opened({ ...OLD, range: { offset: 5, length: 4 } });
    const { response, body, options } = await send({ Range: 'bytes=5-8' }, [
      async () => elsewhere.object,
      async () => asked.object,
    ]);
    expect(options[1]).toEqual({ range: { offset: 5, length: 4 } });
    expect(response.status).toBe(206);
    expect(body).toBe('5678');
    expect(response.headers.get('Content-Range')).toBe('bytes 5-8/10');
    expect(elsewhere.cancelled).toHaveBeenCalledOnce();
  });

  it.each([
    ['304', 304, { 'If-None-Match': '"old"' }],
    ['416', 416, { Range: 'bytes=50-' }],
  ])('gives back a body that a %s does not send', async (_name, status, headers) => {
    const whole = opened(OLD);
    const { response, body } = await send(headers as unknown as Record<string, string>, [
      async () => whole.object,
    ]);
    expect(response.status).toBe(status);
    expect(body).toBe('');
    expect(whole.cancelled).toHaveBeenCalledOnce();
  });
});
