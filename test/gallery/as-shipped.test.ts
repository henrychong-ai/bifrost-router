/** The gallery API before migration 0014, and as shipped: with no gallery domain. */
import { env } from 'cloudflare:test';
import { GALLERY_SITES, GALLERY_UNREADY_NOTE, type GallerySite } from '@bifrost/shared';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllRoutes } from '../helpers';
import { call, create, DOMAIN, freshGalleryTables, link, update } from './helpers';

const DEVELOPMENT = { env: { ENVIRONMENT: 'development' as const } };

beforeEach(async () => {
  await clearAllRoutes();
  await env.DB.prepare('DROP TABLE IF EXISTS gallery_links').run();
  await env.DB.prepare('DROP TABLE IF EXISTS gallery_settings').run();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(freshGalleryTables);

describe('without the tables', () => {
  it('and without a gallery domain, the list is empty', async () => {
    const sites = GALLERY_SITES as Record<string, GallerySite>;
    const named = { ...sites };
    for (const domain of Object.keys(sites)) Reflect.deleteProperty(sites, domain);
    try {
      const answer = await call('GET', '/gallery', undefined, DEVELOPMENT);
      expect(answer).toMatchObject({ status: 200, body: { data: { galleries: [] } } });
    } finally {
      Object.assign(sites, named);
    }
  });

  it.each([
    ['the list', 'GET', '/gallery', undefined],
    ['the preview', 'GET', `/gallery/preview?domain=${DOMAIN}`, undefined],
    ['a switch', 'PUT', `/gallery/settings?domain=${DOMAIN}`, { enabled: true }],
  ])('%s says which migration is missing, and quotes no statement', async (...request) => {
    const [, method, path, body] = request;
    const answer = await call(method, path, body, DEVELOPMENT);
    expect(answer.status).toBe(503);
    expect(answer.body.error).toContain('0014_link_galleries.sql');
    expect(JSON.stringify(answer.body)).not.toMatch(/select|insert|params|no such table/i);
  });

  it('a mark is saved, and the answer says that no page shows it', async () => {
    const made = await create(link());
    expect(made).toMatchObject({ status: 201, body: { data: { showInGallery: true } } });
    expect(made.body.data?.['galleryNote']).toBe(GALLERY_UNREADY_NOTE);
    const plain = await create(link({ path: '/plain', showInGallery: undefined }));
    expect(plain.body.data).not.toHaveProperty('galleryNote');
    const off = await update('/onboarding', { showInGallery: false });
    expect(off.body.data).not.toHaveProperty('galleryNote');
  });
});

it('no other answer quotes a statement either, in development', async () => {
  await env.DB.prepare('DROP TABLE IF EXISTS audit_logs').run();
  const answer = await call('GET', '/analytics/audit', undefined, DEVELOPMENT);
  expect(answer.status).toBe(500);
  expect(JSON.stringify(answer.body)).not.toMatch(/select|params/i);
});
