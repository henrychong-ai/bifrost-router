/**
 * The picture of a QR code holds an address that opens its link, for every path that the API
 * takes: a browser reads that address first, then the Worker.
 */
import { env, SELF } from 'cloudflare:test';
import { linkAddress, NewRoutePathSchema, QRDesignSchema, renderQrSvg } from '@bifrost/shared';
import { Hono } from 'hono';
import { getPath } from 'hono/utils/url';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { normalizePath } from '../../src/kv/lookup';
import { adminRoutes } from '../../src/routes/admin';
import type { AppEnv } from '../../src/types';
import { isWorkerAnsweredPath } from '../../src/utils/og-own-host';
import { clearAllRoutes, createAuditLogsTable, createSettlingExecutionContext } from '../helpers';

const DOMAIN = 'links.example.com';
const app = new Hono<AppEnv>().route('/api', adminRoutes);

async function call(method: string, path: string, body?: object): Promise<Response> {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await app.fetch(
    new Request(`https://bifrost.example.com/api${path}`, {
      method,
      headers: { 'X-Admin-Key': 'test-api-key-12345', 'Content-Type': 'application/json' }, // gitleaks:allow
      ...(body && { body: JSON.stringify(body) }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com' },
    ctx,
  );
  await settled();
  return response;
}

/** The path that the Worker looks up for an address, as the browser reads it. */
const servedPath = (address: string): string =>
  normalizePath((getPath as (request: { url: string }) => string)({ url: new URL(address).href }));

/** The path as the API takes it, and its address. */
const UNUSUAL: [string, string][] = [
  ['/sale\\new', '/sale%5Cnew'],
  ['/\\sale', '/%5Csale'],
  ['/sale\\', '/sale%5C'],
  ['/sale ', '/sale%20'],
  ['/a  ', '/a %20'],
  ['/ ', '/%20'],
  ['/a/../b', '/a%2F../b'],
  ['/a/.', '/a%2F.'],
  ['/..', '/%2F..'],
  ['/./../b', '/%2F.%2F../b'],
  ['/%2E%2E/b', '/%2F../b'],
];
/** These stand in a printed code as they are. */
const ORDINARY = [
  '/',
  '/promo',
  '/a-b._~/2026',
  '/docs/*',
  '/summer sale/now',
  '/.well-known/other',
  '/a../.b/...',
  '/café/報告',
  '/❤️',
  '/a"<b>|{c}^`d`',
  "/a;b,c@d:e&f=g+h$i!j'(k)[l]",
];

beforeAll(createAuditLogsTable);
beforeEach(clearAllRoutes);

describe('the address of a link', () => {
  it.each([...UNUSUAL, ...ORDINARY.map(path => [path, path] as const)])(
    'both pictures of %j open the link',
    async (path, spelled) => {
      const target = 'https://example.net/opened';
      const link = await call('POST', `/routes?domain=${DOMAIN}`, {
        path,
        type: 'redirect',
        target,
      });
      expect(link.status).toBe(201);
      const id = 'address-test';
      await call('DELETE', `/qr/${id}?domain=${DOMAIN}`);
      const code = await call('POST', `/qr?domain=${DOMAIN}`, {
        id,
        type: 'url',
        payload: { url: 'https://example.net/fallback' },
        linkedRoute: { domain: DOMAIN, path },
      });
      expect(code.status).toBe(201);

      const address = `https://${DOMAIN}${spelled}`;
      const picture = renderQrSvg(address, QRDesignSchema.parse({}));
      const query = new URLSearchParams({ domain: DOMAIN, path }).toString();
      const drawn: string[] = [];
      for (const from of [`/qr/${id}/image?domain=${DOMAIN}`, `/qr/from-route?${query}`]) {
        drawn.push(await (await call('GET', from)).text());
      }
      expect(drawn).toEqual([picture, picture]);
      const opened = await SELF.fetch(address, { redirect: 'manual' });
      await opened.body?.cancel();
      expect([opened.status, opened.headers.get('location')]).toEqual([302, target]);
    },
  );

  it.each(['/p?x', '/p#x', '/100%', '/p%3fx', '/a?b/../c\\ '])(
    'opens %j, stored before the path rule of today',
    async path => {
      const target = 'https://example.net/opened';
      const record = { path, type: 'redirect', target };
      await env.ROUTES.put(`${DOMAIN}:${path}`, JSON.stringify(record));
      const opened = await SELF.fetch(linkAddress(DOMAIN, path), { redirect: 'manual' });
      await opened.body?.cancel();
      expect([opened.status, opened.headers.get('location')]).toEqual([302, target]);
    },
  );

  it('leads to the stored path, for every way to put such parts together', () => {
    const parts = ['/', '\\', ' ', '.', '..', 'a', 'É', '%2F', '%5C', '%2e', '%20', '\u00A0', '*'];
    let taken = 0;
    const wrong: object[] = [];
    const extend = (path: string, more: number) => {
      if (NewRoutePathSchema.safeParse(path).success) {
        taken += 1;
        const stored = normalizePath(path);
        const address = linkAddress(DOMAIN, stored);
        if (servedPath(address) !== stored) wrong.push({ path, address });
      }
      if (more > 0) for (const part of parts) extend(path + part, more - 1);
    };
    extend('/', 4);
    expect(wrong).toEqual([]);
    expect(taken).toBeGreaterThan(20_000);
  });

  it('is not of use where the Worker answers itself: no spelling is made up for that', () => {
    for (const path of ['/health', '/api/x', '/package.json']) {
      expect(isWorkerAnsweredPath(path, '', DOMAIN, env)).toBe(true);
      expect(linkAddress(DOMAIN, path)).toBe(`https://${DOMAIN}${path}`);
    }
  });
});
