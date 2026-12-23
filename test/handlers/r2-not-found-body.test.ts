/**
 * A file route's error answers name nothing stored.
 *
 * A missing object answers `{ error: 'File not found' }` and a bucket the
 * Worker does not bind answers `{ error: 'R2 bucket not configured' }`: never
 * the route's stored object key or its bucket name. A wildcard file route
 * serves its one target for any remainder, so a key in the 404 would be shown
 * to anyone typing any path under it. Driven through the real Worker with
 * planted, distinctive values that must not appear anywhere in the body.
 */

import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KVRouteConfig } from '../../src/types';
import {
  clearAllRoutes,
  clearR2,
  createSettlingExecutionContext,
  seedR2Object,
  seedRoute,
  TEST_DOMAIN,
} from '../helpers';

const PLANTED_KEY = 'planted-route-key-w3j/private-ledger.csv';

async function send(
  path: string,
  init: { method?: string; headers?: Record<string, string> } = {},
  bindings: Record<string, unknown> = {},
): Promise<{ response: Response; body: string }> {
  const { default: worker } = await import('../../src/index');
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://${TEST_DOMAIN}${path}`, { ...init, redirect: 'manual' }),
    { ...env, ...bindings },
    ctx,
  );
  const body = await response.text();
  await settled();
  return { response, body };
}

