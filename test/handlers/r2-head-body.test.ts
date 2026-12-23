/**
 * A HEAD request for a file leaves no body open (v1.51.6).
 *
 * A file route answers a HEAD from R2's metadata, or from the edge cache, whose
 * body it gives back unread. Every other route runs its GET handler: Hono sends
 * the headers only, and since 4.13.28 cancels the body; before, the stream
 * behind it stayed open. The body here never ends by itself, so only a cancel
 * closes it.
 */
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from '../../src/types';
import {
  clearAllRoutes,
  createFileDownloadsTable,
  createSettlingExecutionContext,
  seedRoute,
  TEST_DOMAIN,
} from '../helpers';

/** The read the handler asks the bucket for. */
type BucketGet = (key: string, options?: R2GetOptions) => Promise<unknown>;

/** A body that never ends by itself, and whether it was given back. */
function openBody() {
  const cancelled = vi.fn<() => void>();
  const body = new ReadableStream<Uint8Array>({
    pull: controller => controller.enqueue(new Uint8Array(8)),
    cancel: cancelled,
  });
  return { body, cancelled };
}

/** One HEAD through the whole Worker, with `get` as the files bucket's read. */
async function head(get: BucketGet, headers: Record<string, string> = {}): Promise<Response> {
  const { default: worker } = await import('../../src/index');
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://${TEST_DOMAIN}/head-file`, { method: 'HEAD', headers }),
    { ...(env as unknown as Bindings), FILES_BUCKET: { get } as unknown as R2Bucket },
    ctx,
  );
  await settled();
  return response;
}

describe('a HEAD request for a file leaves no body open', { timeout: 30_000 }, () => {
  beforeEach(async () => {
    await createFileDownloadsTable();
    await clearAllRoutes();
    await seedRoute({
      path: '/head-file',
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

  it('cancels the body of an edge-cache HIT', async () => {
    const { body, cancelled } = openBody();
    vi.spyOn(caches.default, 'match').mockResolvedValue(
      new Response(body, { headers: { 'Content-Length': '10', ETag: '"x"' } }),
    );
    const get = vi.fn<BucketGet>();
    const response = await head(get);
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Cache-Status')).toBe('HIT');
    expect(response.headers.get('Content-Length')).toBe('10');
    expect(response.body).toBeNull();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(get).not.toHaveBeenCalled();
  });

  it('cancels a body that any other GET handler opened', async () => {
    const { body, cancelled } = openBody();
    const app = new Hono().get('/stream', () => new Response(body));
    const response = await app.request('/stream', { method: 'HEAD' });
    expect(response.body).toBeNull();
    expect(cancelled).toHaveBeenCalledOnce();
  });
});
