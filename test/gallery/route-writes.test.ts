/**
 * Every route write keeps the gallery list right: a link leaves the
 * page before its route is written, is listed after it, and an interrupted
 * write never leaves a removed link on the page.
 */
import { env, SELF } from 'cloudflare:test';
import {
  GALLERY_DELAYED_NOTE,
  GALLERY_ERRORS,
  GALLERY_FULL_NOTE,
  GALLERY_IGNORED_NOTE,
  GALLERY_MAX_LINKS,
} from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { compareGalleries } from '../../src/gallery/compare';
import {
  afterRouteWrite,
  beforeRouteWrite,
  putRow,
  SETTLED_AFTER_MS,
  unlistedRow,
} from '../../src/gallery/store';
import type { KVRouteConfig } from '../../src/types';
import { clearAllRoutes } from '../helpers';
import {
  brokenDb,
  call,
  create,
  DOMAIN,
  freshGalleryTables,
  hangingOn,
  link,
  listedPaths,
  rowOf,
  update,
} from './helpers';

const stored = async (path: string, domain = DOMAIN) =>
  (await env.ROUTES.get(`${domain}:${path}`, 'json')) as Record<string, unknown> | null;

const savedAt = (path: string) => ({ ...link({ path }), updatedAt: 5 }) as unknown as KVRouteConfig;
/** What a visitor of the link gets. */
const visitStatus = async () =>
  (await SELF.fetch(`https://${DOMAIN}/onboarding`, { redirect: 'manual' })).status;

