import type {
  AnalyticsSummary,
  EdgeRouterClient,
  LinkClick,
  PageView,
  PaginatedResponse,
  SlugStats,
} from '@bifrost/shared';
import { EdgeRouterClient as EdgeRouterClientImpl, SUPPORTED_DOMAINS } from '@bifrost/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callTool } from '../dispatch.js';
import { isRefusal } from '../server.js';
import {
  AUDIT_FAILURE_TEXT,
  getAnalyticsSummary,
  getClicks,
  getSlugStats,
  getViews,
} from './analytics.js';

/** A fetch whose responses are stand-ins carrying only the fields the client reads. */
type StubFetch = (...args: Parameters<typeof fetch>) => Promise<unknown>;

describe('Analytics tool handlers', () => {
  let mockClient: EdgeRouterClient;

  const mockSummary: AnalyticsSummary = {
    period: '30d',
    domain: 'links.example.com',
    clicks: {
      total: 1000,
      previousTotal: 800,
      deltaPercent: 25,
      uniqueUrls: 50,
      uniqueSlugs: 50,
    },
    views: {
      total: 5000,
      previousTotal: 4500,
      deltaPercent: 11.1,
      uniqueUrls: 100,
      uniquePaths: 100,
    },
    downloads: {
      total: 0,
      previousTotal: 0,
      deltaPercent: 0,
      totalBytes: 0,
      cacheHitRate: null,
    },
    proxy: {
      total: 0,
      previousTotal: 0,
      deltaPercent: 0,
      errorCount: 0,
      errorRate: null,
    },
    overview: {
      recordedEvents: 6000,
      previousRecordedEvents: 5300,
      deltaPercent: 13.2,
      activeDomains: 1,
      uniqueUrls: 150,
    },
    filters: { days: 30, country: null, search: null, includeMonitoring: false },
    monitoring: {
      included: false,
      classifier: 'cloudflare-healthchecks',
      rows: { clicks: 0, views: 0, downloads: 0, proxy: 0, total: 0 },
    },
    coverage: {
      status: 'partial',
      cutoverAt: null,
      note: 'Legacy streams are partial.',
      unifiedTraffic: {
        mode: 'off',
        enabled: false,
        retentionDays: 30,
        recordedRequests: 0,
        reconciled: false,
        includedInHeadline: false,
      },
      streams: { clicks: 'legacy', views: 'legacy', downloads: 'legacy', proxy: 'legacy' },
    },
    topClicks: [
      {
        domain: 'links.example.com',
        path: '/linkedin',
        sourceUrl: 'https://links.example.com/linkedin',
        targetUrl: 'https://linkedin.com/in/example',
        name: '/linkedin',
        count: 200,
        previousCount: 180,
        share: 0.2,
        deltaPercent: 11.1,
        extra: 'https://linkedin.com/in/example',
      },
      {
        domain: 'links.example.com',
        path: '/github',
        sourceUrl: 'https://links.example.com/github',
        targetUrl: 'https://github.com/example-user',
        name: '/github',
        count: 150,
        previousCount: 120,
        share: 0.15,
        deltaPercent: 25,
        extra: 'https://github.com/example-user',
      },
    ],
    topProxies: [],
    topPages: [
      {
        domain: 'links.example.com',
        path: '/',
        sourceUrl: 'https://links.example.com/',
        name: '/',
        count: 2000,
        previousCount: 1800,
        share: 0.4,
        deltaPercent: 11.1,
      },
      {
        domain: 'links.example.com',
        path: '/about',
        sourceUrl: 'https://links.example.com/about',
        name: '/about',
        count: 500,
        previousCount: 450,
        share: 0.1,
        deltaPercent: 11.1,
      },
    ],
    topDomains: [{ domain: 'links.example.com', count: 6000, share: 1 }],
    topCountries: [
      { name: 'US', count: 400 },
      { name: 'SG', count: 300 },
    ],
    topReferrers: [
      { name: 'twitter.com', count: 200 },
      { name: 'linkedin.com', count: 150 },
    ],
    clicksByDay: [
      { date: '2026-01-10', count: 30 },
      { date: '2026-01-11', count: 35 },
    ],
    viewsByDay: [
      { date: '2026-01-10', count: 150 },
      { date: '2026-01-11', count: 180 },
    ],
    recentClicks: [
      {
        domain: 'links.example.com',
        slug: '/linkedin',
        path: '/linkedin',
        sourceUrl: 'https://links.example.com/linkedin',
        target: 'https://linkedin.com/in/example',
        targetUrl: 'https://linkedin.com/in/example',
        country: 'US',
        createdAt: Math.floor(Date.now() / 1000) - 300,
      },
    ],
    recentViews: [],
    activityByDay: [],
    recentActivity: [],
    insights: [],
  };

  const mockClicksResponse: PaginatedResponse<LinkClick> = {
    items: [
      {
        id: 1,
        slug: '/linkedin',
        targetUrl: 'https://linkedin.com/in/example',
        domain: 'links.example.com',
        country: 'US',
        createdAt: Math.floor(Date.now() / 1000) - 300,
      },
      {
        id: 2,
        slug: '/github',
        targetUrl: 'https://github.com/example-user',
        domain: 'links.example.com',
        country: 'SG',
        createdAt: Math.floor(Date.now() / 1000) - 600,
      },
    ],
    meta: {
      total: 100,
      limit: 50,
      offset: 0,
      hasMore: true,
    },
  };

  const mockViewsResponse: PaginatedResponse<PageView> = {
    items: [
      {
        id: 1,
        path: '/',
        domain: 'example.com',
        country: 'US',
        createdAt: Math.floor(Date.now() / 1000) - 120,
      },
      {
        id: 2,
        path: '/about',
        domain: 'example.com',
        country: 'GB',
        createdAt: Math.floor(Date.now() / 1000) - 240,
      },
    ],
    meta: {
      total: 500,
      limit: 50,
      offset: 0,
      hasMore: true,
    },
  };

  const mockSlugStats: SlugStats = {
    slug: '/linkedin',
    totalClicks: 200,
    target: 'https://linkedin.com/in/example',
    topCountries: [
      { name: 'US', count: 100 },
      { name: 'SG', count: 50 },
    ],
    topReferrers: [
      { name: 'twitter.com', count: 80 },
      { name: 'google.com', count: 40 },
    ],
    clicksByDay: [
      { date: '2026-01-10', count: 10 },
      { date: '2026-01-11', count: 12 },
    ],
  };

  beforeEach(() => {
    mockClient = {
      getAnalyticsSummary: vi.fn<EdgeRouterClient['getAnalyticsSummary']>(),
      getClicks: vi.fn<EdgeRouterClient['getClicks']>(),
      getViews: vi.fn<EdgeRouterClient['getViews']>(),
      getSlugStats: vi.fn<EdgeRouterClient['getSlugStats']>(),
    } as unknown as EdgeRouterClient;
  });

  describe('getAnalyticsSummary', () => {
    it('passes the country, search and monitoring filters to the API (v1.47.0)', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue(mockSummary);

      await getAnalyticsSummary(mockClient, {
        domain: 'links.example.com',
        days: 7,
        country: 'SG',
        search: 'promo',
        include_monitoring: true,
      });

      expect(mockClient.getAnalyticsSummary).toHaveBeenCalledWith({
        domain: 'links.example.com',
        days: 7,
        country: 'SG',
        search: 'promo',
        includeMonitoring: true,
      });
    });

    it('names the filters the summary applied, and none when none did (v1.47.0)', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue({
        ...mockSummary,
        filters: { days: 7, country: 'SG', search: 'promo', includeMonitoring: true },
      });
      const filtered = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });
      expect(filtered).toContain(
        'Filters: country SG, search "promo", monitoring traffic included',
      );

      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue(mockSummary);
      const plain = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });
      expect(plain).not.toContain('Filters:');
    });

    it('returns formatted analytics summary', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue(mockSummary);

      const result = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Analytics Summary');
      expect(result).toContain('30d');
      expect(result).toContain('Total Clicks: 1,000');
      expect(result).toContain('Unique Links: 50');
      expect(result).toContain('Total Page Views: 5,000');
    });

    it('shows top clicks', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue(mockSummary);

      const result = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Top Routes - Redirect');
      expect(result).toContain('https://links.example.com/linkedin');
      expect(result).toContain('200 redirects');
    });

    it('shows top pages', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue(mockSummary);

      const result = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Top Website Pages');
      expect(result).toContain('2,000 views');
    });

    it('shows top countries', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue(mockSummary);

      const result = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Top Countries');
      expect(result).toContain('US');
    });

    it('shows top referrers', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue(mockSummary);

      const result = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Top Referrers');
      expect(result).toContain('twitter.com');
    });

    it('shows recent clicks with relative time', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockResolvedValue(mockSummary);

      const result = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Recent Clicks');
      expect(result).toContain('/linkedin');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.getAnalyticsSummary).mockRejectedValue(new Error('Database error'));

      const result = await getAnalyticsSummary(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Error getting analytics summary');
      expect(result).toContain('Database error');
    });
  });

  describe('getClicks', () => {
    it('returns formatted click list with pagination info', async () => {
      vi.mocked(mockClient.getClicks).mockResolvedValue(mockClicksResponse);

      const result = await getClicks(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Clicks');
      expect(result).toContain('1-2 of 100');
      expect(result).toContain('/linkedin');
      expect(result).toContain('/github');
    });

    it('shows country for each click', async () => {
      vi.mocked(mockClient.getClicks).mockResolvedValue(mockClicksResponse);

      const result = await getClicks(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('(US)');
      expect(result).toContain('(SG)');
    });

    it('shows more indicator when hasMore is true', async () => {
      vi.mocked(mockClient.getClicks).mockResolvedValue(mockClicksResponse);

      const result = await getClicks(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('more clicks');
    });

    it('returns empty message when no clicks found', async () => {
      vi.mocked(mockClient.getClicks).mockResolvedValue({
        items: [],
        meta: { total: 0, limit: 50, offset: 0, hasMore: false },
      });

      const result = await getClicks(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('No clicks found');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.getClicks).mockRejectedValue(new Error('Query failed'));

      const result = await getClicks(mockClient, { domain: 'links.example.com' });

      expect(result).toContain('Error getting clicks');
      expect(result).toContain('Query failed');
    });
  });

  describe('getViews', () => {
    it('returns formatted view list with pagination info', async () => {
      vi.mocked(mockClient.getViews).mockResolvedValue(mockViewsResponse);

      const result = await getViews(mockClient, { domain: 'example.com' });

      expect(result).toContain('Page Views');
      expect(result).toContain('1-2 of 500');
      expect(result).toContain('/');
      expect(result).toContain('/about');
    });

    it('shows country for each view', async () => {
      vi.mocked(mockClient.getViews).mockResolvedValue(mockViewsResponse);

      const result = await getViews(mockClient, { domain: 'example.com' });

      expect(result).toContain('(US)');
      expect(result).toContain('(GB)');
    });

    it('returns empty message when no views found', async () => {
      vi.mocked(mockClient.getViews).mockResolvedValue({
        items: [],
        meta: { total: 0, limit: 50, offset: 0, hasMore: false },
      });

      const result = await getViews(mockClient, { domain: 'example.com' });

      expect(result).toContain('No page views found');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.getViews).mockRejectedValue(new Error('Query failed'));

      const result = await getViews(mockClient, { domain: 'example.com' });

      expect(result).toContain('Error getting page views');
      expect(result).toContain('Query failed');
    });
  });

  describe('getSlugStats', () => {
    it('returns formatted slug statistics', async () => {
      vi.mocked(mockClient.getSlugStats).mockResolvedValue(mockSlugStats);

      const result = await getSlugStats(mockClient, {
        slug: '/linkedin',
        domain: 'links.example.com',
      });

      expect(result).toContain('Statistics for /linkedin');
      expect(result).toContain('Total Clicks: 200');
      expect(result).toContain('Target URL: https://linkedin.com/in/example');
    });

    it('shows top countries for slug', async () => {
      vi.mocked(mockClient.getSlugStats).mockResolvedValue(mockSlugStats);

      const result = await getSlugStats(mockClient, {
        slug: '/linkedin',
        domain: 'links.example.com',
      });

      expect(result).toContain('Top Countries');
      expect(result).toContain('US');
      expect(result).toContain('100 clicks');
    });

    it('shows top referrers for slug', async () => {
      vi.mocked(mockClient.getSlugStats).mockResolvedValue(mockSlugStats);

      const result = await getSlugStats(mockClient, {
        slug: '/linkedin',
        domain: 'links.example.com',
      });

      expect(result).toContain('Top Referrers');
      expect(result).toContain('twitter.com');
    });

    it('shows recent activity by day', async () => {
      vi.mocked(mockClient.getSlugStats).mockResolvedValue(mockSlugStats);

      const result = await getSlugStats(mockClient, {
        slug: '/linkedin',
        domain: 'links.example.com',
      });

      expect(result).toContain('Recent Activity');
      expect(result).toContain('2026-01-10');
    });

    it('handles errors gracefully', async () => {
      vi.mocked(mockClient.getSlugStats).mockRejectedValue(new Error('Slug not found'));

      const result = await getSlugStats(mockClient, {
        slug: '/notfound',
        domain: 'links.example.com',
      });

      expect(result).toContain('Error getting slug statistics');
      expect(result).toContain('Slug not found');
    });
  });
});

