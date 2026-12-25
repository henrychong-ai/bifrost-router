/**
 * Which stored routes a write of the admin API can change: those whose path the path rule
 * takes and the Worker's own path function gives back as it is. A path that differs in
 * capital letters alone is one of them after normalize-case, no other is. The words
 * `capitals` and `repair` of `scripts/check-routes-before-upgrade.mjs` rest on this.
 */
import { env } from 'cloudflare:test';
import { ExistingRoutePathSchema, normalizeRoutePath } from '@bifrost/shared';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminRoutes } from '../../src/routes/admin';
import type { AppEnv } from '../../src/types';
import { clearAllRoutes, createAuditLogsTable, createSettlingExecutionContext } from '../helpers';

const DOMAIN = 'links.example.com';
const app = new Hono<AppEnv>().route('/api', adminRoutes);

async function call(method: string, path: string, body?: unknown): Promise<number> {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await app.fetch(
    new Request(`https://example.com/api/routes${path}`, {
      method,
      headers: { 'X-Admin-Key': 'test-api-key-12345', 'Content-Type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'example.com' },
    ctx,
  );
  await response.text();
  await settled();
  return response.status;
}

/** Whether an edit that names `path` changes the route stored at exactly that key. */
async function isChangedByAnEdit(path: string): Promise<boolean> {
  const query = new URLSearchParams({ domain: DOMAIN, path }).toString();
  await call('PUT', `?${query}`, { cacheControl: 'edited' });
  return (await env.ROUTES.get(`${DOMAIN}:${path}`))?.includes('edited') ?? false;
}

/** The rule: a write that names `path` acts on the route stored there. */
const actsOnItself = (path: string) =>
  ExistingRoutePathSchema.safeParse(path).success && normalizeRoutePath(path) === path;

beforeEach(createAuditLogsTable);

const SEGMENTS = ['promo', 'café', 'a b', 'Promo', 'É', 'İ', '%61', '%2f', '%', '?x', '#x', '\t'];
/** Each segment alone, after an ordinary one, after two slashes, and with each ending. */
const PATHS = SEGMENTS.flatMap(segment =>
  ['/', '/docs/', '/docs//'].flatMap(start =>
    ['', '/', '/*', '/x'].map(end => `${start}${segment}${end}`),
  ),
);

describe('an edit that names a stored path', () => {
  it(`changes the route stored there, or not, by one rule: ${PATHS.length} paths`, async () => {
    const seen = { itself: 0, afterNormalising: 0, never: 0 };
    for (const path of PATHS) {
      await clearAllRoutes();
      const record = { path, type: 'redirect', target: 'https://example.com/' };
      await env.ROUTES.put(`${DOMAIN}:${path}`, JSON.stringify(record));
      const changed = await isChangedByAnEdit(path);
      expect({ path, changed }).toEqual({ path, changed: actsOnItself(path) });
      if (changed) {
        seen.itself++;
        continue;
      }
      expect(await call('POST', '/normalize-case')).toBe(200);
      const lower = path.toLowerCase();
      const isRepaired = await isChangedByAnEdit(lower);
      expect({ path, isRepaired }).toEqual({ path, isRepaired: actsOnItself(lower) });
      seen[isRepaired ? 'afterNormalising' : 'never']++;
    }
    expect(Object.values(seen).every(count => count > 5)).toBe(true);
  });

  // The reason for `repair` and `capitals`. Once such a write is refused (TODO.md), change it here
  it('acts on another route where the path function gives another path', async () => {
    for (const [path, other] of [
      ['/shop/', '/shop'],
      ['/a//b', '/a/b'],
      ['/p%61', '/pa'],
      ['/Promo', '/promo'],
    ] as const) {
      await clearAllRoutes();
      for (const at of [path, other]) {
        const record = { path: at, type: 'redirect', target: 'https://example.com/' };
        await env.ROUTES.put(`${DOMAIN}:${at}`, JSON.stringify(record));
      }
      expect(await isChangedByAnEdit(path)).toBe(false);
      expect(await env.ROUTES.get(`${DOMAIN}:${other}`)).toContain('edited');
    }
  });
});
