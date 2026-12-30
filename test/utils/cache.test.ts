import { env } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOUDFLARE_ZONE_IDS, R2_BUCKET_CUSTOM_DOMAINS } from '../../src/types';
import { purgeR2CacheForObject, purgeRouteUrl } from '../../src/utils/cache';
import { clearAllRoutes, requestBodyText, seedRoute } from '../helpers';

/**
 * This template ships `CLOUDFLARE_ZONE_IDS` and `R2_BUCKET_CUSTOM_DOMAINS`
 * EMPTY — a self-hoster fills them in with their own zone IDs and R2 custom
 * domains. With both empty every purge correctly degrades to `purged: 0`, so a
 * suite that did not populate them would assert nothing but the degrade path.
 * These hooks install a representative configuration and remove it again, so
 * the tests exercise the real purge arithmetic without changing the shipped
 * defaults.
 */
const TEST_ZONE_ID = 'test-zone-id';

// Snapshot and restore rather than delete: a bare `delete` would silently
// destroy a real entry if the shipped defaults ever stop being empty, and the
// loss would only show up as an unrelated suite failing later.
let zonesSnapshot: Record<string, string>;
let customDomainsSnapshot: Record<string, string[]>;

beforeAll(() => {
  zonesSnapshot = { ...CLOUDFLARE_ZONE_IDS };
  customDomainsSnapshot = { ...R2_BUCKET_CUSTOM_DOMAINS };
  CLOUDFLARE_ZONE_IDS['example.com'] = TEST_ZONE_ID;
  R2_BUCKET_CUSTOM_DOMAINS['files'] = ['files.example.com'];
});

afterAll(() => {
  for (const key of Object.keys(CLOUDFLARE_ZONE_IDS)) delete CLOUDFLARE_ZONE_IDS[key];
  Object.assign(CLOUDFLARE_ZONE_IDS, zonesSnapshot);
  for (const key of Object.keys(R2_BUCKET_CUSTOM_DOMAINS)) delete R2_BUCKET_CUSTOM_DOMAINS[key];
  Object.assign(R2_BUCKET_CUSTOM_DOMAINS, customDomainsSnapshot);
});

/** Bodies posted to the Cloudflare zone purge API during a test. */
let purgeBodies: { files: string[] }[] = [];

