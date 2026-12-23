/**
 * No cache may keep an Admin API answer. The test walks the router's own
 * table, so a new route is covered as soon as it is mounted.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import { adminRoutes } from '../../src/routes/admin';
import type { Bindings } from '../../src/types';
import { createSettlingExecutionContext } from '../helpers';

const HOST = 'bifrost.example.com';

async function cacheControl(method: string, path: string, key?: string, host = HOST) {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://${host}/api${path}`, {
      method,
      headers: key === undefined ? {} : { 'X-Admin-Key': key },
    }),
    { ...env, ADMIN_API_DOMAIN: HOST } as Bindings,
    ctx,
  );
  await response.body?.cancel();
  await settled();
  return { status: response.status, value: response.headers.get('Cache-Control') };
}

/** Every route once, its parameters filled in. Middleware is mounted as ALL. */
const ROUTES = [
  ...new Set(
    adminRoutes.routes
      .filter(({ method }) => method !== 'ALL')
      .map(({ method, path }) => `${method} ${path.replace(/:\w+(\{[^}]*\})?\??/g, 'x')}`),
  ),
];

describe('Admin API answers say that no cache may keep them', () => {
  it('finds the routes of every group', () => {
    for (const path of ['/routes', '/storage/', '/analytics/', '/feedback', '/qr']) {
      expect(ROUTES.some(route => route.includes(` ${path}`))).toBe(true);
    }
  });

  it.each(ROUTES)('%s: refused without the key, and answered with it', async route => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const [method = '', path = ''] = route.split(' ');
    expect(await cacheControl(method, path)).toEqual({ status: 401, value: 'private, no-store' });
    const answered = await cacheControl(method, path, 'test-api-key-12345');
    expect(answered.status).not.toBe(401);
    // A handler's own value stands: the changelog is kept by one browser
    const own = path === '/changelog' ? 'private, max-age=300' : /\bno-store\b/;
    expect(answered.value).toMatch(own);
    vi.restoreAllMocks();
  });

  it('covers an unknown path and the answer on a host that serves no Admin API', async () => {
    expect(await cacheControl('GET', '/no-such-route', 'test-api-key-12345')).toMatchObject({
      value: 'private, no-store',
    });
    expect(await cacheControl('GET', '/routes', undefined, 'links.example.com')).toEqual({
      status: 404,
      value: 'private, no-store',
    });
  });
});
