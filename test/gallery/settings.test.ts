/** GET /api/gallery and the per-domain switches. */
import { env } from 'cloudflare:test';
import { GALLERY_ERRORS } from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from '../../src/types';
import { clearAllRoutes, createAuditLogsTable } from '../helpers';
import {
  ADMIN_HOST,
  API_KEY,
  call,
  create,
  DOMAIN,
  fetchSettled,
  freshGalleryTables,
  GALLERIES,
  link,
} from './helpers';

interface Gallery {
  domain: string;
  settings: Record<string, boolean>;
  rootLinkEnabled: boolean;
  links: { path: string }[];
}
const galleries = async (query = '', options = {}) =>
  (await call('GET', `/gallery${query}`, undefined, options)).body.data?.['galleries'] as Gallery[];
const put = (body: unknown, options = {}, domain: string = DOMAIN) =>
  call('PUT', `/gallery/settings?domain=${domain}`, body, options);
/** A change whose body is this very text. */
const putText = (body: string) =>
  fetchSettled(
    new Request(`https://${ADMIN_HOST}/api/gallery/settings?domain=${DOMAIN}`, {
      method: 'PUT',
      headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
      body,
    }),
    { ...env, ADMIN_API_DOMAIN: ADMIN_HOST } as Bindings,
  );
const OFF = { enabled: false, indexable: false };

const createAuditTable = async () => {
  await env.DB.prepare('DROP TABLE IF EXISTS audit_logs').run();
  await createAuditLogsTable();
};

beforeEach(async () => {
  await clearAllRoutes();
  await freshGalleryTables();
});
afterEach(() => vi.restoreAllMocks());

describe('GET /api/gallery', () => {
  it('ships off: every switch of every domain, with nothing stored', async () => {
    const all = await galleries();
    expect(all.map(({ domain }) => domain)).toEqual(GALLERIES);
    for (const { settings } of all) expect(settings).toEqual(OFF);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM gallery_settings').first('n')).toBe(0);
  });

  it('names one domain with its links in page order and whether a link at / hides the page', async () => {
    await create(link({ path: '/b', galleryTitle: 'Brochure', galleryGroup: 'brochures' }));
    await create(link({ path: '/z', galleryTitle: 'Form 10', galleryGroup: 'forms' }));
    await create(link({ path: '/y', galleryTitle: 'Form 9', galleryGroup: 'forms' }));
    await create(link({ path: '/f', galleryTitle: 'Zebra', galleryFeatured: true }));
    await create({ path: '/', type: 'redirect', target: 'https://example.com' });
    const [gallery] = await galleries(`?domain=${DOMAIN}`);
    expect(gallery?.links.map(({ path }) => path)).toEqual(['/f', '/y', '/z', '/b']);
    expect(gallery?.rootLinkEnabled).toBe(true);
    expect(JSON.stringify(gallery)).not.toMatch(/hidden-target/);
  });

  it('refuses a domain that can have no gallery', async () => {
    const answer = await call('GET', '/gallery?domain=example.com');
    expect(answer).toMatchObject({ status: 400, body: { error: GALLERY_ERRORS.domain } });
  });
});

describe('PUT /api/gallery/settings', () => {
  it('stores only what it names, for that domain only', async () => {
    expect((await put({ enabled: true })).body.data).toEqual({ ...OFF, enabled: true });
    expect((await put({ indexable: true })).body.data).toEqual({
      ...OFF,
      enabled: true,
      indexable: true,
    });
    expect((await put({ enabled: false })).body.data).toEqual({ ...OFF, indexable: true });
    const others = (await galleries()).filter(({ domain }) => domain !== DOMAIN);
    for (const { settings } of others) expect(settings).toEqual(OFF);
  });

  it('records who changed what, in the audit log and beside the switches', async () => {
    await createAuditTable();
    await put({ enabled: true });
    expect(
      await env.DB.prepare('SELECT updated_by FROM gallery_settings WHERE domain = ?')
        .bind(DOMAIN)
        .first('updated_by'),
    ).toBe('owner@example.com');
    const row = await env.DB.prepare(
      "SELECT * FROM audit_logs WHERE action = 'gallery_settings_update'",
    ).first<Record<string, unknown>>();
    expect(row).toMatchObject({
      domain: DOMAIN,
      path: '/',
      actor_login: 'owner@example.com',
      ip_address: '203.0.113.7',
    });
    expect(JSON.parse(String(row?.['details']))).toMatchObject({
      changes: { enabled: true },
      after: { ...OFF, enabled: true },
    });
  });

  it('records a change that was stored but could not be read back', async () => {
    await createAuditTable();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const unreadable = new Proxy(env.DB, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== 'function') return value;
        if (property !== 'prepare') return value.bind(target);
        return (sql: string) => {
          if (sql.startsWith('select') && sql.includes('gallery_settings')) {
            throw new Error('D1_ERROR: unavailable');
          }
          return target.prepare(sql);
        };
      },
    });
    const answer = await put({ enabled: true }, { env: { DB: unreadable } });
    expect(answer).toMatchObject({ status: 503, body: { success: false } });
    expect((await galleries(`?domain=${DOMAIN}`))[0]?.settings['enabled']).toBe(true);
    const details = await env.DB.prepare(
      "SELECT details FROM audit_logs WHERE action = 'gallery_settings_update'",
    ).first<string>('details');
    expect(JSON.parse(details ?? '')).toEqual({ changes: { enabled: true } });
  });

  it.each([[{}], [{ enabled: 'yes' }], [{ enabled: true, tracking: true }], [[]]])(
    'refuses the body %j, and changes nothing',
    async body => {
      const answer = await put(body);
      expect(answer).toMatchObject({ status: 400, body: { success: false } });
      expect((await galleries(`?domain=${DOMAIN}`))[0]?.settings).toEqual(OFF);
    },
  );

  it('refuses a body that is no JSON, or far too long, and changes nothing', async () => {
    expect((await putText('{"enabled":')).status).toBe(400);
    expect((await putText(`{"enabled":true,"x":"${'x'.repeat(2000)}"}`)).status).toBe(413);
    expect((await galleries(`?domain=${DOMAIN}`))[0]?.settings).toEqual(OFF);
  });

  it('refuses a domain without a gallery', async () => {
    for (const domain of ['bifrost.example.com', 'example.com', 'secondary.example.net']) {
      expect((await put({ enabled: true }, {}, domain)).status).toBe(400);
    }
  });

  it('takes the admin key and nothing less', async () => {
    const none = { headers: { 'X-Admin-Key': '' } };
    expect((await put({ enabled: true }, none)).status).toBe(401);
    expect((await call('GET', '/gallery', undefined, none)).status).toBe(401);
    expect((await galleries(`?domain=${DOMAIN}`))[0]?.settings).toEqual(OFF);
  });
});
