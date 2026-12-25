/**
 * What a redirect may lead to: https, http, mailto and tel. A write that gives a
 * route another target is refused, on every path that writes one. A route from
 * before the rule stays manageable and opens nothing. Driven through the real
 * admin router and the real Worker.
 */
import { env } from 'cloudflare:test';
import { REDIRECT_TARGET_MESSAGE } from '@bifrost/shared';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminRoutes } from '../../src/routes/admin';
import type { AppEnv } from '../../src/types';
import {
  clearAllRoutes,
  createAuditLogsTable,
  createLegacyRecorderTables,
  createSettlingExecutionContext,
  seedRoute,
  TEST_DOMAIN,
} from '../helpers';

const OTHER_DOMAIN = 'links.example.com';
const AGE = { createdAt: 1, updatedAt: 1 };
const OLD = 'ms-word:ofe|u|https://files.example.com/a.docx';

const call = async (method: string, path: string, body?: unknown): Promise<Response> =>
  new Hono<AppEnv>().route('/api', adminRoutes).fetch(
    new Request(`https://example.com/api${path}`, {
      method,
      headers: { 'X-Admin-Key': 'test-api-key-12345', 'Content-Type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'example.com' },
  );
const stored = async (path: string, domain: string = TEST_DOMAIN) =>
  env.ROUTES.get<Record<string, unknown>>(`${domain}:${path}`, 'json');
const update = (path: string, body: unknown) =>
  call('PUT', `/routes?domain=${TEST_DOMAIN}&path=${encodeURIComponent(path)}`, body);
const create = (body: unknown) => call('POST', `/routes?domain=${TEST_DOMAIN}`, body);

async function open(path: string): Promise<Response> {
  const { default: worker } = await import('../../src/index');
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(new Request(`https://${TEST_DOMAIN}${path}`), env, ctx);
  await settled();
  return response;
}

describe('redirect targets', () => {
  beforeAll(async () => {
    await createLegacyRecorderTables();
    await createAuditLogsTable();
  });
  beforeEach(async () => {
    await clearAllRoutes();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    'https://example.com/a',
    'http://example.com/a',
    'HTTPS://example.com/a',
    'mailto:someone@example.com?subject=Hello',
    'tel:+15550100',
  ])('stores %s and leads there', async target => {
    expect((await create({ path: '/a', type: 'redirect', target })).status).toBe(201);
    const opened = await open('/a');
    expect(opened.status).toBe(302);
    expect(opened.headers.get('Location')).toBe(new URL(target).href);
  });

  describe.each([
    'javascript:alert(1)',
    'java\u00a0script:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<p>x</p>',
    'file:///etc/passwd',
    'ftp://files.example.com/a',
    'intent://scan/#Intent;scheme=zxing;end',
    OLD,
    'example.com/a',
    '//example.com/a',
    'https:example.com/a',
    'https:/example.com/a',
  ])('%j', target => {
    it('is refused by create, update, a move with changes, and seed; nothing is written', async () => {
      await seedRoute({ path: '/is', type: 'redirect', target: 'https://example.com/', ...AGE });
      await seedRoute({ path: '/file', type: 'r2', target: 'a.pdf', bucket: 'files', ...AGE });

      const move = `/routes/migrate?domain=${TEST_DOMAIN}&oldPath=/is&newPath=/moved`;
      for (const response of [
        await create({ path: '/new', type: 'redirect', target }),
        await create({ path: '/new', type: 'redirect', target, enabled: false }),
        await update('/is', { target }),
        await update('/file', { type: 'redirect', target }),
        await call('POST', move, { target }),
      ]) {
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          success: false,
          error: REDIRECT_TARGET_MESSAGE,
        });
      }
      const seeded = await call('POST', `/routes/seed?domain=${TEST_DOMAIN}`, {
        routes: [
          { path: '/fine', type: 'redirect', target: 'https://example.com/' },
          { path: '/new', type: 'redirect', target },
        ],
      });
      expect(seeded.status).toBe(400);
      expect(await seeded.json()).toMatchObject({
        details: [{ path: '/new', issues: [{ message: REDIRECT_TARGET_MESSAGE }] }],
      });

      expect((await stored('/is'))?.['target']).toBe('https://example.com/');
      expect((await stored('/file'))?.['type']).toBe('r2');
      for (const path of ['/new', '/moved', '/fine']) expect(await stored(path)).toBeNull();
    });
  });

  it('asks nothing of a file link, whose target is no address', async () => {
    const file = { path: '/f', type: 'r2', target: 'docs/a.pdf', bucket: 'files' };
    expect((await create(file)).status).toBe(201);
  });

  describe('a link from before the rule', () => {
    beforeEach(() => seedRoute({ path: '/old', type: 'redirect', target: OLD, ...AGE }));

    it('is listed and read as it is', async () => {
      const list = await call('GET', `/routes?domain=${TEST_DOMAIN}`);
      expect(await list.json()).toMatchObject({
        data: { routes: [{ path: '/old', target: OLD }] },
      });
    });

    it('takes other edits, also when the whole link is sent back', async () => {
      expect((await update('/old', { cacheControl: 'no-store' })).status).toBe(200);
      const whole = { type: 'redirect', target: OLD, statusCode: 301, enabled: true };
      expect((await update('/old', whole)).status).toBe(200);
      expect(await stored('/old')).toMatchObject({ cacheControl: 'no-store', statusCode: 301 });
    });

    it('is switched off, moved, transferred and deleted', async () => {
      expect((await update('/old', { enabled: false })).status).toBe(200);
      const move = `/routes/migrate?domain=${TEST_DOMAIN}&oldPath=/old&newPath=/moved`;
      expect((await call('POST', move)).status).toBe(200);
      const transfer = { path: '/moved', fromDomain: TEST_DOMAIN, toDomain: OTHER_DOMAIN };
      expect((await call('POST', '/routes/transfer', transfer)).status).toBe(200);
      expect(await stored('/moved', OTHER_DOMAIN)).toMatchObject({ target: OLD, enabled: false });
      const gone = await call('DELETE', `/routes?domain=${OTHER_DOMAIN}&path=/moved`);
      expect(gone.status).toBe(200);
      expect(await stored('/moved', OTHER_DOMAIN)).toBeNull();
    });

    it('is not given another refused target, and works again with an allowed one', async () => {
      expect((await update('/old', { target: 'ms-excel:ofe|u|x' })).status).toBe(400);
      expect((await update('/old', { target: 'https://example.com/a' })).status).toBe(200);
      expect((await open('/old')).headers.get('Location')).toBe('https://example.com/a');
    });

    it.each([
      ['another scheme', OLD],
      ['no address at all', 'example.com/ms-word'],
      ['a web address not written in full', 'https:example.com/ms-word'],
      ['one with a single slash', 'http:/example.com/ms-word'],
    ])('opens nothing: 404 without a Location, and no click: %s', async (_name, target) => {
      await seedRoute({ path: '/old', type: 'redirect', target, ...AGE });
      await env.DB.prepare('DELETE FROM link_clicks').run();
      const opened = await open('/old');
      expect(opened.status).toBe(404);
      expect(opened.headers.get('Location')).toBeNull();
      expect(await opened.text()).not.toContain('ms-word');
      const clicks = await env.DB.prepare('SELECT COUNT(*) AS n FROM link_clicks').first('n');
      expect(clicks).toBe(0);
    });
  });
});
