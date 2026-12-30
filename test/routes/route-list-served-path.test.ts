/**
 * v1.48.0: the route lists (`GET /api/routes`, per domain and across all
 * domains) name each route by the domain and path of its KV key, where it is
 * served, never by the record's own `path` field, which a record written
 * outside the API could hold differently. `findRoutesByR2Target` (Storage's
 * associated routes, the preview-image refusal) names routes the same way, and
 * so does every answer that gives a link back (v1.63.1).
 */
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { createRoute } from '../../src/kv/routes';
import { adminRoutes } from '../../src/routes/admin';
import type { AppEnv } from '../../src/types';
import {
  clearAllRoutes,
  createAuditLogsTable,
  createSettlingExecutionContext,
  newRoute,
} from '../helpers';

const API_KEY = 'test-api-key-12345'; // gitleaks:allow

interface ListedRoute {
  domain: string;
  path: string;
  target: string;
}

async function call<T>(method: string, path: string, body?: object): Promise<T> {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await new Hono<AppEnv>().route('/api', adminRoutes).fetch(
    new Request(`http://bifrost.example.com/api/routes${path}`, {
      method,
      headers: {
        'X-Admin-Key': API_KEY,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com' },
    ctx,
  );
  await settled();
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: T }).data;
}

const listRoutes = async (query: string): Promise<ListedRoute[]> =>
  (await call<{ routes: ListedRoute[] }>('GET', query)).routes;

describe('route lists name a route where it is served (v1.48.0)', () => {
  beforeEach(async () => {
    await clearAllRoutes();
    await createRoute(
      env.ROUTES,
      'links.example.com',
      newRoute({
        path: '/served-here',
        type: 'redirect',
        target: 'https://example.com/a',
      }),
    );
    // The record's `path` field now disagrees with its key
    const stored = JSON.parse((await env.ROUTES.get('links.example.com:/served-here')) ?? '{}');
    await env.ROUTES.put(
      'links.example.com:/served-here',
      JSON.stringify({ ...stored, path: '/record-says' }),
    );
    // A record that agrees with its key, as the API writes them
    await createRoute(
      env.ROUTES,
      'secondary.example.net',
      newRoute({
        path: '/plain',
        type: 'redirect',
        target: 'https://example.com/b',
      }),
    );
  });

  it('per domain: the path of the KV key', async () => {
    const routes = await listRoutes('?domain=links.example.com');
    expect(routes).toEqual([
      expect.objectContaining({
        domain: 'links.example.com',
        path: '/served-here',
        target: 'https://example.com/a',
      }),
    ]);
  });

  it('across all domains: the domain and path of each KV key', async () => {
    const routes = await listRoutes('');
    expect(routes.map(({ domain, path }) => `${domain}${path}`).toSorted()).toEqual([
      'links.example.com/served-here',
      'secondary.example.net/plain',
    ]);
  });

  it('a search matches the served path, not the record field', async () => {
    expect((await listRoutes('?search=served-here')).map(route => route.path)).toEqual([
      '/served-here',
    ]);
    expect(await listRoutes('?search=record-says')).toEqual([]);
    expect(
      (await listRoutes('?domain=links.example.com&search=served-here')).map(route => route.path),
    ).toEqual(['/served-here']);
  });
});

/** The names in what the store has at a key. */
const storedNames = async (domain: string, path: string) => {
  const { path: named, ...rest } = JSON.parse(
    (await env.ROUTES.get(`${domain}:${path}`)) ?? '{}',
  ) as Record<string, unknown>;
  return [named, 'domain' in rest];
};
/** How the answer to a request names its link. */
const names = async (method: string, path: string, body?: object) => {
  const link = await call<Record<string, unknown>>(method, path, body);
  return [link['path'], link['domain'] ?? 'that of the request'];
};
const own = (path: string) => [path, 'that of the request'];

describe('a record that names another domain, or none that is a text (v1.63.1)', () => {
  const DOMAIN = 'links.example.com';
  const OTHER = 'secondary.example.net';
  const TARGET = 'https://example.com/a';
  const put = (domain: unknown, path = '/odd') =>
    env.ROUTES.put(
      `${DOMAIN}:${path}`,
      JSON.stringify({ path: '/record-says', domain, type: 'redirect', target: TARGET }),
    );

  beforeEach(async () => {
    await createAuditLogsTable();
    await clearAllRoutes();
  });

  it.each([[5], [{ a: 1 }], [['x']], [true], ['record.example.org']])(
    'a search and both lists go by the key, with %j in the record',
    async domain => {
      await put(domain);
      for (const query of [
        `?domain=${DOMAIN}`,
        '',
        `?domain=${DOMAIN}&search=odd`,
        '?search=odd',
      ]) {
        expect([query, await listRoutes(query)]).toEqual([
          query,
          [{ domain: DOMAIN, path: '/odd', type: 'redirect', target: TARGET }],
        ]);
      }
      // Every link of a one-domain list is on it, so a search there never matches the domain
      expect(await listRoutes(`?domain=${DOMAIN}&search=example.org`)).toEqual([]);
      expect(await listRoutes(`?domain=${DOMAIN}&search=links.example`)).toEqual([]);
      expect(await listRoutes('?search=links.example')).toHaveLength(1);
    },
  );

  it.each([[5], ['record.example.org']])(
    'each answer that gives the link back names it by its key, with %j in the record',
    async domain => {
      const at = `?domain=${DOMAIN}&path=/odd`;
      await put(domain);
      expect(await names('GET', at)).toEqual(own('/odd'));
      expect(await names('PUT', at, { enabled: false })).toEqual(own('/odd'));
      // What was written is named by its key too
      expect(await storedNames(DOMAIN, '/odd')).toEqual(['/odd', false]);
      await put(domain);
      expect(await names('PUT', at, { target: 'https://example.com/b' })).toEqual(own('/odd'));
      await put(domain);
      expect(await names('POST', `/migrate?domain=${DOMAIN}&oldPath=/odd&newPath=/moved`)).toEqual(
        own('/moved'),
      );
      expect(await storedNames(DOMAIN, '/moved')).toEqual(['/moved', false]);
      await put(domain, '/sent');
      const transfer = { path: '/sent', fromDomain: DOMAIN, toDomain: OTHER };
      expect(await names('POST', '/transfer', transfer)).toEqual(own('/sent'));
      expect(await storedNames(OTHER, '/sent')).toEqual(['/sent', false]);
    },
  );
});
