/**
 * A path used again: a marked link goes, and another link without
 * the mark takes its path. The page may show an entry only while the link
 * stored at that path carries the mark.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareGalleries } from '../../src/gallery/compare';
import { SETTLED_AFTER_MS } from '../../src/gallery/store';
import type { Bindings } from '../../src/types';
import { clearAllRoutes } from '../helpers';
import { brokenDb, call, create, DOMAIN, freshGalleryTables, link, listedPaths } from './helpers';

const OTHER = 'user1.example.com';
const DOWN = { env: { DB: brokenDb } };
const replacement = { path: '/onboarding', type: 'redirect', target: 'https://example.com/other' };
type Options = { env?: Partial<Bindings> };

const goes: [string, (options?: Options) => Promise<{ status: number }>][] = [
  ['deleted', o => call('DELETE', `/routes?domain=${DOMAIN}&path=/onboarding`, undefined, o)],
  [
    'moved',
    o =>
      call(
        'POST',
        `/routes/migrate?domain=${DOMAIN}&oldPath=/onboarding&newPath=/moved`,
        undefined,
        o,
      ),
  ],
  [
    'transferred',
    o =>
      call(
        'POST',
        '/routes/transfer',
        { path: '/onboarding', fromDomain: DOMAIN, toDomain: OTHER },
        o,
      ),
  ],
];
const comes: [string, (options?: Options) => Promise<{ status: number }>][] = [
  ['created', o => call('POST', `/routes?domain=${DOMAIN}`, replacement, o)],
  ['seeded', o => call('POST', `/routes/seed?domain=${DOMAIN}`, { routes: [replacement] }, o)],
  [
    'moved in',
    async o => {
      await create({ ...replacement, path: '/source' });
      return call(
        'POST',
        `/routes/migrate?domain=${DOMAIN}&oldPath=/source&newPath=/onboarding`,
        undefined,
        o,
      );
    },
  ],
  [
    'transferred in',
    async o => {
      const from = 'user2.example.com';
      await create(replacement, from);
      return call(
        'POST',
        '/routes/transfer',
        { path: '/onboarding', fromDomain: from, toDomain: DOMAIN },
        o,
      );
    },
  ],
];

/** Seed an unmarked link at `path` and a marked one beside it. */
const seed = (path: string, options?: Options) =>
  call(
    'POST',
    `/routes/seed?domain=${DOMAIN}`,
    { routes: [{ ...replacement, path }, link({ path: `${path}-marked` })] },
    options,
  );

beforeEach(async () => {
  await clearAllRoutes();
  await freshGalleryTables();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await create(link());
});
afterEach(() => vi.restoreAllMocks());

const atPath = async () => (await listedPaths()).filter(path => path === '/onboarding');
const mark = async () =>
  ((await env.ROUTES.get(`${DOMAIN}:/onboarding`, 'json')) as Record<string, unknown>)?.[
    'showInGallery'
  ];

describe.each(goes)('a marked link that was %s', (_gone, go) => {
  describe.each(comes)('and an unmarked one %s at its path', (_came, come) => {
    it('list in reach: never on the page, now or after any comparison', async () => {
      expect((await go()).status).toBe(200);
      expect((await come()).status).toBeLessThan(300);
      expect(await mark()).toBeUndefined();
      expect(await atPath()).toEqual([]);
      await compareGalleries(env, Date.now());
      expect(await atPath()).toEqual([]);
      await compareGalleries(env, Date.now() + SETTLED_AFTER_MS + 1);
      expect(await atPath()).toEqual([]);
    });

    it('list out of reach at the removal only: the replacement clears the entry', async () => {
      expect((await go(DOWN)).status).toBe(200);
      expect(await atPath()).toEqual(['/onboarding']);
      expect((await come()).status).toBeLessThan(300);
      expect(await atPath()).toEqual([]);
    });

    it('list out of reach at both: the next comparison clears the entry', async () => {
      expect((await go(DOWN)).status).toBe(200);
      expect((await come(DOWN)).status).toBeLessThan(300);
      await compareGalleries(env, Date.now());
      expect(await atPath()).toEqual([]);
      await compareGalleries(env, Date.now() + SETTLED_AFTER_MS + 1);
      expect(await atPath()).toEqual([]);
    });
  });
});

it('a seed takes off only what its own unmarked links replaced, and never fails on the list', async () => {
  await create(link({ path: '/kept' }));
  await goes[0]![1](DOWN);
  expect((await seed('/elsewhere')).status).toBe(200);
  expect(await listedPaths()).toEqual(['/elsewhere-marked', '/kept', '/onboarding']);
  expect((await seed('/while-down', DOWN)).status).toBe(200);
  expect((await seed('/onboarding')).status).toBe(200);
  expect(await listedPaths()).toEqual(['/elsewhere-marked', '/kept', '/onboarding-marked']);
});
