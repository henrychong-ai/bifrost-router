/**
 * A wildcard route deeper than a request is matched at is refused by every
 * write that would introduce one, with the reason. One stored before the rule can
 * still be read, changed, moved to a shorter path and deleted; one with capital
 * letters after `normalize-case`.
 */
import { env } from 'cloudflare:test';
import { MAX_WILDCARD_DEPTH, ROUTE_PATH_TOO_DEEP_MESSAGE } from '@bifrost/shared';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { lookupRoute } from '../../src/kv/lookup';
import { adminRoutes, NORMALIZE_CASE_TOO_DEEP } from '../../src/routes/admin';
import type { AppEnv } from '../../src/types';
import {
  clearAllRoutes,
  createAuditLogsTable,
  createSettlingExecutionContext,
  seedRoute,
} from '../helpers';

const API_KEY = 'test-api-key-12345';
const DOMAIN = 'links.example.com';
const ALLOWED = `${'/a'.repeat(MAX_WILDCARD_DEPTH)}/*`;
const DEEP = `${'/a'.repeat(MAX_WILDCARD_DEPTH + 1)}/*`;
const link = (path: string) => ({
  path,
  type: 'redirect' as const,
  target: 'https://example.com/',
});

/** The record stored at `path`, or null. */
const stored = (path: string) => env.ROUTES.get<{ enabled?: boolean }>(`${DOMAIN}:${path}`, 'json');

const app = new Hono<AppEnv>().route('/api', adminRoutes);

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await app.fetch(
    new Request(`https://example.com/api/routes${path}`, {
      method,
      headers: { 'X-Admin-Key': API_KEY, 'Content-Type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'example.com' },
    ctx,
  );
  await settled();
  return response;
}

async function expectRefused(response: Response) {
  expect(response.status).toBe(400);
  expect(JSON.stringify(await response.json())).toContain(ROUTE_PATH_TOO_DEEP_MESSAGE);
}

const at = (path: string) => `domain=${DOMAIN}&path=${encodeURIComponent(path)}`;

beforeEach(async () => {
  await clearAllRoutes();
  await createAuditLogsTable();
});

describe('a wildcard link deeper than the lookup goes', () => {
  it('create stores one at the limit, which then serves, and refuses the next', async () => {
    expect((await call('POST', `?domain=${DOMAIN}`, link(ALLOWED))).status).toBe(201);
    const below = `${'/a'.repeat(MAX_WILDCARD_DEPTH)}/x/y`;
    expect(await lookupRoute(env.ROUTES, DOMAIN, below)).toMatchObject({
      route: { path: ALLOWED },
    });

    await expectRefused(await call('POST', `?domain=${DOMAIN}`, link(DEEP)));
    expect(await stored(DEEP)).toBeNull();
  });

  it('seed refuses the batch and stores nothing of it', async () => {
    const routes = [link('/fine'), link(DEEP)];
    await expectRefused(await call('POST', `/seed?domain=${DOMAIN}`, { routes }));
    expect(await stored('/fine')).toBeNull();
  });

  it('a move to one, and a transfer of one, leave the link where it is', async () => {
    const record = { ...link('/old'), enabled: true, createdAt: 1, updatedAt: 1 };
    await seedRoute(record, DOMAIN);
    await seedRoute({ ...record, path: DEEP }, DOMAIN);
    const move = `/migrate?domain=${DOMAIN}&oldPath=/old&newPath=${encodeURIComponent(DEEP)}b/*`;
    await expectRefused(await call('POST', move));
    expect(await stored('/old')).not.toBeNull();
    expect(await stored(`${DEEP}b/*`)).toBeNull();

    const transfer = { path: DEEP, fromDomain: DOMAIN, toDomain: 'example.com' };
    await expectRefused(await call('POST', '/transfer', transfer));
    expect(await stored(DEEP)).not.toBeNull();
    expect(await env.ROUTES.get(`example.com:${DEEP}`)).toBeNull();
  });

  it('one with capital letters is normalised, named, and can then be managed', async () => {
    const capital = DEEP.replace('a', 'A');
    const record = { ...link(capital), enabled: true, createdAt: 1, updatedAt: 1 };
    const normalise = async () => {
      await seedRoute(record, DOMAIN);
      const response = await call('POST', '/normalize-case');
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: {
          migrated: 1,
          errors: [],
          warnings: [`${DOMAIN}:${DEEP}: ${NORMALIZE_CASE_TOO_DEEP}`],
        },
      });
      expect(await stored(capital)).toBeNull();
      expect(await stored(DEEP)).toMatchObject({ path: DEEP, target: record.target });
    };

    // Out of reach until then: the ordinary writes address the lowercase key
    await seedRoute(record, DOMAIN);
    expect((await call('PUT', `?${at(capital)}`, { enabled: false })).status).toBe(404);
    expect((await call('DELETE', `?${at(capital)}`)).status).toBe(409);

    await normalise();
    expect((await call('PUT', `?${at(DEEP)}`, { enabled: false })).status).toBe(200);
    expect((await stored(DEEP))?.enabled).toBe(false);
    const move = `/migrate?domain=${DOMAIN}&oldPath=${encodeURIComponent(DEEP)}&newPath=/a/*`;
    expect((await call('POST', move)).status).toBe(200);
    expect(await stored(DEEP)).toBeNull();
    expect(await stored('/a/*')).not.toBeNull();

    await normalise();
    expect((await call('DELETE', `?${at(DEEP)}`)).status).toBe(200);
    expect(await stored(DEEP)).toBeNull();
  });

  it('normalize-case says nothing of one at the limit', async () => {
    const age = { enabled: true, createdAt: 1, updatedAt: 1 };
    await seedRoute({ ...link(ALLOWED.replace('a', 'A')), ...age }, DOMAIN);
    const response = await call('POST', '/normalize-case');
    expect(await response.json()).toMatchObject({
      data: { migrated: 1, errors: [], warnings: [] },
    });
    expect(await stored(ALLOWED)).not.toBeNull();
  });

  it('one stored before the rule can be read, switched off, moved up and deleted', async () => {
    const record = { ...link(DEEP), enabled: true, createdAt: 1, updatedAt: 1 };
    await seedRoute(record, DOMAIN);
    expect((await call('GET', `?${at(DEEP)}`)).status).toBe(200);
    expect((await call('PUT', `?${at(DEEP)}`, { enabled: false })).status).toBe(200);
    expect((await stored(DEEP))?.enabled).toBe(false);

    const move = `/migrate?domain=${DOMAIN}&oldPath=${encodeURIComponent(DEEP)}&newPath=/a/*`;
    expect((await call('POST', move)).status).toBe(200);
    expect(await stored(DEEP)).toBeNull();
    expect(await stored('/a/*')).not.toBeNull();

    await seedRoute(record, DOMAIN);
    expect((await call('DELETE', `?${at(DEEP)}`)).status).toBe(200);
    expect(await stored(DEEP)).toBeNull();
  });
});