/** Stub `fetch` so the CF purge API is observed rather than called. */
function stubPurgeApi(body: unknown = { success: true }): void {
  purgeBodies = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('/purge_cache')) {
        purgeBodies.push(JSON.parse(requestBodyText(init)) as { files: string[] });
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

/**
 * `purgeRouteUrl` is the route-side complement of `purgeR2CacheForObject`: the
 * OBJECT is untouched but the route→object mapping changed, so the route's own
 * URL is what holds a stale body at the edge.
 */
describe('purgeRouteUrl', () => {
  beforeEach(() => {
    stubPurgeApi();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('zone-purges the route URL built from domain + path', async () => {
    const result = await purgeRouteUrl('links.example.com', '/report', 'test-token');

    expect(result.urls).toEqual(['https://links.example.com/report']);
    expect(result.purged).toBe(1);
    expect(result.failed).toBe(0);
    expect(purgeBodies).toEqual([{ files: ['https://links.example.com/report'] }]);
  });

  it('resolves a subdomain to its parent zone', async () => {
    const result = await purgeRouteUrl('deep.nested.example.com', '/deck', 'test-token');

    expect(result.purged).toBe(1);
    // The example.com zone, reached by walking up from the subdomain.
    const [call] = (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls;
    expect(call[0]).toContain(TEST_ZONE_ID);
  });

  it('percent-encodes path segments so the purge matches the cached URL', async () => {
    // `normalizePath()` DECODES the stored path, but the cache entry lives under
    // the request URL, which is encoded. Purging the decoded form would miss it,
    // and Cloudflare rejects a batch containing a URL with raw spaces.
    const result = await purgeRouteUrl('links.example.com', '/my report (2026)', 'test-token');

    expect(result.urls).toEqual(['https://links.example.com/my%20report%20(2026)']);
    expect(purgeBodies).toEqual([{ files: ['https://links.example.com/my%20report%20(2026)'] }]);
    expect(result.purged).toBe(1);
  });

  it('preserves slashes as separators while encoding each segment', async () => {
    const result = await purgeRouteUrl('links.example.com', '/docs/q1 report', 'test-token');

    expect(result.urls).toEqual(['https://links.example.com/docs/q1%20report']);
  });

  it('leaves an already-safe path byte-identical', async () => {
    const result = await purgeRouteUrl('links.example.com', '/docs/report-2026', 'test-token');

    expect(result.urls).toEqual(['https://links.example.com/docs/report-2026']);
  });

  it.each([
    '/',
    '/report',
    '/docs/q1 report (final)/v1.2_a-b~c',
    '/café/報告/❤️',
    "/it's!*",
    '/a"<b>`{c}',
    '/sale\\new',
    '/sale ',
    '/p?x#y%3fz',
  ])('sends for %j what it sent before v1.63.1', async path => {
    const before = path.split('/').map(encodeURIComponent).join('/');
    const { urls } = await purgeRouteUrl('links.example.com', path, 'test-token');
    expect(urls).toEqual([`https://links.example.com${before}`]);
  });

  it('names the address that a browser asks for, never that of another link (v1.63.1)', async () => {
    for (const [path = '', ...asked] of [
      ['/a/../b', '/a%2F../b'],
      ['/..', '/%2F..'],
      // Dropped by the URL parser, which would leave the address of `/promo`
      ['/pro\tmo', '/pro%09mo'],
      // A browser leaves these as they are, and so does the cache. Gallery pages wrote them encoded
      ['/r&d/a+b,c;d=e:f@g$h', '/r&d/a+b,c;d=e:f@g$h', '/r%26d/a%2Bb%2Cc%3Bd%3De%3Af%40g%24h'],
    ]) {
      const { urls } = await purgeRouteUrl('links.example.com', path, 'test-token');
      expect(urls).toEqual(asked.map(one => `https://links.example.com${one}`));
    }
  });

  it('degrades to purged=0 without an API token instead of throwing', async () => {
    const result = await purgeRouteUrl('links.example.com', '/report');

    expect(result).toEqual({
      purged: 0,
      failed: 0,
      urls: ['https://links.example.com/report'],
    });
    // The CF API is never reached when the token is absent.
    expect(purgeBodies).toHaveLength(0);
  });

  it('degrades to purged=0 for a domain with no zone mapping', async () => {
    const result = await purgeRouteUrl('not-a-configured-zone.test', '/report', 'test-token');

    expect(result).toEqual({
      purged: 0,
      failed: 0,
      urls: ['https://not-a-configured-zone.test/report'],
    });
    expect(purgeBodies).toHaveLength(0);
  });

  // v1.38.0: the API body is read as unknown and validated
  it.each([
    ['null', 'null'],
    ['not JSON', '<html>busy</html>'],
    ['an array', '[true]'],
  ])('reports a failure, as unparseable, when the CF API body is %s', async (_label, body) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status: 200 })),
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await purgeRouteUrl('links.example.com', '/report', 'test-token');
    expect(result.purged).toBe(0);
    expect(result.failed).toBe(1);
    expect(JSON.stringify(error.mock.calls)).toContain('unparseable response');
    expect(JSON.stringify(error.mock.calls)).not.toContain('busy');
  });

  it('reports a failure when the CF API returns success:false', async () => {
    stubPurgeApi({ success: false });

    const result = await purgeRouteUrl('links.example.com', '/report', 'test-token');

    expect(result.purged).toBe(0);
    expect(result.failed).toBe(1);
  });
});

