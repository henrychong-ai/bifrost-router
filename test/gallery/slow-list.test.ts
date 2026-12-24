/**
 * A gallery list that answers slowly holds nothing else up: the audit
 * row and the cache purge of a write are registered before the
 * write waits for the list, since the caller can be gone by then.
 */
import { env } from 'cloudflare:test';
import { GALLERY_DELAYED_NOTE } from '@bifrost/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareGalleries } from '../../src/gallery/compare';
import { adminRoutes } from '../../src/routes/admin';
import type { AppEnv, Bindings } from '../../src/types';
import { clearAllRoutes, clearR2, createSettlingExecutionContext, seedR2Object } from '../helpers';
import { usePreviewBuckets } from '../link-preview-config';
import {
  API_KEY,
  brokenDb,
  call,
  create,
  DOMAIN,
  freshGalleryTables,
  hangingOn,
  link,
  listedPaths,
  update,
} from './helpers';

const file = (path: string) => ({ path, type: 'r2', target: 'docs/a.pdf', bucket: 'files' });
const json = (method: string, path: string, body?: unknown) =>
  new Request(`https://bifrost.example.com/api${path}`, {
    method,
    headers: {
      'X-Admin-Key': API_KEY,
      'CF-Connecting-IP': '203.0.113.7',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const writes: [string, () => Request][] = [
  ['create', () => json('POST', `/routes?domain=${DOMAIN}`, file('/created'))],
  [
    'update',
    () => json('PUT', `/routes?domain=${DOMAIN}&path=/there`, { cacheControl: 'no-store' }),
  ],
  ['move', () => json('POST', `/routes/migrate?domain=${DOMAIN}&oldPath=/there&newPath=/moved`)],
  [
    'transfer',
    () =>
      json('POST', '/routes/transfer', {
        path: '/there',
        fromDomain: DOMAIN,
        toDomain: 'user1.example.com',
      }),
  ],
];

// The purge needs a zone id
usePreviewBuckets();
beforeEach(async () => {
  await clearAllRoutes();
  await clearR2();
  await freshGalleryTables();
  await seedR2Object('docs/a.pdf', 'a');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('while the list never answers', () => {
  it.each(writes)(
    '%s: audit row and purge are registered before the wait',
    async (name, request) => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        seen.push(String(input).includes('purge_cache') ? 'purge' : 'fetch');
        return Response.json({ success: true, errors: [], messages: [], result: { id: 'x' } });
      });
      await create(file('/there'));
      const seen: string[] = [];
      let written = 0;
      const DB = hangingOn('gallery_links', sql => {
        if (sql.includes('audit_logs')) seen.push('audit');
      });
      const ROUTES = new Proxy(env.ROUTES, {
        get(target, property) {
          const value = Reflect.get(target, property) as unknown;
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            if (property === 'put') written = Date.now();
            return value.apply(target, args);
          };
        },
      });
      const { ctx, settled } = createSettlingExecutionContext();
      let answered = false;
      const answer = Promise.resolve(
        new Hono<AppEnv>()
          .route('/api', adminRoutes)
          .fetch(
            request(),
            { ...env, DB, ROUTES, CLOUDFLARE_API_TOKEN: 'test-token' } as Bindings,
            ctx,
          ),
      ).then(response => {
        answered = true;
        return response;
      });
      await vi.waitFor(() => expect(written).toBeGreaterThan(0), { timeout: 5_000 });
      await scheduler.wait(300);
      expect(answered, `${name} still waits for the list`).toBe(false);
      expect(seen).toContain('audit');
      expect(seen).toContain('purge');
      expect((await answer).status).toBeLessThan(300);
      await settled();
    },
  );
});

describe('a seed while the list never answers', () => {
  it('waits once for all its marked links, not once for each', async () => {
    // A hundredth of the time, so that the limits themselves are what is tested
    const timer = globalThis.setTimeout;
    const spy = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation(((run: () => void, ms = 0) => timer(run, ms / 100)) as never);
    let tried = 0;
    const DB = hangingOn('gallery_links', sql => {
      if (sql.startsWith('insert into "gallery_links"')) tried += 1;
    });
    const paths = Array.from({ length: 20 }, (_, index) => `/seeded-${index}`);
    const answer = await call(
      'POST',
      `/routes/seed?domain=${DOMAIN}`,
      { routes: paths.map(path => link({ path })) },
      { env: { DB } },
    );
    // What the limit left running has to end, and must not start another link
    await scheduler.wait(200);
    spy.mockRestore();
    expect(answer.body.data).toMatchObject({ created: 20, skipped: 0 });
    expect(tried).toBeGreaterThan(0);
    expect(tried).toBeLessThanOrEqual(5);
    // The comparison lists them all
    await compareGalleries(env, Date.now());
    expect(await listedPaths()).toEqual(paths.toSorted());
  });
});

describe('a marked link that cannot be listed now', () => {
  it('says so when it is new to the page, and is listed by the retry', async () => {
    let fail = true;
    const recovering = new Proxy(env.DB, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== 'function') return value;
        if (property !== 'prepare') return value.bind(target);
        return (sql: string) => {
          if (fail && sql.startsWith('insert into "gallery_links"')) {
            fail = false;
            throw new Error('D1_ERROR: unavailable');
          }
          return target.prepare(sql);
        };
      },
    });
    const answer = await call('POST', `/routes?domain=${DOMAIN}`, link(), {
      env: { DB: recovering },
    });
    expect(answer.status).toBe(201);
    expect(answer.body.data?.['galleryNote']).toBe(GALLERY_DELAYED_NOTE);
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('gives no note for an edit of a link that was on the page', async () => {
    await create(link());
    const answer = await update('/onboarding', { galleryTitle: 'New' }, { env: { DB: brokenDb } });
    expect(answer.status).toBe(200);
    expect(answer.body.data).not.toHaveProperty('galleryNote');
  });
});
