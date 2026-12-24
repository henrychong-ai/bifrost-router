/** The half-hourly comparison: puts right what a write could not, never undoes a removal. */
import { env } from 'cloudflare:test';
import { GALLERY_MAX_LINKS } from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import {
  compareGalleries,
  MAX_CORRECTIONS_PER_RUN,
  REMOVALS_KEPT_MS,
} from '../../src/gallery/compare';
import { correctRowAt, putRow, SETTLED_AFTER_MS, unlistedRow } from '../../src/gallery/store';
import worker from '../../src/index';
import type { KVRouteConfig } from '../../src/types';
import { clearAllRoutes, createSettlingExecutionContext, seedRoute } from '../helpers';
import {
  brokenDb,
  DOMAIN,
  freshGalleryTables,
  GALLERIES,
  link,
  listedPaths,
  rowOf,
} from './helpers';

const NOW = Date.now();
const OLD = NOW - SETTLED_AFTER_MS - 60_000;
const route = (overrides: Record<string, unknown> = {}) =>
  ({ ...link(), createdAt: OLD, updatedAt: OLD, ...overrides }) as unknown as KVRouteConfig;
const seed = (stored: KVRouteConfig, domain: string = DOMAIN) => seedRoute(stored, domain);
const listed = (version: number, overrides = {}) => ({
  ...unlistedRow(version),
  listed: true,
  title: 'Onboarding pack',
  ...overrides,
});