function realClient(): { client: EdgeRouterClient; fetchMock: ReturnType<typeof vi.fn> } {
  // A fetch whose response is a stand-in with only the fields the client
  // reads: `ok` and the body as text (v1.38.0).
  const fetchMock = vi
    .fn<(...args: Parameters<typeof fetch>) => Promise<unknown>>()
    .mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({
          success: true,
          data: {
            totalClicks: 0,
            uniqueLinks: 0,
            totalPageViews: 0,
            uniquePages: 0,
            topClicks: [],
            topPages: [],
            topCountries: [],
            topReferrers: [],
            recentClicks: [],
            items: [],
            meta: { total: 0, count: 0, offset: 0, limit: 0, hasMore: false },
          },
        }),
    });
  const client = new EdgeRouterClientImpl({
    baseUrl: 'https://admin.example.com',
    apiKey: 'test-key',
    fetch: fetchMock as unknown as typeof globalThis.fetch,
  });
  return { client, fetchMock };
}

/** Placeholder payloads: the handler tests check only the arguments each method receives. */
type PlaceholderMethod = (...args: unknown[]) => Promise<unknown>;

function handlerMock(): EdgeRouterClient {
  return {
    getAnalyticsSummary: vi.fn<PlaceholderMethod>().mockResolvedValue({
      period: '30d',
      domain: 'all',
      totalClicks: 0,
      uniqueLinks: 0,
      totalPageViews: 0,
      uniquePages: 0,
      topClicks: [],
      topPages: [],
      topCountries: [],
      topReferrers: [],
      recentClicks: [],
    }),
    getClicks: vi
      .fn<PlaceholderMethod>()
      .mockResolvedValue({ items: [], meta: { total: 0, count: 0, offset: 0, limit: 0 } }),
    getViews: vi
      .fn<PlaceholderMethod>()
      .mockResolvedValue({ items: [], meta: { total: 0, count: 0, offset: 0, limit: 0 } }),
  } as unknown as EdgeRouterClient;
}

