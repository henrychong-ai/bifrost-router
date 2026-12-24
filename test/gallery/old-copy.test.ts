/**
 * KV can answer with an old copy of a link. An edit built on one must not bring back a
 * link that was taken off its gallery page: the gallery row knows the newer save.
 */
import { env } from 'cloudflare:test';
import { GALLERY_MARK_OFF_NOTE } from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { compareGalleries, REMOVALS_KEPT_MS } from '../../src/gallery/compare';
import { SETTLED_AFTER_MS } from '../../src/gallery/store';
import type { Bindings } from '../../src/types';
import { clearAllRoutes, createAuditLogsTable } from '../helpers';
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

const KEY = `${DOMAIN}:/onboarding`;
const stored = async (key = KEY) =>
  (await env.ROUTES.get(key, 'json')) as Record<string, unknown> | null;

/** KV that still answers with `copy` for the link, as a location far away does. */
const kvWith = (copy: unknown, key = KEY): { env: Partial<Bindings> } => ({
  env: {
    ROUTES: new Proxy(env.ROUTES, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) =>
          property === 'get' && args[0] === key
            ? Promise.resolve(JSON.stringify(copy))
            : value.apply(target, args);
      },
    }),
  },
});
const REFUSED = { status: 409, body: { error: 'ROUTE_SOURCE_CHANGED' } };
const move = `/routes/migrate?domain=${DOMAIN}&oldPath=/onboarding&newPath=/start`;

let errors: MockInstance;
let marked: Record<string, unknown>;
beforeEach(async () => {
  await clearAllRoutes();
  await freshGalleryTables();
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  await create(link());
  marked = (await stored()) ?? {};
});
afterEach(() => vi.restoreAllMocks());