let errors: MockInstance;
let warnings: MockInstance;
beforeEach(async () => {
  await clearAllRoutes();
  await freshGalleryTables();
  warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('compareGalleries', () => {
  it('lists a marked link whose row was never written, once', async () => {
    await seed(route());
    await compareGalleries(env, NOW);
    expect(await rowOf('/onboarding')).toMatchObject({ listed: 1, version: OLD });
    warnings.mockClear();
    await compareGalleries(env, NOW);
    expect(warnings).not.toHaveBeenCalled();
  });

  it('corrects a text, and takes off a link the rules no longer allow, at the same version', async () => {
    await seed(route());
    await seed(route({ path: '/private', target: 'https://dash.your-tailnet.ts.net/x' }));
    await putRow(env.DB, DOMAIN, '/onboarding', listed(OLD, { title: 'Wrong' }));
    await putRow(env.DB, DOMAIN, '/private', listed(OLD));
    await compareGalleries(env, NOW);
    expect(await rowOf('/onboarding')).toMatchObject({ title: 'Onboarding pack' });
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('never undoes a removal within ten minutes: KV may still answer with the copy before it', async () => {
    await seed(route());
    const removed = NOW - SETTLED_AFTER_MS;
    await putRow(env.DB, DOMAIN, '/onboarding', unlistedRow(removed));
    await compareGalleries(env, NOW);
    expect(await listedPaths()).toEqual([]);
    // Older than that, the route is the truth: its removal was never saved
    await compareGalleries(env, NOW + 1);
    expect(await rowOf('/onboarding')).toMatchObject({
      listed: 1,
      title: 'Onboarding pack',
      version: removed,
    });
  });

  it('follows a route restored with an older save time, title and listing', async () => {
    await seed(route());
    await seed(route({ path: '/unmarked', showInGallery: false }));
    await putRow(env.DB, DOMAIN, '/onboarding', listed(OLD + 5, { title: 'Newer title' }));
    await putRow(env.DB, DOMAIN, '/unmarked', listed(OLD + 5));
    await compareGalleries(env, NOW);
    expect(await rowOf('/onboarding')).toMatchObject({
      title: 'Onboarding pack',
      version: OLD + 5,
    });
    expect(await rowOf('/unmarked')).toMatchObject({ listed: 0, title: '', version: OLD + 5 });
    warnings.mockClear();
    await compareGalleries(env, NOW);
    expect(warnings).not.toHaveBeenCalled();
  });

  it('never outranks a save made while it compares', async () => {
    const row = { domain: DOMAIN, path: '/onboarding', version: OLD };
    await putRow(env.DB, DOMAIN, '/onboarding', unlistedRow(OLD + 1));
    await correctRowAt(env.DB, row, listed(OLD));
    expect(await rowOf('/onboarding')).toMatchObject({ listed: 0, version: OLD + 1 });
  });

  it('takes off a listed link whose route is gone or disabled, once its row has settled', async () => {
    await seed(route({ path: '/off', enabled: false }));
    for (const path of ['/gone', '/off']) await putRow(env.DB, DOMAIN, path, listed(OLD + 5));
    await putRow(env.DB, DOMAIN, '/just-created', listed(NOW - 1000));
    await compareGalleries(env, NOW);
    // A route just created may not be in the KV listing yet
    expect(await listedPaths()).toEqual(['/just-created']);
  });

  it('writes a bounded number of rows a run, removals first, and goes on in the next', async () => {
    const more = 5;
    const put = env.DB.prepare(
      'INSERT INTO gallery_links (domain, path, listed, title, version) VALUES (?, ?, 1, ?, ?)',
    );
    await env.DB.batch(
      Array.from({ length: MAX_CORRECTIONS_PER_RUN + more }, (_, i) =>
        put.bind(DOMAIN, `/gone${i}`, 'Gone', OLD),
      ),
    );
    await seed(route());
    await compareGalleries(env, NOW);
    expect(await listedPaths()).toHaveLength(more);
    expect(await rowOf('/onboarding')).toBeNull();
    expect(warnings.mock.calls.map(String).join()).toContain(`"waiting":${more + 1}`);
    await compareGalleries(env, NOW);
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('says once a run that a gallery holds more links than its page shows', async () => {
    const paths = Array.from({ length: GALLERY_MAX_LINKS + 3 }, (_, i) => `/l${i}`);
    for (const path of paths) await seed(route({ path }));
    const full = () =>
      warnings.mock.calls.map(String).filter(line => line.includes('gallery-full'));
    await compareGalleries(env, NOW);
    expect(full()).toHaveLength(1);
    expect(full()[0]).toContain('"notShown":3');
    expect(await listedPaths()).toHaveLength(GALLERY_MAX_LINKS);
    warnings.mockClear();
    await compareGalleries(env, NOW);
    // Said again, and the waiting ones are not written again
    expect(full()).toHaveLength(1);
    expect(warnings.mock.calls.map(String).join()).not.toContain('gallery-list-corrected');
  });

  it('takes off on every domain before it lists on any', async () => {
    const [first, last] = [GALLERIES[0]!, GALLERIES.at(-1)!];
    for (let i = 0; i < MAX_CORRECTIONS_PER_RUN / 3; i++) {
      await seed(route({ path: `/new${i}` }), first);
    }
    const put = env.DB.prepare(
      'INSERT INTO gallery_links (domain, path, listed, title, version) VALUES (?, ?, 1, ?, ?)',
    );
    await env.DB.batch(
      Array.from({ length: MAX_CORRECTIONS_PER_RUN }, (_, i) =>
        put.bind(last, `/gone${i}`, 'Gone', OLD),
      ),
    );
    await compareGalleries(env, NOW);
    expect(await listedPaths(last)).toEqual([]);
    expect(await listedPaths(first)).toEqual([]);
    await compareGalleries(env, NOW);
    expect(await listedPaths(first)).toHaveLength(GALLERY_MAX_LINKS);
  });

  it('lists a waiting link once there is room', async () => {
    for (let i = 0; i <= GALLERY_MAX_LINKS; i++) await seed(route({ path: `/l${i}` }));
    await compareGalleries(env, NOW);
    const listedNow = await listedPaths();
    const waiting = await env.DB.prepare('SELECT path FROM gallery_links WHERE waiting = 1').all();
    expect(waiting.results).toHaveLength(1);
    const { path } = waiting.results[0] as { path: string };
    expect(listedNow).not.toContain(path);
    await env.ROUTES.delete(`${DOMAIN}:${listedNow[0]}`);
    await compareGalleries(env, NOW);
    expect(await listedPaths()).toContain(path);
    expect(await listedPaths()).toHaveLength(GALLERY_MAX_LINKS);
    expect(await rowOf(path)).toMatchObject({ waiting: 0 });
  });

  it('agrees with a title that holds half a character', async () => {
    await seed(route({ galleryTitle: 'Half \ud83d title' }));
    await compareGalleries(env, NOW);
    expect(await rowOf('/onboarding')).toMatchObject({ title: 'Half \ufffd title' });
    warnings.mockClear();
    await compareGalleries(env, NOW);
    expect(warnings).not.toHaveBeenCalled();
  });

  it('forgets a removal after a day, and nothing that is listed or waits', async () => {
    const day = NOW - REMOVALS_KEPT_MS;
    const other = GALLERIES[1] ?? '';
    await putRow(env.DB, DOMAIN, '/old', unlistedRow(day - 1));
    await putRow(env.DB, DOMAIN, '/young', unlistedRow(day));
    await putRow(env.DB, other, '/old', unlistedRow(day - 1));
    for (const path of ['/onboarding', '/second']) await seed(route({ path, updatedAt: day - 1 }));
    await putRow(env.DB, DOMAIN, '/onboarding', listed(day - 1));
    await putRow(env.DB, DOMAIN, '/second', listed(day - 1));
    await compareGalleries(env, NOW);
    expect(await rowOf('/old')).toBeNull();
    expect(await rowOf('/old', other)).toBeNull();
    expect(await rowOf('/young')).not.toBeNull();
    expect(await listedPaths()).toEqual(['/onboarding', '/second']);
    // It is no correction, so nothing is said of it
    expect(warnings).not.toHaveBeenCalled();
  });

  it('a clean-up that fails is said, by the class of the error, and fails nothing', async () => {
    const DB = new Proxy(env.DB, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== 'function') return value;
        if (property !== 'prepare') return value.bind(target);
        return (sql: string) => {
          if (sql.startsWith('delete from "gallery_links"')) throw new Error('D1_ERROR: planted');
          return target.prepare(sql);
        };
      },
    });
    await seed(route());
    await compareGalleries({ ...env, DB }, NOW);
    expect(await listedPaths()).toEqual(['/onboarding']);
    const lines = errors.mock.calls.map(String).join('\n');
    expect(lines).toContain('gallery-clear-failed');
    expect(lines).not.toContain('planted');
  });

  it('goes on after a domain that fails, and never throws', async () => {
    await expect(compareGalleries({ ...env, DB: brokenDb }, NOW)).resolves.toBeUndefined();
    const lines = errors.mock.calls.map(([line]) => String(line));
    expect(lines.filter(line => line.includes('gallery-compare-failed')).length).toBeGreaterThan(1);
  });

  it('says nothing before the migration is applied', async () => {
    await env.DB.prepare('DROP TABLE gallery_links').run();
    await seed(route());
    await compareGalleries(env, NOW);
    expect(errors).not.toHaveBeenCalled();
  });

  it('runs with the half-hourly schedule', async () => {
    await seed(route());
    const { ctx, settled } = createSettlingExecutionContext();
    await worker.scheduled(
      { cron: '*/30 * * * *', scheduledTime: NOW, noRetry() {} } as unknown as ScheduledEvent,
      env as never,
      ctx,
    );
    await settled().catch(() => {});
    expect(await listedPaths()).toEqual(['/onboarding']);
  });
});