/**
 * v1.35.0 — the three analytics tools keep an OPTIONAL domain. Omitting it is a
 * SCOPE meaning "all domains", not a default: nothing fills one in, and the
 * client sends no `domain` query parameter at all. Proved against a real
 * EdgeRouterClient rather than a mock, because the omission has to survive the
 * request builder.
 */
describe('analytics domain is an optional scope, never a default', () => {
  const ANALYTICS_PATHS = {
    get_analytics_summary: '/api/analytics/summary',
    get_clicks: '/api/analytics/clicks',
    get_views: '/api/analytics/views',
  } as const;

  /**
   * Handler level: the three optional-domain handlers pass `args.domain`
   * through verbatim — `undefined` when omitted. Nothing fills one in.
   */
  const HANDLER_CASES = [
    ['get_analytics_summary', getAnalyticsSummary, 'getAnalyticsSummary'],
    ['get_clicks', getClicks, 'getClicks'],
    ['get_views', getViews, 'getViews'],
  ] as const;

  it.each(HANDLER_CASES)(
    '%s passes an omitted domain through as undefined',
    async (_tool, handler, method) => {
      const client = handlerMock();

      await (handler as (c: EdgeRouterClient, a: { domain?: string }) => Promise<string>)(
        client,
        {},
      );

      const call = vi.mocked(client[method] as unknown as (o: unknown) => unknown).mock.calls[0][0];
      expect((call as { domain?: string }).domain).toBeUndefined();
    },
  );

  it.each(HANDLER_CASES)(
    '%s passes an explicit domain through unchanged',
    async (_tool, handler, method) => {
      const client = handlerMock();
      const domain = SUPPORTED_DOMAINS[3];

      await (handler as (c: EdgeRouterClient, a: { domain?: string }) => Promise<string>)(client, {
        domain,
      });

      const call = vi.mocked(client[method] as unknown as (o: unknown) => unknown).mock.calls[0][0];
      expect((call as { domain?: string }).domain).toBe(domain);
    },
  );

  it.each([
    ['get_analytics_summary', getAnalyticsSummary],
    ['get_clicks', getClicks],
    ['get_views', getViews],
  ] as const)('%s with no domain sends no domain query param', async (tool, handler) => {
    const { client, fetchMock } = realClient();

    await (handler as (c: EdgeRouterClient, a: { domain?: string }) => Promise<string>)(client, {});

    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.pathname).toBe(ANALYTICS_PATHS[tool]);
    expect(url.searchParams.has('domain')).toBe(false);
  });

  it.each([
    ['get_analytics_summary', getAnalyticsSummary],
    ['get_clicks', getClicks],
    ['get_views', getViews],
  ] as const)('%s with a domain scopes the request to exactly it', async (tool, handler) => {
    const { client, fetchMock } = realClient();
    const domain = SUPPORTED_DOMAINS[1];

    await (handler as (c: EdgeRouterClient, a: { domain?: string }) => Promise<string>)(client, {
      domain,
    });

    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.pathname).toBe(ANALYTICS_PATHS[tool]);
    expect(url.searchParams.get('domain')).toBe(domain);
  });
});