describe('a link taken off its page, while KV still answers with the marked copy', () => {
  beforeEach(async () => {
    await update('/onboarding', { showInGallery: false });
  });

  it('starts from a link that is off the page', async () => {
    expect(await listedPaths()).toEqual([]);
  });

  it.each<[string, () => ReturnType<typeof call>]>([
    ['an edit of something else', () => update('/onboarding', { statusCode: 301 }, kvWith(marked))],
    ['a move', () => call('POST', move, undefined, kvWith(marked))],
    ['a move with changes', () => call('POST', move, { statusCode: 301 }, kvWith(marked))],
    ['the whole link sent back', () => update('/onboarding', marked, kvWith(marked))],
  ])('%s is refused, and nothing is saved', async (_label, write) => {
    const before = await stored();
    expect(await write()).toMatchObject(REFUSED);
    expect(await stored()).toEqual(before);
    expect(await stored(`${DOMAIN}:/start`)).toBeNull();
    expect(await listedPaths()).toEqual([]);
  });

  it.each([
    ['unmarking it again', { showInGallery: false }],
    ['disabling it', { enabled: false }],
    ['a target that is never listed', { target: 'https://dash.your-tailnet.ts.net/pack' }],
  ])('%s goes through: it stays off the page', async (_label, patch) => {
    expect((await update('/onboarding', patch, kvWith(marked))).status).toBe(200);
    expect(await listedPaths()).toEqual([]);
  });

  const isPrivate = { target: 'https://dash.your-tailnet.ts.net/pack' };
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['disabled', { enabled: false }, { enabled: true }],
    ['pointed at a private site', isPrivate, { target: 'https://forms.example.com/public' }],
  ])('once it is %s, the mark of that copy is off, and stays off', async (_label, off, on) => {
    const answer = await update('/onboarding', off, kvWith(marked));
    expect(answer).toMatchObject({
      status: 200,
      body: { data: { showInGallery: false, galleryNote: GALLERY_MARK_OFF_NOTE } },
    });
    // The second step, on the link as it is stored now
    expect((await update('/onboarding', on)).status).toBe(200);
    expect(await stored()).toMatchObject({ showInGallery: false, galleryTitle: 'Onboarding pack' });
    expect(await listedPaths()).toEqual([]);
  });

  it('moved while that copy is disabled, and then enabled, it stays off', async () => {
    const copy = { ...marked, enabled: false };
    const moved = await call('POST', move, undefined, kvWith(copy));
    expect(moved).toMatchObject({
      status: 200,
      body: { data: { showInGallery: false, galleryNote: GALLERY_MARK_OFF_NOTE } },
    });
    expect((await update('/start', { enabled: true })).status).toBe(200);
    expect(await listedPaths()).toEqual([]);
  });

  it.each<[string, string, () => ReturnType<typeof call>, object]>([
    [
      'a switch',
      'update',
      () => update('/onboarding', { enabled: false }, kvWith(marked)),
      { before: { showInGallery: true }, after: { enabled: false, showInGallery: false } },
    ],
    [
      'a plain move',
      'migrate',
      () => call('POST', move, undefined, kvWith({ ...marked, enabled: false })),
      { before: { showInGallery: true }, edited: { showInGallery: false } },
    ],
  ])(
    'the audit row of %s shows that the mark went off with it',
    async (_label, action, save, says) => {
      await createAuditLogsTable();
      await env.DB.prepare('DELETE FROM audit_logs').run();
      await save();
      const row = await env.DB.prepare('SELECT action, details FROM audit_logs').first<{
        action: string;
        details: string;
      }>();
      expect(row?.action).toBe(action);
      expect(JSON.parse(row?.details ?? '{}')).toMatchObject(says);
    },
  );

  it.each<[string, string, (body: object) => ReturnType<typeof call>]>([
    ['an edit', '/onboarding', body => update('/onboarding', { ...body }, kvWith(marked))],
    ['a move', '/start', body => call('POST', move, body, kvWith(marked))],
  ])('a mark that %s sets itself stays, also on a link it disables', async (_label, path, save) => {
    const again = { enabled: false, showInGallery: true, galleryTitle: 'Again' };
    const answer = await save(again);
    expect(answer).toMatchObject({ status: 200, body: { data: { showInGallery: true } } });
    expect(answer.body.data).not.toHaveProperty('galleryNote');
    expect((await update(path, { enabled: true })).status).toBe(200);
    expect(await listedPaths()).toEqual([path]);
  });

  it('sent back whole and disabled, much later, it does not bring the mark along', async () => {
    const version = (await rowOf('/onboarding'))?.version ?? 0;
    vi.spyOn(Date, 'now').mockReturnValue(version + SETTLED_AFTER_MS * 6);
    expect((await update('/onboarding', { ...marked, enabled: false })).status).toBe(200);
    expect(await stored()).toMatchObject({ enabled: false, showInGallery: false });
  });

  it('not even once the row of its removal is forgotten', async () => {
    const version = (await rowOf('/onboarding'))?.version ?? 0;
    const later = version + REMOVALS_KEPT_MS * 2;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await compareGalleries(env, later);
    expect(await rowOf('/onboarding')).toBeNull();
    expect(await update('/onboarding', marked)).toMatchObject(REFUSED);
    const off = await update('/onboarding', { ...marked, enabled: false });
    expect(off).toMatchObject({ status: 200, body: { data: { showInGallery: false } } });
  });

  it('a link read before, sent back whole at any time later, does not bring it back', async () => {
    const row = await rowOf('/onboarding');
    vi.spyOn(Date, 'now').mockReturnValue((row?.version ?? 0) + SETTLED_AFTER_MS * 6);
    expect(await update('/onboarding', marked)).toMatchObject(REFUSED);
    expect(await listedPaths()).toEqual([]);
    // Without the old save time it is a mark somebody makes now
    const { updatedAt: _old, ...now } = marked;
    expect((await update('/onboarding', now)).status).toBe(200);
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('can be marked again at once', async () => {
    const saved = (await stored())?.['updatedAt'];
    expect((await rowOf('/onboarding'))?.version).toBe(saved);
    expect((await update('/onboarding', { showInGallery: true })).status).toBe(200);
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it.each([
    ['cannot be read', () => brokenDb],
    ['never answers', () => hangingOn('select "version"')],
  ])('while the list %s the edit goes through, with one line in the log', async (_label, db) => {
    const options = kvWith(marked);
    const answer = await update(
      '/onboarding',
      { statusCode: 301 },
      { env: { ...options.env, DB: db() } },
    );
    expect(answer.status).toBe(200);
    const lines = errors.mock.calls.map(String).filter(line => line.includes('gallery-age-unread'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('onboarding');
  });
});

it('a link that was never marked, sent back whole with a mark after somebody else saved it', async () => {
  await create(link({ path: '/plain', showInGallery: undefined }));
  const read = await stored(`${DOMAIN}:/plain`);
  await scheduler.wait(5);
  await update('/plain', { statusCode: 301 });
  expect(await update('/plain', { ...read, showInGallery: true })).toMatchObject(REFUSED);
  const now = await stored(`${DOMAIN}:/plain`);
  expect(now).toMatchObject({ statusCode: 301 });
  expect((await update('/plain', { ...now, showInGallery: true })).status).toBe(200);
  expect(await listedPaths()).toContain('/plain');
});

describe('an edit that is never refused for it', () => {
  it('one after another, on a listed link', async () => {
    for (const galleryTitle of ['One', 'Two', 'Three']) {
      expect((await update('/onboarding', { galleryTitle })).status).toBe(200);
    }
    expect((await call('POST', move)).status).toBe(200);
    const back = `/routes/migrate?domain=${DOMAIN}&oldPath=/start&newPath=/onboarding`;
    expect((await call('POST', back)).status).toBe(200);
    expect((await update('/onboarding', { enabled: false })).status).toBe(200);
    expect((await update('/onboarding', { enabled: true })).status).toBe(200);
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('a link read a while ago and sent back whole, while it is on the page', async () => {
    await update('/onboarding', { galleryTitle: 'Newer' });
    expect((await update('/onboarding', marked)).status).toBe(200);
  });

  it('disabling a link keeps its mark while the newer save has it on the page', async () => {
    await update('/onboarding', { galleryTitle: 'Newer' });
    const off = await update('/onboarding', { enabled: false }, kvWith(marked));
    expect(off).toMatchObject({ status: 200, body: { data: { showInGallery: true } } });
    expect(off.body.data).not.toHaveProperty('galleryNote');
    expect(await listedPaths()).toEqual([]);
  });

  it('a link restored straight into KV, read, marked, and sent back whole', async () => {
    // Older than the row of the link that was listed there since
    const restored = { ...marked, showInGallery: false, updatedAt: 1 };
    await env.ROUTES.put(KEY, JSON.stringify(restored));
    const version = (await rowOf('/onboarding'))?.version ?? 0;
    vi.spyOn(Date, 'now').mockReturnValue(version + SETTLED_AFTER_MS + 1);
    const whole = { ...restored, showInGallery: true };
    expect((await update('/onboarding', whole)).status).toBe(200);
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('marking a link right after another edit, while KV still answers with the link before it', async () => {
    await create(link({ path: '/onboarding-2', showInGallery: undefined }));
    const before = await stored(`${DOMAIN}:/onboarding-2`);
    await scheduler.wait(5);
    await update('/onboarding-2', { statusCode: 301 });
    const behind = kvWith(before, `${DOMAIN}:/onboarding-2`);
    expect((await update('/onboarding-2', { showInGallery: true }, behind)).status).toBe(200);
    expect(await listedPaths()).toContain('/onboarding-2');
  });

  it('a link made or seeded where another was taken off', async () => {
    await call('DELETE', `/routes?domain=${DOMAIN}&path=/onboarding`);
    // Its removal failed, so the seed takes the row off
    await env.DB.prepare('UPDATE gallery_links SET listed = 1, version = 1').run();
    const plain = { path: '/onboarding', type: 'redirect', target: 'https://example.com/other' };
    await call('POST', `/routes/seed?domain=${DOMAIN}`, { routes: [plain] });
    const mark = { showInGallery: true, galleryTitle: 'Other' };
    expect((await update('/onboarding', mark)).status).toBe(200);
    expect(await listedPaths()).toEqual(['/onboarding']);
  });

  it('a link whose row the comparison left newer than its save', async () => {
    // Taken off for a write that then failed, and put back ten minutes later
    await env.DB.prepare('UPDATE gallery_links SET listed = 0, version = version + 5').run();
    const later = Date.now() + SETTLED_AFTER_MS + 10;
    await compareGalleries(env, later);
    expect(await listedPaths()).toEqual(['/onboarding']);
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect((await update('/onboarding', { statusCode: 301 })).status).toBe(200);
  });

  it('an unmarked link asks the list nothing before it is saved', async () => {
    await create(link({ path: '/plain', showInGallery: undefined }));
    const asked: string[] = [];
    const db = hangingOn('no such table', sql => asked.push(sql));
    await update('/plain', { statusCode: 301 }, { env: { DB: db } });
    expect(asked.filter(sql => sql.startsWith('select') && sql.includes('gallery'))).toEqual([]);
  });
});

it('a save is later than the one it replaces, also when that has a clock ahead of ours', async () => {
  const ahead = Date.now() + 60_000;
  await env.ROUTES.put(KEY, JSON.stringify({ ...marked, updatedAt: ahead }));
  await env.DB.prepare('UPDATE gallery_links SET version = ?').bind(ahead).run();
  expect((await update('/onboarding', { showInGallery: false })).body.data?.['updatedAt']).toBe(
    ahead + 1,
  );
  expect(await rowOf('/onboarding')).toMatchObject({ listed: 0, version: ahead + 1 });
});

it('a delete takes such a link off too', async () => {
  const ahead = Date.now() + 60_000;
  await env.ROUTES.put(KEY, JSON.stringify({ ...marked, updatedAt: ahead }));
  await env.DB.prepare('UPDATE gallery_links SET version = ?').bind(ahead).run();
  await call('DELETE', `/routes?domain=${DOMAIN}&path=/onboarding`);
  expect(await rowOf('/onboarding')).toMatchObject({ listed: 0, version: ahead + 1 });
});