const fileRoute = (overrides: Partial<KVRouteConfig>): KVRouteConfig => ({
  path: '/ledger',
  type: 'r2',
  target: PLANTED_KEY,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

/** An R2 error whose text quotes the object key, as a runtime error may. */
const readFailure = (key: string) => new Error(`R2 get failed for ${key}`);

function expectNothingStored(body: string): void {
  expect(body).not.toContain('planted-route-key-w3j');
  expect(body).not.toContain('private-ledger');
  expect(body).not.toContain('"key"');
}

describe('file route error answers', () => {
  beforeEach(async () => {
    await clearAllRoutes();
    await clearR2();
    vi.spyOn(caches.default, 'match').mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a missing object on a one-file route answers the fixed 404 body', async () => {
    await seedRoute(fileRoute({}));
    const { response, body } = await send('/ledger');
    expect(response.status).toBe(404);
    expect(JSON.parse(body)).toEqual({ error: 'File not found' });
    expectNothingStored(body);
  });

  it.each(['/vault/anything', '/vault/a/b/c.pdf', '/vault/x'])(
    'a wildcard route answers the same fixed 404 body for the remainder %s',
    async path => {
      await seedRoute(fileRoute({ path: '/vault/*' }));
      const { response, body } = await send(path);
      expect(response.status).toBe(404);
      expect(JSON.parse(body)).toEqual({ error: 'File not found' });
      expectNothingStored(body);
    },
  );

  it('a HEAD and a GET for the same missing object: no body, then the fixed body', async () => {
    await seedRoute(fileRoute({}));
    const head = await send('/ledger', { method: 'HEAD' });
    expect(head.response.status).toBe(404);
    expect(head.body).toBe('');
    expectNothingStored(JSON.stringify([...head.response.headers]));
    // The same route's GET carries the body a HEAD's framework strips
    const get = await send('/ledger');
    expect(get.response.status).toBe(404);
    expect(JSON.parse(get.body)).toEqual({ error: 'File not found' });
    expectNothingStored(get.body);
  });

  it('an If-Range re-read that finds the object gone answers the fixed 404 body', async () => {
    await seedRoute(fileRoute({}));
    await seedR2Object(PLANTED_KEY, 'x'.repeat(4096), 'text/csv');
    // The object is deleted between the ranged read and the full re-read
    // that a stale If-Range validator makes the handler take
    const real = env.FILES_BUCKET;
    let reads = 0;
    const bucket = {
      get: async (key: string, options?: R2GetOptions) => {
        const object = await real.get(key, options);
        reads += 1;
        if (reads === 1) await real.delete(key);
        return object;
      },
      head: (key: string) => real.head(key),
    };
    const { response, body } = await send(
      '/ledger',
      { headers: { Range: 'bytes=0-4', 'If-Range': '"stale-etag"' } },
      { FILES_BUCKET: bucket },
    );
    expect(reads).toBe(2);
    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Range')).toBeNull();
    expect(JSON.parse(body)).toEqual({ error: 'File not found' });
    expectNothingStored(body);
  });

  it.each(['/ledger', '/vault/anything'])(
    'a bucket the Worker does not bind answers fixed text naming no bucket at %s',
    async path => {
      // files-user3 is a valid bucket name with no binding in the test pool
      await seedRoute(fileRoute({ path: '/ledger', bucket: 'files-user3' }));
      await seedRoute(fileRoute({ path: '/vault/*', bucket: 'files-user3' }));
      const { response, body } = await send(path);
      expect(response.status).toBe(500);
      expect(JSON.parse(body)).toEqual({ error: 'R2 bucket not configured' });
      expect(body).not.toContain('files-user3');
      expect(body).not.toContain('FILES_USER3_BUCKET');
      expectNothingStored(body);
    },
  );

  describe('a read that throws (development deployment, which adds error text to other 500s)', () => {
    let channels: { mock: { calls: unknown[][] } }[] = [];
    const logged = () => JSON.stringify(channels.map(channel => channel.mock.calls));

    beforeEach(() => {
      channels = (['error', 'warn', 'log', 'info', 'debug'] as const).map(level =>
        vi.spyOn(console, level).mockImplementation(() => {}),
      );
    });

    it('the test pool runs as a development deployment', () => {
      expect(env.ENVIRONMENT).toBe('development');
    });

    it.each(['/ledger', '/vault/anything'])(
      'a plain read that throws answers the fixed 500 at %s',
      async path => {
        await seedRoute(fileRoute({ path: '/ledger' }));
        await seedRoute(fileRoute({ path: '/vault/*' }));
        const bucket = {
          get: vi.fn<() => Promise<never>>(async () => {
            throw readFailure(PLANTED_KEY);
          }),
        };
        const { response, body } = await send(path, {}, { FILES_BUCKET: bucket });
        expect(bucket.get).toHaveBeenCalledTimes(1);
        expect(response.status).toBe(500);
        expect(JSON.parse(body)).toEqual({ error: 'Internal Server Error' });
        expectNothingStored(body);
        expectNothingStored(logged());
        expect(logged()).toContain('R2 read failed');
      },
    );

    it('a plainer read that throws too answers the fixed 500', async () => {
      await seedRoute(fileRoute({ path: '/vault/*' }));
      const bucket = {
        get: vi.fn<() => Promise<never>>().mockRejectedValue(readFailure(PLANTED_KEY)),
        head: vi.fn<() => Promise<never>>().mockRejectedValue(readFailure(PLANTED_KEY)),
      };
      const { response, body } = await send(
        '/vault/anything',
        { headers: { Range: 'bytes=0-4', 'If-None-Match': 'unquoted' } },
        { FILES_BUCKET: bucket },
      );
      expect(bucket.get).toHaveBeenCalledOnce();
      expect(bucket.head).toHaveBeenCalledOnce();
      expect(response.status).toBe(500);
      expect(JSON.parse(body)).toEqual({ error: 'Internal Server Error' });
      expectNothingStored(body);
      expectNothingStored(logged());
    });

    it('an If-Range re-read that throws answers the fixed 500', async () => {
      await seedRoute(fileRoute({}));
      await seedR2Object(PLANTED_KEY, 'x'.repeat(4096), 'text/csv');
      const real = env.FILES_BUCKET;
      let reads = 0;
      const bucket = {
        get: async (key: string, options?: R2GetOptions) => {
          reads += 1;
          if (reads === 2) throw readFailure(key);
          return real.get(key, options);
        },
        head: (key: string) => real.head(key),
      };
      const { response, body } = await send(
        '/ledger',
        { headers: { Range: 'bytes=0-4', 'If-Range': '"stale-etag"' } },
        { FILES_BUCKET: bucket },
      );
      expect(reads).toBe(2);
      expect(response.status).toBe(500);
      expect(JSON.parse(body)).toEqual({ error: 'Internal Server Error' });
      expectNothingStored(body);
      expectNothingStored(logged());
    });
  });
});