describe('purgeR2CacheForObject', () => {
  beforeEach(async () => {
    await clearAllRoutes();
    stubPurgeApi();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('purges the R2 custom-domain URL and every route pointing at the key', async () => {
    await seedRoute(
      {
        path: '/report',
        type: 'r2',
        target: 'docs/report.pdf',
        bucket: 'files',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      'links.example.com',
    );

    const result = await purgeR2CacheForObject(
      env.ROUTES,
      'files',
      'docs/report.pdf',
      'test-token',
    );

    expect(result.urls).toContain('https://links.example.com/report');
    expect(result.urls).toContain('https://files.example.com/docs/report.pdf');
    expect(result.failed).toBe(0);
  });

  it('percent-encodes route paths so one bad URL cannot fail the whole batch', async () => {
    // Cloudflare rejects a purge list containing a raw space, and the rejection
    // fails the ENTIRE batch — which would take the correctly-encoded
    // custom-domain URL down with it.
    await seedRoute(
      {
        path: '/q1 report',
        type: 'r2',
        target: 'docs/report.pdf',
        bucket: 'files',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      'example.com',
    );

    const result = await purgeR2CacheForObject(
      env.ROUTES,
      'files',
      'docs/report.pdf',
      'test-token',
    );

    expect(result.urls).toContain('https://example.com/q1%20report');
    expect(result.urls).not.toContain('https://example.com/q1 report');
    for (const body of purgeBodies) {
      for (const url of body.files) expect(url).not.toMatch(/ /);
    }
  });

  it('SKIPS a wildcard route URL but still purges the custom-domain URL', async () => {
    // Purge-by-URL does not expand `*`, so the wildcard entry would purge
    // nothing while occupying a slot in the batch. Dropping it must not cost
    // the object its real custom-domain purge.
    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      warnings.push(String(line));
    });
    await seedRoute(
      {
        path: '/assets/*',
        type: 'r2',
        target: 'docs/report.pdf',
        bucket: 'files',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      'example.com',
    );

    const result = await purgeR2CacheForObject(
      env.ROUTES,
      'files',
      'docs/report.pdf',
      'test-token',
    );

    expect(result.urls).not.toContain('https://example.com/assets/*');
    expect(result.urls).toContain('https://files.example.com/docs/report.pdf');
    expect(result.purged).toBeGreaterThan(0);
    expect(warnings.some(w => w.includes('purge not possible for wildcard route'))).toBe(true);
  });

  it('degrades to purged=0 without an API token', async () => {
    const result = await purgeR2CacheForObject(env.ROUTES, 'files', 'docs/report.pdf');

    expect(result.purged).toBe(0);
    expect(purgeBodies).toHaveLength(0);
  });

  it('a failed route discovery still purges the custom-domain URLs, and says so', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      errors.push(String(line));
    });
    const failing = {
      list: async () => {
        throw new Error('KV list unavailable token=abc123');
      },
      get: async () => null,
    } as unknown as KVNamespace;

    const result = await purgeR2CacheForObject(failing, 'files', 'docs/report.pdf', 'test-token');

    expect(result.routeDiscoveryComplete).toBe(false);
    expect(result.urls).toEqual(['https://files.example.com/docs/report.pdf']);
    expect(result.purged).toBe(1);
    expect(purgeBodies).toEqual([{ files: ['https://files.example.com/docs/report.pdf'] }]);
    expect(errors.some(line => line.includes('route discovery incomplete'))).toBe(true);
    // The KV error is logged redacted, and the line names the bucket, never
    // the object key (v1.47.0)
    expect(errors.join('\n')).not.toContain('abc123');
    expect(errors.join('\n')).not.toContain('docs/report.pdf');
  });

  it('reports a complete route discovery when the listing succeeds', async () => {
    const result = await purgeR2CacheForObject(env.ROUTES, 'files', 'docs/none.pdf', 'test-token');
    expect(result.routeDiscoveryComplete).toBe(true);
  });

  it('a route that shows the object as its link-preview image is not purged (v1.48.0)', async () => {
    // It serves another file at its URL: purging it would not refresh the image
    await seedRoute(
      {
        path: '/card-user',
        type: 'r2',
        target: 'docs/other.pdf',
        bucket: 'files',
        previewTitle: 'Card',
        previewImageBucket: 'files',
        previewImageKey: 'docs/report.pdf',
        previewImageWidth: 1200,
        previewImageHeight: 630,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      'links.example.com',
    );
    const result = await purgeR2CacheForObject(
      env.ROUTES,
      'files',
      'docs/report.pdf',
      'test-token',
    );
    expect(result.urls).not.toContain('https://links.example.com/card-user');
    expect(result.urls).toContain('https://files.example.com/docs/report.pdf');
  });

  it('routes the caller already listed are purged without a second scan (v1.48.0)', async () => {
    const list = vi.spyOn(env.ROUTES, 'list');
    const result = await purgeR2CacheForObject(
      env.ROUTES,
      'files',
      'docs/report.pdf',
      'test-token',
      [{ domain: 'links.example.com', path: '/listed' }],
    );
    expect(list).not.toHaveBeenCalled();
    expect(result.urls).toEqual([
      'https://links.example.com/listed',
      'https://files.example.com/docs/report.pdf',
    ]);
    expect(result.routeDiscoveryComplete).toBe(true);
  });
});

/**
 * The purge lines name a zone, a domain, an HTTP status and a URL count, never
 * a URL (v1.47.0): a route URL is its path, and a custom-domain URL repeats the
 * object key.
 */
describe('purge log lines', () => {
  const MARKER = 'purge-marker-4Qz';
  let lines: string[] = [];
  beforeEach(() => {
    lines = [];
    for (const channel of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, channel).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      });
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const parsed = () => lines.map(line => JSON.parse(line) as Record<string, unknown>);

  it.each([
    [
      'success: false',
      () => stubPurgeApi({ success: false }),
      'Zone cache purge returned success: false',
    ],
    [
      'an unparseable body',
      () =>
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => new Response('<html>', { status: 200 })),
        ),
      'Zone cache purge returned unparseable response',
    ],
    [
      'an HTTP failure',
      () =>
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => new Response('down', { status: 503 })),
        ),
      'Zone cache purge failed',
    ],
  ])('a zone purge with %s logs a URL count, never the URL', async (_label, stub, message) => {
    stub();
    const result = await purgeRouteUrl('links.example.com', `/${MARKER}`, 'test-token');
    expect(result.failed).toBe(1);
    expect(parsed()).toEqual([
      expect.objectContaining({ message, zoneId: TEST_ZONE_ID, urlCount: 1 }),
    ]);
    expect(lines.join('\n')).not.toContain(MARKER);
  });

  it('a route URL on a domain with no zone logs the domain, never the URL', async () => {
    stubPurgeApi();
    await purgeRouteUrl('not-a-configured-zone.test', `/${MARKER}`, 'test-token');
    expect(parsed()).toEqual([
      {
        level: 'warn',
        message: 'Skipped route cache purge for domain without zone ID',
        domain: 'not-a-configured-zone.test',
      },
    ]);
    expect(lines.join('\n')).not.toContain(MARKER);
  });

  it('object routes on domains with no zone log a URL count, never the URLs', async () => {
    stubPurgeApi();
    await clearAllRoutes();
    await seedRoute(
      {
        path: `/${MARKER}`,
        type: 'r2',
        target: `docs/${MARKER}.pdf`,
        bucket: 'files',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      'secondary.example.net',
    );
    await purgeR2CacheForObject(env.ROUTES, 'files', `docs/${MARKER}.pdf`, 'test-token');
    expect(parsed()).toContainEqual({
      level: 'warn',
      message: 'Skipped cache purge for domains without zone ID',
      urlCount: 1,
    });
    expect(lines.join('\n')).not.toContain(MARKER);
  });
});