/**
 * list_audit_logs (v1.50.0): who changed what, and when. Read-only,
 * attribution only, one line per entry. Driven through the dispatcher (which
 * validates the raw arguments with the shared schema) and the REAL client
 * with a stub fetch, so what is checked is what the API's answer turns into.
 */
describe('listAuditLogs', () => {
  const T0 = Date.UTC(2026, 11, 14, 9, 30, 0) / 1000;
  const IP = '203.0.113.199';
  const DETAILS = 'DETAILS-SENTINEL-9f3c';

  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 12,
    domain: 'links.example.com',
    action: 'update',
    actorLogin: 'ada@example.com',
    actorName: 'Ada Example',
    path: '/linkedin',
    details: JSON.stringify({ before: DETAILS, after: DETAILS }),
    ipAddress: IP,
    source: 'bifrost',
    createdAt: T0,
    ...overrides,
  });

  let fetchMock: ReturnType<typeof vi.fn<StubFetch>>;
  /** A successful answer; the client reads every body as text. */
  const answer = (items: unknown[], total: number, offset = 0, limit = 50) => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          success: true,
          data: items,
          meta: { total, limit, offset, hasMore: offset + items.length < total },
        }),
    });
  };
  const client = () =>
    new EdgeRouterClientImpl({
      baseUrl: 'https://admin.example.com',
      apiKey: 'test-key',
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
  const run = async (args: unknown) => callTool(client(), 'list_audit_logs', args);
  const text = async (args: unknown) => {
    const outcome = await run(args);
    expect(isRefusal(outcome)).toBe(false);
    return outcome;
  };
  const sentQuery = () =>
    Object.fromEntries(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams);

  beforeEach(() => {
    fetchMock = vi.fn<StubFetch>();
  });

  describe('what reaches the API', () => {
    it('always sends days, limit and offset, with the defaults when none are given', async () => {
      answer([], 0);
      await text({});
      expect(new URL(String(fetchMock.mock.calls[0]?.[0])).pathname).toBe('/api/analytics/audit');
      expect(sentQuery()).toEqual({ days: '30', limit: '50', offset: '0' });
    });

    it('sends every filter by name, the path trimmed and the actor as given (v1.51.0)', async () => {
      answer([], 0, 20, 10);
      await text({
        domain: 'secondary.example.net',
        action: 'delete',
        actor: '  ada@example.com ',
        path: ' /promo ',
        source: 'r2_event',
        days: 7,
        limit: 10,
        offset: 20,
      });
      expect(sentQuery()).toEqual({
        domain: 'secondary.example.net',
        action: 'delete',
        actor: '  ada@example.com ',
        path: '/promo',
        source: 'r2_event',
        days: '7',
        limit: '10',
        offset: '20',
      });
    });

    it.each([
      ['domain', { domain: 'links.example.com' }, { domain: 'links.example.com' }],
      ['action', { action: 'qr_create' }, { action: 'qr_create' }],
      ['actor', { actor: 'api-key' }, { actor: 'api-key' }],
      ['path', { path: '/x' }, { path: '/x' }],
      ['source', { source: 'cf_audit' }, { source: 'cf_audit' }],
    ])('sends the %s filter alone', async (_name, args, expected) => {
      answer([], 0);
      await text(args);
      expect(sentQuery()).toEqual({ ...expected, days: '30', limit: '50', offset: '0' });
    });

    it('reads decimal-text numbers as numbers, as every MCP numeric field does', async () => {
      answer([], 0, 20, 10);
      await text({ days: '7', limit: ' 10 ', offset: '20' });
      expect(sentQuery()).toEqual({ days: '7', limit: '10', offset: '20' });
    });

    it('sends a supplementary character (an emoji) intact in actor and path', async () => {
      answer([], 0);
      await text({ actor: '\u{1F600}@example.com', path: '/party-\u{1F389}' });
      expect(sentQuery()).toMatchObject({
        actor: '\u{1F600}@example.com',
        path: '/party-\u{1F389}',
      });
      expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('%EF%BF%BD');
    });

    it('refuses an ill-formed filter with fixed text that does not echo the value', async () => {
      expect(await run({ actor: 'SENTINEL\ud800' })).toBe(
        'Error: invalid arguments for list_audit_logs: actor: must be well-formed text (no unpaired surrogate)',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('omitting the domain is all domains: no domain parameter, never a default', async () => {
      answer([], 0);
      await text({ days: 3 });
      expect(sentQuery()).not.toHaveProperty('domain');
    });

    it.each([
      ['limit over 100', { limit: 101 }, 'limit'],
      ['limit 0', { limit: 0 }, 'limit'],
      ['offset over 10000', { offset: 10_001 }, 'offset'],
      ['a negative offset', { offset: -1 }, 'offset'],
      ['days 0', { days: 0 }, 'days'],
      ['days over 365', { days: 366 }, 'days'],
      ['an over-long actor', { actor: 'a'.repeat(321) }, 'actor'],
      ['an over-long path', { path: `/${'p'.repeat(512)}` }, 'path'],
      ['a blank actor', { actor: '   ' }, 'actor'],
      ['an unknown action', { action: 'drop' }, 'action'],
      ['an unknown source', { source: 'manual' }, 'source'],
      ['an unsupported domain', { domain: 'evil.example' }, 'domain'],
      ['a limit that is not decimal text', { limit: 'ten' }, 'limit'],
      ['a fractional limit', { limit: 2.5 }, 'limit'],
      ['a fractional limit as text', { limit: '2.5' }, 'limit'],
      ['a fractional offset', { offset: 0.5 }, 'offset'],
      ['fractional days', { days: 1.5 }, 'days'],
      ['an actor with a lone high surrogate', { actor: 'eve\ud800@example.com' }, 'actor'],
      ['an actor with a lone low surrogate', { actor: 'eve\udc00@example.com' }, 'actor'],
      ['a path with a lone high surrogate', { path: '/a\ud800' }, 'path'],
      ['a path with a lone low surrogate', { path: '/a\udc00' }, 'path'],
    ])('refuses %s before any request', async (_label, args, field) => {
      const outcome = await run(args);
      expect(isRefusal(outcome)).toBe(true);
      expect(outcome).toContain(`Error: invalid arguments for list_audit_logs: ${field}`);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    /**
     * A failed request prints one of four fixed texts, chosen by status only.
     * Nothing a server or a store chose (an error message, an envelope's
     * message, error or details, the status text) is printed.
     */
    const SENTINEL_IP = '203.0.113.250';
    const hostileFailure = (status: number) => ({
      ok: false,
      status,
      statusText: `Bad ${SENTINEL_IP}\nforged | row`,
      text: async () =>
        JSON.stringify({
          success: false,
          error: `ERR ${SENTINEL_IP}\n2020-01-01T00:00:00.000Z | delete | x | /y | z | bifrost | id 1`,
          code: 'ANALYTICS_AUDIT_FAILED',
          message: `Message ${SENTINEL_IP}\nsecond line`,
          details: [{ ip: SENTINEL_IP, message: 'detail\nline' }],
        }),
    });

    it.each([
      [400, 'Error listing audit logs: the request was refused as invalid.'],
      [401, 'Error listing audit logs: not permitted.'],
      [403, 'Error listing audit logs: not permitted.'],
      [404, 'Error listing audit logs: the audit log could not be read.'],
      [500, 'Error listing audit logs: the audit log could not be read.'],
      [502, 'Error listing audit logs: the audit log could not be read.'],
    ])('answers a failed request with status %d by fixed text only', async (status, expected) => {
      fetchMock.mockResolvedValueOnce(hostileFailure(status));
      const outcome = await run({});
      expect(isRefusal(outcome)).toBe(true);
      expect(outcome).toBe(expected);
      expect(outcome).not.toContain(SENTINEL_IP);
      expect(outcome).not.toContain('\n');
    });

    it('answers a failed request whose body is not JSON by fixed text', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: `Forbidden ${SENTINEL_IP}`,
        text: async () => `denied for ${SENTINEL_IP}\nforged`,
      });
      expect(await run({})).toBe(AUDIT_FAILURE_TEXT.forbidden);
    });

    it('answers a thrown network error by fixed text, never its message', async () => {
      fetchMock.mockRejectedValueOnce(new Error(`connect ${SENTINEL_IP}\nrefused`));
      const outcome = await run({});
      expect(isRefusal(outcome)).toBe(true);
      expect(outcome).toBe('Error listing audit logs: the audit log could not be read.');
    });

    it('answers an answer that is not JSON by fixed text', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: `OK ${SENTINEL_IP}`,
        text: async () => `<html>${SENTINEL_IP}</html>`,
      });
      expect(await run({})).toBe('Error listing audit logs: the audit log could not be read.');
    });

    it.each([
      ['a row that fails the schema', [{ id: 'x' }], 1, 0, 50, {}],
      [
        'a limit-1 request answered with 2 rows',
        [row({ id: 2 }), row({ id: 1 })],
        2,
        0,
        1,
        { limit: 1 },
      ],
      ['a negative total', [row()], -1, 0, 50, {}],
      ['a zero id', [row({ id: 0 })], 1, 0, 50, {}],
    ])(
      'answers %s as not a valid page, printing nothing of it',
      async (_label, items, total, offset, limit, args) => {
        answer(items, total, offset, limit);
        const outcome = await run(args);
        expect(isRefusal(outcome)).toBe(true);
        expect(outcome).toBe(
          'Error listing audit logs: the answer was not a valid audit log page.',
        );
      },
    );
  });

  describe('the text', () => {
    it('prints a header and one row per entry, in the order the API gave (newest first)', async () => {
      answer(
        [
          row({ id: 3, createdAt: T0 + 60, action: 'delete' }),
          row({ id: 2, createdAt: T0, action: 'create', path: null, source: 'r2_event' }),
        ],
        2,
      );
      expect(await text({ days: 7 })).toBe(
        [
          'Audit log entries 1-2 of 2 (last 7 days)',
          '2026-12-14T09:31:00.000Z | delete | links.example.com | /linkedin | Ada Example <ada@example.com> | bifrost | id 3',
          '2026-12-14T09:30:00.000Z | create | links.example.com | - | Ada Example <ada@example.com> | r2_event | id 2',
        ].join('\n'),
      );
    });

    it.each([
      [
        'name and login',
        { actorName: 'Ada', actorLogin: 'ada@example.com' },
        'Ada <ada@example.com>',
      ],
      ['login only', { actorName: null, actorLogin: 'api-key' }, 'api-key'],
      ['name only', { actorName: 'Ada', actorLogin: null }, 'Ada'],
      ['neither', { actorName: null, actorLogin: null }, 'unknown'],
      ['blank values', { actorName: '  ', actorLogin: '' }, 'unknown'],
      [
        'a name imitating name <login>',
        { actorName: 'Ada <ada@example.com>', actorLogin: 'eve@example.com' },
        'Ada �ada@example.com� <eve@example.com>',
      ],
      ['a login with angle brackets', { actorName: null, actorLogin: '<root>' }, '�root�'],
      [
        'a login starting with a combining mark',
        { actorName: 'Eve', actorLogin: '̸eve@example.com' },
        'Eve <�eve@example.com>',
      ],
    ])('shows the actor with %s', async (_label, actor, expected) => {
      answer([row(actor)], 1);
      const lines = (await text({})).split('\n');
      expect(lines[1]?.split(' | ')[4]).toBe(expected);
    });

    it('a page past the last match says how many match, not that nothing does', async () => {
      answer([], 3, 3, 50);
      expect(await text({ offset: 3 })).toBe(
        'No audit log entries at offset 3: 3 match (last 30 days). Call again with a lower offset.',
      );
    });

    it('refuses an answer for another page than the one asked for', async () => {
      answer([row()], 5, 0, 50);
      const outcome = await run({ offset: 2 });
      expect(isRefusal(outcome)).toBe(true);
      expect(outcome).toBe('Error listing audit logs: the answer was not a valid audit log page.');
    });

    it('answers a fixed line when nothing matches', async () => {
      answer([], 0);
      expect(await text({ action: 'seed' })).toBe('No audit log entries match.');
    });

    it('names the next offset when more entries remain', async () => {
      answer([row({ id: 9 }), row({ id: 8 })], 7, 2, 2);
      const lines = (await text({ limit: 2, offset: 2 })).split('\n');
      expect(lines[0]).toBe('Audit log entries 3-4 of 7 (last 30 days)');
      expect(lines).toHaveLength(4);
      expect(lines[3]).toBe('More entries: call again with offset 4.');
    });

    it('prints no footer on the last page', async () => {
      answer([row({ id: 1 })], 5, 4, 2);
      const lines = (await text({ limit: 2, offset: 4 })).split('\n');
      expect(lines[0]).toBe('Audit log entries 5-5 of 5 (last 30 days)');
      expect(lines).toHaveLength(2);
      expect(lines.join('\n')).not.toContain('More entries');
    });

    it('a footer at exactly the offset cap still names it', async () => {
      answer([row({ id: 1 }), row({ id: 2 })], 20_000, 9_998, 2);
      const lines = (await text({ limit: 2, offset: 9_998 })).split('\n');
      expect(lines.at(-1)).toBe('More entries: call again with offset 10000.');
    });

    it('a page starting before the offset cap and ending past it resumes at the cap (v1.51.0)', async () => {
      answer([row({ id: 1 }), row({ id: 2 })], 20_000, 9_999, 2);
      const lines = (await text({ limit: 2, offset: 9_999 })).split('\n');
      expect(lines.at(-1)).toBe('More entries: call again with offset 10000.');
      const hundred = Array.from({ length: 100 }, (_, index) => row({ id: index + 1 }));
      answer(hundred, 20_000, 9_950, 100);
      const full = (await text({ limit: 100, offset: 9_950 })).split('\n');
      expect(full.at(-1)).toBe('More entries: call again with offset 10000.');
    });

    it('a page starting at the offset cap says to narrow the search instead of naming an offset it would refuse', async () => {
      answer([row({ id: 1 }), row({ id: 2 })], 20_000, 10_000, 2);
      const lines = (await text({ limit: 2, offset: 10_000 })).split('\n');
      expect(lines.at(-1)).toBe(
        'More entries: offset stops at 10000, so narrow the filters or the days to see them.',
      );
    });

    it('prints a time Date cannot hold as invalid time, never throwing', async () => {
      answer([row({ createdAt: 1e300 })], 1);
      expect((await text({})).split('\n')[1]).toMatch(/^invalid time \| /);
    });
  });

  describe('redaction', () => {
    it('never prints the IP address or the raw details', async () => {
      answer([row(), row({ id: 13, action: 'create' })], 2);
      const output = await text({});
      expect(output).not.toContain(IP);
      expect(output).not.toContain(DETAILS);
      expect(output).not.toContain('ipAddress');
      expect(output).not.toContain('details');
    });

    // Built by code point, so no invisible character sits in this file
    const LINE_SEPARATOR = String.fromCodePoint(0x2028);
    const PARAGRAPH_SEPARATOR = String.fromCodePoint(0x2029);

    it('a stored value with a newline and | cannot forge a row or a field', async () => {
      const forged =
        '/x | 2020-01-01T00:00:00.000Z | delete | evil.example | / | attacker | bifrost | id 999\n2020-01-01T00:00:00.000Z | delete | evil.example | /forged | attacker | bifrost | id 998';
      answer(
        [
          row({
            path: forged,
            actorName: `Eve\r\nX | Y${LINE_SEPARATOR}Z\u0085W\u0000`,
            actorLogin: `eve|@x${PARAGRAPH_SEPARATOR}y`,
            domain: 'a\nb',
            action: 'up|date',
            source: 'bif\u007frost',
          }),
        ],
        1,
      );
      const output = await text({});
      const lines = output.split('\n');
      // The header and exactly one row: nothing the value carried became a line
      expect(lines).toHaveLength(2);
      // No control character or line separator survives, by code point
      const breaking = [...output].filter(character => {
        const code = character.codePointAt(0) ?? 0;
        return (
          (code < 0x20 && character !== '\n') ||
          (code >= 0x7f && code <= 0x9f) ||
          code === 0x2028 ||
          code === 0x2029
        );
      });
      expect(breaking).toEqual([]);
      // Seven fields, split by the separator the tool itself printed
      const fields = lines[1]?.split(' | ') ?? [];
      expect(fields).toHaveLength(7);
      expect(fields[6]).toBe('id 12');
      // The forged fields are still there as text, but no separator survives
      expect(output).not.toContain('| id 999');
      expect(output).not.toContain('| id 998');
      expect(fields[3]).toContain('� id 999�2020-01-01');
      expect(fields[4]).toBe('Eve��X � Y�Z�W� <eve�@x�y>');
      expect(fields[1]).toBe('up�date');
      expect(fields[2]).toBe('a�b');
      expect(fields[5]).toBe('bif�rost');
    });

    it('caps a long path at 512 characters and a long name or login at 320', async () => {
      answer(
        [
          row({
            path: `/${'p'.repeat(2_000)}`,
            actorName: 'n'.repeat(1_000),
            actorLogin: 'l'.repeat(1_000),
          }),
        ],
        1,
      );
      const fields = (await text({})).split('\n')[1]?.split(' | ') ?? [];
      expect(Array.from(fields[3] ?? '')).toHaveLength(512);
      expect(fields[3]?.endsWith('…')).toBe(true);
      expect(fields[4]).toBe(`${'n'.repeat(319)}… <${'l'.repeat(319)}…>`);
    });
  });

  /**
   * v1.51.0: a link move's row ends with where it moved from (a migrate's old
   * path, a transfer's source domain), read by the client from one named
   * `details` key and printed as `path` is.
   */
  describe('moved from', () => {
    const migrate = (oldPath: unknown, overrides: Record<string, unknown> = {}) =>
      row({
        action: 'migrate',
        path: '/new',
        details: JSON.stringify({ oldPath, newPath: '/new', before: { target: DETAILS } }),
        ...overrides,
      });
    const PLAIN =
      '2026-12-14T09:30:00.000Z | update | links.example.com | /linkedin | Ada Example <ada@example.com> | bifrost | id 12';

    it('a move entry ends with where it moved from; other rows are unchanged', async () => {
      answer(
        [
          migrate('/old', { id: 9 }),
          row({
            id: 8,
            action: 'transfer',
            domain: 'secondary.example.net',
            details: JSON.stringify({
              fromDomain: 'links.example.com',
              toDomain: 'secondary.example.net',
              path: '/linkedin',
            }),
          }),
          row(),
        ],
        3,
      );
      const lines = (await text({})).split('\n');
      expect(lines.slice(1)).toEqual([
        '2026-12-14T09:30:00.000Z | migrate | links.example.com | /new | Ada Example <ada@example.com> | bifrost | id 9 | moved from /old',
        '2026-12-14T09:30:00.000Z | transfer | secondary.example.net | /linkedin | Ada Example <ada@example.com> | bifrost | id 8 | moved from links.example.com',
        PLAIN,
      ]);
      expect(lines.join('\n')).not.toContain(DETAILS);
    });

    it.each([
      ['an update row holding an oldPath key', row({ details: JSON.stringify({ oldPath: '/x' }) })],
      ['malformed details', row({ action: 'update', details: '{"oldPath": "/x"' })],
    ])('%s: no segment, the row byte for byte as before', async (_label, entry) => {
      answer([entry], 1);
      expect((await text({})).split('\n')[1]).toBe(PLAIN);
    });

    it('a migrate entry with a blank old path has no segment', async () => {
      answer([migrate('   ')], 1);
      expect((await text({})).split('\n')[1]).toBe(
        '2026-12-14T09:30:00.000Z | migrate | links.example.com | /new | Ada Example <ada@example.com> | bifrost | id 12',
      );
    });

    it('a hostile old path cannot forge a row or a second segment', async () => {
      for (const hostile of [
        '/a\n2026-01-01T00:00:00Z | delete | x | /y | z | bifrost | id 1',
        '/a | moved from /forged',
        '/a\uff5c moved from /forged',
        '/a\u2028b\u2029c\r\n',
        '\u0301/a\u202e\u200b\u{e0041}\ufe0f',
      ]) {
        fetchMock.mockReset();
        answer([migrate(hostile)], 1);
        const output = await text({});
        const lines = output.split('\n');
        expect(lines).toHaveLength(2);
        const fields = lines[1]?.split(' | ') ?? [];
        expect(fields).toHaveLength(8);
        expect(fields[7]?.startsWith('moved from ')).toBe(true);
        const value = fields[7]?.slice('moved from '.length) ?? '';
        // No separator, line break, bidi override, zero-width, variation or tag character survives
        const forbidden = [
          0x7c, 0xff5c, 0x0d, 0x0a, 0x2028, 0x2029, 0x202e, 0x200b, 0xfe0f, 0xe0041,
        ];
        expect(
          [...value].filter(character => forbidden.includes(character.codePointAt(0) ?? 0)),
        ).toEqual([]);
        expect(value.startsWith('\u0301')).toBe(false);
      }
    });

    it('the moved-from value is capped as path is', async () => {
      answer([migrate(`/${'o'.repeat(600)}`)], 1);
      const fields = (await text({})).split('\n')[1]?.split(' | ') ?? [];
      expect(fields[7]).toBe(`moved from /${'o'.repeat(510)}\u2026`);
    });

    it('a long old path travels through the client boundary and prints capped, not dropped', async () => {
      // 1,500 code points, many of them outside the BMP
      const oldPath = `/${'\u{1f600}o'.repeat(749)}x`;
      expect(Array.from(oldPath)).toHaveLength(1_500);
      answer([migrate(oldPath)], 1);
      const segment = (await text({})).split('\n')[1]?.split(' | ')[7] ?? '';
      const printed = segment.slice('moved from '.length);
      expect(Array.from(printed)).toHaveLength(512);
      expect(printed).toBe(`${Array.from(oldPath).slice(0, 511).join('')}\u2026`);
    });
  });
});