/** KV whose writes fail, as in an outage between the two steps. */
const readOnlyKv = new Proxy(env.ROUTES, {
  get(target, property) {
    if (property === 'put' || property === 'delete') {
      return () => Promise.reject(new Error('KV PUT failed: 500'));
    }
    const value = Reflect.get(target, property) as unknown;
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

let errors: MockInstance;
beforeEach(async () => {
  await clearAllRoutes();
  await freshGalleryTables();
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('listing a link', () => {
  it('stores public text only: never the target', async () => {
    const created = await create(
      link({
        galleryTitle: '  Onboarding\n pack ',
        galleryDescription: 'What to bring',
        galleryGroup: 'forms',
        galleryKind: 'form',
        galleryFeatured: true,
      }),
    );
    expect(created.status).toBe(201);
    const row = await rowOf('/onboarding');
    expect(row).toEqual({
      domain: DOMAIN,
      path: '/onboarding',
      listed: 1,
      waiting: 0,
      title: 'Onboarding  pack',
      description: 'What to bring',
      link_group: 'forms',
      kind: 'form',
      featured: 1,
      version: (await stored('/onboarding'))?.['updatedAt'],
    });
    expect(JSON.stringify(row)).not.toMatch(/hidden-target|forms\.example/);
  });

  it('a link that is not marked is not listed, and its row says nothing of it', async () => {
    await create(link({ showInGallery: undefined, galleryTitle: undefined }));
    await create(link({ path: '/b', showInGallery: false }));
    for (const path of ['/onboarding', '/b']) {
      expect(await rowOf(path)).toMatchObject({ listed: 0, waiting: 0, title: '' });
    }
    expect(await listedPaths()).toEqual([]);
  });

  it('a marked link that is disabled is listed once it is enabled', async () => {
    expect((await create(link({ enabled: false }))).status).toBe(201);
    expect(await listedPaths()).toEqual([]);
    await update('/onboarding', { enabled: true });
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('an edit of the text shows, and an empty text drops the field', async () => {
    await create(link({ galleryDescription: 'Old', galleryGroup: 'forms' }));
    await update('/onboarding', { galleryTitle: 'New', galleryDescription: '', galleryGroup: '' });
    expect(await rowOf('/onboarding')).toMatchObject({
      title: 'New',
      description: null,
      link_group: 'other',
    });
    expect(await stored('/onboarding')).not.toHaveProperty('galleryDescription');
    expect(await stored('/onboarding')).not.toHaveProperty('galleryGroup');
  });

  it('seed lists the marked links it creates', async () => {
    const answer = await call('POST', `/routes/seed?domain=${DOMAIN}`, {
      routes: [link(), link({ path: '/plain', showInGallery: undefined })],
    });
    expect(answer.body.data).toEqual({
      created: 2,
      skipped: 0,
      createdPaths: ['/onboarding', '/plain'],
    });
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('a seed that fails part-way lists the marked links it did write', async () => {
    let writes = 0;
    const failing = new Proxy(env.ROUTES, {
      get(target, property) {
        if (property === 'put' && ++writes > 1) {
          return () => Promise.reject(new Error('KV PUT failed: 500'));
        }
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const answer = await call(
      'POST',
      `/routes/seed?domain=${DOMAIN}`,
      { routes: [link(), link({ path: '/second' })] },
      { env: { ROUTES: failing } },
    );
    expect(answer.status).toBe(500);
    expect(await stored('/second')).toBeNull();
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('a list that cannot be written does not fail the save; it is logged without the path or text', async () => {
    const answer = await call('POST', `/routes?domain=${DOMAIN}`, link(), {
      env: { DB: brokenDb },
    });
    expect(answer.status).toBe(201);
    const lines = errors.mock.calls.map(([line]) => String(line));
    const line = lines.find(text => text.includes('gallery-list-failed'));
    expect(line).toContain(DOMAIN);
    expect(line).not.toMatch(/onboarding|forms\.example/i);
  });
});

describe('refusals', () => {
  it.each([
    ['a wildcard', { path: '/docs/*' }, GALLERY_ERRORS.wildcard],
    ['the root', { path: '/' }, GALLERY_ERRORS.root],
    ['no title', { galleryTitle: ' ' }, GALLERY_ERRORS.title],
    [
      'a private network',
      { target: 'https://dash.your-tailnet.ts.net/x' },
      GALLERY_ERRORS.privateTarget,
    ],
    ['a private address', { target: 'http://192.168.1.10/' }, GALLERY_ERRORS.privateTarget],
    ['a disguised loopback', { target: 'http://2130706433/' }, GALLERY_ERRORS.privateTarget],
    [
      'the dashboard',
      { target: 'https://bifrost.example.com/routes' },
      GALLERY_ERRORS.privateTarget,
    ],
    [
      'an acknowledged credential',
      { target: 'https://example.com/?token=abc', acknowledgeCredentialTarget: true },
      GALLERY_ERRORS.credential,
    ],
    [
      'a credential on a disabled link',
      { target: 'https://example.com/?token=abc', enabled: false },
      GALLERY_ERRORS.credential,
    ],
  ])('create refuses to mark %s', async (_name, overrides, message) => {
    const answer = await create(link(overrides));
    expect(answer).toMatchObject({ status: 400, body: { success: false, error: message } });
    expect(await listedPaths()).toEqual([]);
  });

  it('refuses a further mark on a full gallery, and nothing else', async () => {
    await create(link({ path: '/marked' }));
    await create(link({ path: '/plain', showInGallery: false }));
    const row = env.DB.prepare(
      'INSERT INTO gallery_links (domain, path, listed, title, version) VALUES (?, ?, 1, ?, 1)',
    );
    const others = Array.from({ length: GALLERY_MAX_LINKS - 1 }, (_, i) =>
      row.bind(DOMAIN, `/full${i}`, `Full ${i}`),
    );
    await env.DB.batch(others);
    const full = { status: 400, body: { error: GALLERY_ERRORS.full } };
    expect(await create(link({ path: '/new' }))).toMatchObject(full);
    expect(await update('/plain', { showInGallery: true })).toMatchObject(full);
    const move = `/routes/migrate?domain=${DOMAIN}&oldPath=/plain&newPath=/x`;
    expect(await call('POST', move, { showInGallery: true })).toMatchObject(full);
    const seeded = await call('POST', `/routes/seed?domain=${DOMAIN}`, {
      routes: [link({ path: '/seeded' })],
    });
    expect(seeded.status).toBe(400);
    expect(JSON.stringify(seeded.body)).toContain(GALLERY_ERRORS.full);
    expect(await stored('/new')).toBeNull();
    // An edit of a marked link, an unmarked link, and another domain go on
    expect((await update('/marked', { galleryTitle: 'Other' })).status).toBe(200);
    expect((await create(link({ path: '/new', showInGallery: false }))).status).toBe(201);
    expect((await create(link(), 'user1.example.com')).status).toBe(201);
    // A list out of reach refuses no mark
    const down = { env: { DB: brokenDb } };
    expect((await update('/plain', { showInGallery: true }, down)).status).toBe(200);
  });

  it('a marked link enabled on a full gallery is enabled, not listed, and says so', async () => {
    await create(link({ path: '/off', enabled: false }));
    await create(link({ path: '/off2', enabled: false }));
    const row = env.DB.prepare(
      'INSERT INTO gallery_links (domain, path, listed, title, version) VALUES (?, ?, 1, ?, 1)',
    );
    await env.DB.batch(
      Array.from({ length: GALLERY_MAX_LINKS }, (_, i) => row.bind(DOMAIN, `/full${i}`, 'Full')),
    );
    const enabled = await update('/off', { enabled: true });
    expect(enabled.status).toBe(200);
    expect(enabled.body.data?.['galleryNote']).toBe(GALLERY_FULL_NOTE);
    expect(await stored('/off')).toMatchObject({ enabled: true, showInGallery: true });
    expect(await listedPaths()).toHaveLength(GALLERY_MAX_LINKS);
    expect(await rowOf('/off')).toMatchObject({ listed: 0, waiting: 1 });
    const { body } = await call('GET', `/gallery?domain=${DOMAIN}`);
    expect(body.data?.['galleries']).toMatchObject([{ omitted: 1 }]);
    // Taken off again, it no longer waits
    await update('/off', { showInGallery: false });
    expect(await rowOf('/off')).toMatchObject({ listed: 0, waiting: 0, title: '' });
    // A listed link of a full gallery keeps its place through an edit
    await env.DB.prepare("DELETE FROM gallery_links WHERE path = '/full0'").run();
    expect((await update('/off2', { enabled: true })).body.data).not.toHaveProperty('galleryNote');
    expect((await update('/off2', { galleryTitle: 'New' })).body.data).not.toHaveProperty(
      'galleryNote',
    );
    expect(await rowOf('/off2')).toMatchObject({ listed: 1, waiting: 0, title: 'New' });
  });

  it('past the limit, an edit keeps the place of a listed link, and an unmarked one stops waiting', async () => {
    const row = env.DB.prepare(
      'INSERT INTO gallery_links (domain, path, listed, waiting, title, version) VALUES (?, ?, ?, ?, ?, 1)',
    );
    await env.DB.batch([
      ...Array.from({ length: GALLERY_MAX_LINKS + 1 }, (_, i) =>
        row.bind(DOMAIN, `/f${i}`, 1, 0, 'x'),
      ),
      row.bind(DOMAIN, '/waits', 0, 1, 'x'),
    ]);
    const edited = { ...link({ path: '/f0' }), updatedAt: 5 } as unknown as KVRouteConfig;
    expect(await afterRouteWrite(env, DOMAIN, edited)).toEqual({ later: null, waits: false });
    expect(await rowOf('/f0')).toMatchObject({ listed: 1, title: 'Onboarding pack' });
    const other = { path: '/waits', updatedAt: 5 } as KVRouteConfig;
    await afterRouteWrite(env, DOMAIN, other);
    expect(await rowOf('/waits')).toMatchObject({ listed: 0, waiting: 0, title: '' });
  });

  it('a slow save never lists a link over the row of a newer one', async () => {
    await putRow(env.DB, DOMAIN, '/onboarding', unlistedRow(9));
    await afterRouteWrite(env, DOMAIN, savedAt('/onboarding'));
    expect(await rowOf('/onboarding')).toMatchObject({ listed: 0, version: 9 });
    await afterRouteWrite(env, DOMAIN, { ...savedAt('/onboarding'), updatedAt: 9 });
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('two marks at the same moment cannot both take the last place', async () => {
    const row = env.DB.prepare(
      'INSERT INTO gallery_links (domain, path, listed, title, version) VALUES (?, ?, 1, ?, 1)',
    );
    await env.DB.batch(
      Array.from({ length: GALLERY_MAX_LINKS - 1 }, (_, i) => row.bind(DOMAIN, `/f${i}`, 'Full')),
    );
    const answers = await Promise.all(
      ['/one', '/two'].map(path => afterRouteWrite(env, DOMAIN, savedAt(path))),
    );
    expect(answers.filter(({ waits }) => waits)).toHaveLength(1);
    expect(await listedPaths()).toHaveLength(GALLERY_MAX_LINKS);
  });

  it('a create that waits for the list never overwrites a link made meanwhile', async () => {
    const other = { path: '/onboarding', type: 'redirect', target: 'https://example.com/other' };
    const slow = hangingOn('gallery_links');
    const first = call('POST', `/routes?domain=${DOMAIN}`, link(), { env: { DB: slow } });
    await scheduler.wait(500);
    expect((await create(other)).status).toBe(201);
    expect((await first).status).toBe(409);
    expect((await stored('/onboarding'))?.['target']).toBe(other.target);
  });

  it('refuses the mark on a domain without a gallery, by update, seed and move too', async () => {
    expect((await create(link(), 'example.com')).body.error).toBe(GALLERY_ERRORS.domain);
    await create(link({ showInGallery: undefined, galleryTitle: undefined }));
    expect((await update('/onboarding', { showInGallery: true })).body.error).toBe(
      GALLERY_ERRORS.title,
    );
    const seeded = await call('POST', `/routes/seed?domain=${DOMAIN}`, {
      routes: [link({ path: '/x/*' })],
    });
    expect(JSON.stringify(seeded.body)).toContain(GALLERY_ERRORS.wildcard);
    const moved = await call(
      'POST',
      `/routes/migrate?domain=${DOMAIN}&oldPath=/onboarding&newPath=/w/*`,
      { showInGallery: true, galleryTitle: 'T' },
    );
    expect(moved.body.error).toBe(GALLERY_ERRORS.wildcard);
    expect(await listedPaths()).toEqual([]);
  });

  it('takes a link back whole as it was read, also where it could no longer be marked', async () => {
    const answer = await create(link({ galleryDescription: 'What to bring' }));
    const whole = { ...answer.body.data, galleryNote: 'Follows later.' };
    expect((await update('/onboarding', whole)).status).toBe(200);
    expect(await stored('/onboarding')).not.toHaveProperty('galleryNote');
    expect(await listedPaths()).toEqual(['/onboarding']);
    // Marked while its domain had a gallery, which the operator has since taken out
    const old = { ...link(), createdAt: 1, updatedAt: 1 };
    await env.ROUTES.put('user5.example.com:/onboarding', JSON.stringify(old));
    const at = '/routes?domain=user5.example.com&path=/onboarding';
    expect((await call('PUT', at, old)).status).toBe(200);
    const again = await call('PUT', at, { ...old, target: 'https://example.com/new' });
    expect(again).toMatchObject({
      status: 200,
      body: { data: { showInGallery: true, galleryNote: GALLERY_IGNORED_NOTE } },
    });
    expect((await call('PUT', at, { target: 'https://example.com/new' })).status).toBe(200);
    await env.ROUTES.delete('user5.example.com:/onboarding');
  });

  it('a seed and a move of marked links work on a domain taken out since, and say so', async () => {
    const seed = await call('POST', '/routes/seed?domain=user5.example.com', {
      routes: [link(), { path: '/b', type: 'redirect', target: 'https://example.com/b' }],
    });
    expect(seed).toMatchObject({
      status: 200,
      body: { data: { created: 2, galleryNote: GALLERY_IGNORED_NOTE } },
    });
    const { updatedAt: _at, ...whole } = (await stored('/onboarding', 'user5.example.com')) ?? {};
    const moved = await call(
      'POST',
      '/routes/migrate?domain=user5.example.com&oldPath=/onboarding&newPath=/new',
      { ...whole, target: 'https://example.com/new' },
    );
    expect(moved).toMatchObject({
      status: 200,
      body: { data: { galleryNote: GALLERY_IGNORED_NOTE } },
    });
    // A mark somebody makes now is still a mistake there
    const at = '/routes?domain=user5.example.com&path=/b';
    const mark = { showInGallery: true, galleryTitle: 'B' };
    expect((await call('PUT', at, mark)).body.error).toBe(GALLERY_ERRORS.domain);
    for (const path of ['/new', '/b']) await env.ROUTES.delete(`user5.example.com:${path}`);
  });

  it('never refuses an edit that does not name a gallery field', async () => {
    await create(link());
    const answer = await update('/onboarding', {
      target: 'https://dash.your-tailnet.ts.net/board',
    });
    expect(answer.status).toBe(200);
    expect(await listedPaths()).toEqual([]);
  });
});

/** The save that marked it, whose row is still on its way. */
const late = async () => {
  await create(link());
  const marked = (await stored('/onboarding')) as unknown as KVRouteConfig;
  await env.DB.prepare('DELETE FROM gallery_links').run();
  const arrive = () => afterRouteWrite(env, DOMAIN, marked);
  // What KV may still answer: the link as it was before it was marked
  const { showInGallery: _mark, ...rest } = marked;
  const old: KVRouteConfig = { ...rest, updatedAt: marked.updatedAt - 1 };
  return { marked, old, arrive };
};

describe('taking a link off', () => {
  beforeEach(async () => {
    await create(link());
  });

  it('starts from a listed link', async () => {
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  const removals: [string, () => Promise<{ status: number }>][] = [
    ['unmarking it', () => update('/onboarding', { showInGallery: false })],
    ['disabling it', () => update('/onboarding', { enabled: false })],
    [
      'clearing its credential-shaped replacement',
      () =>
        update('/onboarding', {
          target: 'https://example.com/?api_key=1',
          acknowledgeCredentialTarget: true,
        }),
    ],
    ['deleting it', () => call('DELETE', `/routes?domain=${DOMAIN}&path=/onboarding`)],
    [
      'transferring it',
      () =>
        call('POST', '/routes/transfer', {
          path: '/onboarding',
          fromDomain: DOMAIN,
          toDomain: 'user1.example.com',
        }),
    ],
  ];
  it.each(removals)('%s removes it, and its text, at once', async (_name, remove) => {
    expect((await remove()).status).toBe(200);
    expect(await listedPaths()).toEqual([]);
    expect(await rowOf('/onboarding')).toMatchObject({ listed: 0, title: '', description: null });
  });

  it('a move lists the new address only; a transfer arrives without gallery fields', async () => {
    await call('POST', `/routes/migrate?domain=${DOMAIN}&oldPath=/onboarding&newPath=/start`);
    expect(await listedPaths()).toEqual(['/start']);
    await call('POST', '/routes/transfer', {
      path: '/start',
      fromDomain: DOMAIN,
      toDomain: 'user1.example.com',
    });
    expect(await listedPaths('user1.example.com')).toEqual([]);
    const arrived = await stored('/start', 'user1.example.com');
    expect(Object.keys(arrived ?? {}).filter(key => /gallery/i.test(key))).toEqual([]);
  });

  it.each([
    ['unmarked', 'PUT', `/routes?domain=${DOMAIN}&path=/onboarding`, { showInGallery: false }],
    ['disabled', 'PUT', `/routes?domain=${DOMAIN}&path=/onboarding`, { enabled: false }],
    ['deleted', 'DELETE', `/routes?domain=${DOMAIN}&path=/onboarding`, undefined],
    ['moved', 'POST', `/routes/migrate?domain=${DOMAIN}&oldPath=/onboarding&newPath=/x`, undefined],
    [
      'transferred',
      'POST',
      '/routes/transfer',
      { path: '/onboarding', fromDomain: DOMAIN, toDomain: 'user1.example.com' },
    ],
    [
      'pointed at a private site',
      'PUT',
      `/routes?domain=${DOMAIN}&path=/onboarding`,
      { target: 'https://dash.your-tailnet.ts.net/pack' },
    ],
  ] as const)(
    'a link that is %s is saved at once while the list cannot be reached, and its entry goes later',
    async (_what, method, path, body) => {
      const answer = await call(method, path, body, { env: { DB: brokenDb } });
      expect(answer.status).toBe(200);
      expect(answer.body.data?.['galleryNote']).toBe(GALLERY_DELAYED_NOTE);
      const now = await stored('/onboarding');
      expect(
        now?.['enabled'] !== false &&
          now?.['showInGallery'] === true &&
          now?.['target'] === link().target,
      ).toBe(false);
      const logged = errors.mock.calls.map(String).join();
      expect(logged).toContain('gallery-unlist-delayed');
      expect(logged).toContain('gallery-retry-failed');
      expect(logged).not.toMatch(/onboarding|hidden-target/i);

      // Still listed until the list answers again; then the comparison removes it
      expect(await listedPaths()).toEqual(['/onboarding']);
      await compareGalleries(env, Date.now() + SETTLED_AFTER_MS + 1);
      expect(await listedPaths()).not.toContain('/onboarding');
    },
  );

  it('a visitor cannot open a link disabled while the list cannot be reached', async () => {
    expect(await visitStatus()).toBe(302);
    await update('/onboarding', { enabled: false }, { env: { DB: brokenDb } });
    expect(await visitStatus()).toBe(404);
  });

  it('one retry in the background removes the entry when the list answers again', async () => {
    let failed = false;
    const recovering = new Proxy(env.DB, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (property === 'prepare') {
          return (sql: string) => {
            // The first write to the list; the look before it is a read
            if (!failed && !sql.startsWith('select')) {
              failed = true;
              throw new Error('D1_ERROR: unavailable');
            }
            return target.prepare(sql);
          };
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const answer = await update('/onboarding', { enabled: false }, { env: { DB: recovering } });
    expect(answer.body.data?.['galleryNote']).toBe(GALLERY_DELAYED_NOTE);
    expect(await listedPaths()).toEqual([]);
  });

  it('a list that never answers does not hold up a removal', async () => {
    const retry = beforeRouteWrite(
      { ...env, DB: hangingOn('gallery_links') },
      DOMAIN,
      '/onboarding',
      (await stored('/onboarding')) as never,
      null,
    );
    expect(await retry).toBeTypeOf('function');
  });

  it('an edit that keeps it listed needs no list first, so it is saved', async () => {
    const answer = await update('/onboarding', { galleryTitle: 'New' }, { env: { DB: brokenDb } });
    expect(answer.status).toBe(200);
  });

  it('when the route write fails after the first step, the link comes back once ten minutes have passed', async () => {
    const answer = await update('/onboarding', { enabled: false }, { env: { ROUTES: readOnlyKv } });
    expect(answer.status).toBe(500);
    expect(await stored('/onboarding')).toMatchObject({ enabled: true });
    expect(await listedPaths()).toEqual([]);
    await compareGalleries(env, Date.now());
    expect(await listedPaths()).toEqual([]);
    await compareGalleries(env, Date.now() + SETTLED_AFTER_MS + 1);
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('a refused move, transfer or save leaves the page as it is', async () => {
    await create({ path: '/taken', type: 'redirect', target: 'https://example.com/a' });
    await create(
      { path: '/onboarding', type: 'redirect', target: 'https://example.com/b' },
      'user1.example.com',
    );
    const before = await rowOf('/onboarding');
    const move = `/routes/migrate?domain=${DOMAIN}&oldPath=/onboarding&newPath=/taken`;
    expect((await call('POST', move)).status).toBe(409);
    const transfer = { path: '/onboarding', fromDomain: DOMAIN, toDomain: 'user1.example.com' };
    expect((await call('POST', '/routes/transfer', transfer)).status).toBe(409);
    // Changed between the read the checks ran on and the one before the write
    let reads = 0;
    const changing = new Proxy(env.ROUTES, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          if (property === 'get' && args[0] === `${DOMAIN}:/onboarding` && ++reads === 2) {
            const now = await stored('/onboarding');
            await env.ROUTES.put(
              `${DOMAIN}:/onboarding`,
              JSON.stringify({ ...now, target: 'https://example.com/new', updatedAt: 1 }),
            );
          }
          return value.apply(target, args);
        };
      },
    });
    const save = await update('/onboarding', { enabled: false }, { env: { ROUTES: changing } });
    expect(save.status).toBe(409);
    expect(await rowOf('/onboarding')).toEqual(before);
  });

  it('a save of an unmarked link takes off the row another save left', async () => {
    await update('/onboarding', { showInGallery: false });
    const saved = (await stored('/onboarding'))?.['updatedAt'] as number;
    const row = { ...unlistedRow(saved + 1), listed: true, title: 'Left behind' };
    await putRow(env.DB, DOMAIN, '/onboarding', row);
    const unmarked = { path: '/onboarding', updatedAt: saved } as KVRouteConfig;
    // A row listed by a newer save stays
    await afterRouteWrite(env, DOMAIN, unmarked);
    expect(await listedPaths()).toEqual(['/onboarding']);
    await update('/onboarding', { cacheControl: 'no-store' });
    expect(await listedPaths()).toEqual([]);
  });

  it('deleting its record once that cannot be read removes it', async () => {
    await env.ROUTES.put(`${DOMAIN}:/onboarding`, '{"broken":');
    const answer = await call(
      'DELETE',
      `/routes?domain=${DOMAIN}&path=/onboarding&recover=invalid`,
    );
    expect(answer.status).toBe(200);
    expect(await listedPaths()).toEqual([]);
  });

  it('a removal of an unmarked link only logs that the list cannot be reached', async () => {
    await create(link({ path: '/plain', showInGallery: undefined }));
    errors.mockClear();
    const answer = await call('DELETE', `/routes?domain=${DOMAIN}&path=/plain`, undefined, {
      env: { DB: brokenDb },
    });
    expect(answer.status).toBe(200);
    expect(answer.body.data).toBeUndefined();
    const logged = errors.mock.calls.map(String).join();
    expect(logged).toContain('gallery-unlist-skipped');
    expect(logged).not.toContain('plain');
  });

  it('before the migration, saves and removals work without a word', async () => {
    await create(link({ path: '/plain', showInGallery: undefined }));
    await env.DB.prepare('DROP TABLE gallery_links').run();
    errors.mockClear();
    for (const path of ['/plain', '/onboarding']) {
      expect((await update(path, { enabled: false })).status).toBe(200);
      const answer = await call('DELETE', `/routes?domain=${DOMAIN}&path=${path}`);
      expect(answer.status).toBe(200);
      expect(answer.body.data).toBeUndefined();
    }
    // A marked link's own save says once that it could not be listed
    const lines = errors.mock.calls.map(String).filter(line => line.includes('gallery'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('gallery-list-failed');
  });

  it('a removal seen through a stale copy still clears the row', async () => {
    const before = { ...(await stored('/onboarding')), showInGallery: undefined } as never;
    await beforeRouteWrite(env, DOMAIN, '/onboarding', before, null);
    expect(await listedPaths()).toEqual([]);
  });

  it('a slower, older listing never puts a removed link back', async () => {
    const row = await rowOf('/onboarding');
    await update('/onboarding', { enabled: false });
    await putRow(env.DB, DOMAIN, '/onboarding', {
      ...unlistedRow(row!.version),
      listed: true,
      title: 'Onboarding pack',
    });
    expect(await listedPaths()).toEqual([]);
  });

  describe('the first row of a save arrives after the link is gone again', () => {
    it.each<[string, (old: KVRouteConfig) => Promise<unknown>]>([
      ['deleted or moved away', old => beforeRouteWrite(env, DOMAIN, '/onboarding', old, null)],
      [
        'saved without the mark',
        old => afterRouteWrite(env, DOMAIN, { ...old, updatedAt: Date.now() + 1 }),
      ],
    ])('%s through an old, unmarked copy: it is not listed', async (_label, remove) => {
      const { old, arrive } = await late();
      await remove(old);
      await arrive();
      expect(await listedPaths()).toEqual([]);
    });

    it('nor when another removal was there before that save', async () => {
      const { marked, old, arrive } = await late();
      await putRow(env.DB, DOMAIN, '/onboarding', unlistedRow(marked.updatedAt - 5));
      await beforeRouteWrite(env, DOMAIN, '/onboarding', old, null);
      await arrive();
      expect(await listedPaths()).toEqual([]);
    });

    it('a new marked link at that address is listed at once', async () => {
      await create(link({ showInGallery: undefined }));
      await call('DELETE', `/routes?domain=${DOMAIN}&path=/onboarding`);
      await scheduler.wait(5);
      await create(link());
      expect(await listedPaths()).toEqual(['/onboarding']);
    });
  });

  it('can be listed again afterwards', async () => {
    await update('/onboarding', { enabled: false });
    await update('/onboarding', { enabled: true });
    expect(await listedPaths()).toEqual(['/onboarding']);
  });
});
