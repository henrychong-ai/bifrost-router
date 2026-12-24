import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_JSON_ANSWER_BYTES } from './bounded-read.js';
import {
  AnswerTooLargeError,
  AuditLogPageError,
  AuditLogRequestError,
  createClientFromEnv,
  EdgeRouterClient,
  EdgeRouterError,
} from './client.js';

/** A fetch whose responses are stand-ins carrying only the fields the client reads. */
type StubFetch = (...args: Parameters<typeof fetch>) => Promise<unknown>;

const okJson = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) });

const okText = (text: string) => ({ ok: true, text: async () => text });

/** A paginated audit answer (v1.50.0, listAuditLogs). */
const auditPage = (items: unknown, meta: unknown) => ({
  ok: true,
  json: async () => ({ success: true, data: items, meta }),
});

/**
 * The stand-ins as the client reads them: the client reads every body as text
 * (v1.38.0), so a stand-in with only `json()` is given the text it stands for,
 * its JSON, or an empty body when `json()` throws (a body that is not JSON).
 */
function textual(stub: StubFetch): typeof fetch {
  return (async (...args: Parameters<typeof fetch>) => {
    const response = (await stub(...args)) as Record<string, unknown> & {
      json?: () => Promise<unknown>;
      text?: () => Promise<string>;
    };
    if (response === undefined || response.text !== undefined || response.json === undefined) {
      return response;
    }
    const json = response.json;
    return {
      ...response,
      text: async () => {
        try {
          return JSON.stringify(await json());
        } catch {
          return '';
        }
      },
    };
  }) as unknown as typeof fetch;
}

describe('EdgeRouterClient', () => {
  const mockFetch = vi.fn<StubFetch>();
  let client: EdgeRouterClient;
  /** The path of the first request the client made. */
  const pathOf = () => {
    const input = mockFetch.mock.calls[0]?.[0];
    return new URL(input instanceof Request ? input.url : String(input)).pathname;
  };

  beforeEach(() => {
    mockFetch.mockReset();
    client = new EdgeRouterClient({
      baseUrl: 'https://test.example.com',
      apiKey: 'test-api-key',
      fetch: textual(mockFetch),
    });
  });

  describe('constructor', () => {
    it('removes trailing slash from baseUrl', async () => {
      const clientWithSlash = new EdgeRouterClient({
        baseUrl: 'https://test.example.com/',
        apiKey: 'test-api-key',
        fetch: textual(mockFetch),
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: [] }),
      });

      await clientWithSlash.listRoutes('links.example.com');

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('https://test.example.com/api/routes'),
        expect.any(Object),
      );
    });
  });

  describe('listRoutes', () => {
    it('calls GET /api/routes with domain param', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: [] }),
      });

      await client.listRoutes('links.example.com');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://test.example.com/api/routes?domain=links.example.com',
        expect.objectContaining({
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            'X-Admin-Key': 'test-api-key',
          },
        }),
      );
    });

    it('sends exactly the domain it is given', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: [] }),
      });

      await client.listRoutes('example.com');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://test.example.com/api/routes?domain=example.com',
        expect.any(Object),
      );
    });

    it('returns routes array', async () => {
      const mockRoutes = [{ path: '/test', type: 'redirect', target: 'https://example.com' }];
      mockFetch.mockResolvedValueOnce({
        ok: true,
        // API returns { routes: [...], total: N }
        json: async () => ({
          success: true,
          data: { routes: mockRoutes, total: 1 },
        }),
      });

      const routes = await client.listRoutes('links.example.com');

      expect(routes).toEqual(mockRoutes);
    });
  });

  describe('getRoute', () => {
    it('calls GET /api/routes with path query parameter', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            path: '/test/path',
            type: 'redirect',
            target: 'https://example.com',
          },
        }),
      });

      await client.getRoute('/test/path', 'links.example.com');

      // Path is passed as query parameter, URLSearchParams handles encoding
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/routes?'),
        expect.any(Object),
      );
      const url = mockFetch.mock.calls[0][0];
      expect(url).toContain('path=%2Ftest%2Fpath');
    });
  });

  describe('createRoute', () => {
    it('calls POST /api/routes with body', async () => {
      const input = {
        path: '/new',
        type: 'redirect' as const,
        target: 'https://new.com',
      };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: input }),
      });

      await client.createRoute(input, 'links.example.com');

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/routes'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify(input),
        }),
      );
    });
  });

  describe('updateRoute', () => {
    it('calls PUT /api/routes with path query parameter', async () => {
      const input = { target: 'https://updated.com' };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            path: '/test',
            type: 'redirect',
            target: 'https://updated.com',
          },
        }),
      });

      await client.updateRoute('/test', input, 'links.example.com');

      // Path is passed as query parameter
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/routes?'),
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify(input),
        }),
      );
      const url = mockFetch.mock.calls[0][0];
      expect(url).toContain('path=%2Ftest');
    });
  });

  describe('deleteRoute', () => {
    it('calls DELETE /api/routes with path query parameter', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true }),
      });

      expect(await client.deleteRoute('/test', 'links.example.com')).toEqual({});

      // Path is passed as query parameter
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/routes?'),
        expect.objectContaining({ method: 'DELETE' }),
      );
      const url = mockFetch.mock.calls[0][0];
      expect(url).toContain('path=%2Ftest');
    });

    it('passes on that the gallery entry follows later', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { galleryNote: 'Follows later.' } }),
      });
      expect(await client.deleteRoute('/test', 'links.example.com')).toEqual({
        galleryNote: 'Follows later.',
      });
    });
  });

  describe('toggleRoute', () => {
    it('calls updateRoute with enabled field via query parameter', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            path: '/test',
            type: 'redirect',
            target: 'https://example.com',
            enabled: false,
          },
        }),
      });

      await client.toggleRoute('/test', false, 'links.example.com');

      // Path is passed as query parameter
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/routes?'),
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ enabled: false }),
        }),
      );
      const url = mockFetch.mock.calls[0][0];
      expect(url).toContain('path=%2Ftest');
    });
  });

  describe('getAnalyticsSummary', () => {
    it('calls GET /api/analytics/summary', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            period: '30d',
            domain: 'all',
            clicks: { total: 0, uniqueSlugs: 0 },
          },
        }),
      });

      await client.getAnalyticsSummary({ domain: 'links.example.com', days: 7 });

      expect(mockFetch).toHaveBeenCalledWith(
        'https://test.example.com/api/analytics/summary?domain=links.example.com&days=7',
        expect.any(Object),
      );
    });
  });

  describe('getClicks', () => {
    it('calls GET /api/analytics/clicks with filters', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: [],
          meta: { total: 0, limit: 50, offset: 0, hasMore: false },
        }),
      });

      await client.getClicks({ limit: 10, offset: 5, slug: '/linkedin' });

      const url = mockFetch.mock.calls[0][0];
      expect(url).toContain('limit=10');
      expect(url).toContain('offset=5');
      expect(url).toContain('slug=%2Flinkedin');
    });
  });

  // v1.39.0: every key goes through objectKeySegments and every slug through
  // pathSegments, the dashboard's rules: a raw `#`, `?`, backslash or `%2e`
  // would address another object
  describe('object keys and slugs in URLs', () => {
    const KEY = 'dir/a#b?c\\d%2e e.txt';
    const SEGMENTS = 'dir/a%23b%3Fc%5Cd%252e%20e.txt';
    it.each([
      ['getObjectMeta', '/api/storage/files/meta/', () => client.getObjectMeta('files', KEY)],
      ['deleteObject', '/api/storage/files/objects/', () => client.deleteObject('files', KEY)],
      [
        'updateObjectMetadata',
        '/api/storage/files/metadata/',
        () => client.updateObjectMetadata('files', KEY, { contentType: 'text/plain' }),
      ],
      [
        'updateObjectComment',
        '/api/storage/files/comment/',
        () => client.updateObjectComment('files', KEY, 'note'),
      ],
      ['purgeCache', '/api/storage/files/purge-cache/', () => client.purgeCache('files', KEY)],
    ])('%s sends the key as path segments', async (_name, prefix, call) => {
      mockFetch.mockResolvedValue(okJson({}));
      await call().catch(() => undefined);
      expect(pathOf()).toBe(`${prefix}${SEGMENTS}`);
    });

    // A leading slash used to be dropped, so `/report.pdf` deleted `report.pdf`
    it.each([
      ['getObjectMeta', (key: string) => client.getObjectMeta('files', key)],
      [
        'downloadObject',
        (key: string) => client.downloadObject('files', { key, size: 1, etag: 'e' }),
      ],
      ['deleteObject', (key: string) => client.deleteObject('files', key)],
      [
        'updateObjectMetadata',
        (key: string) => client.updateObjectMetadata('files', key, { contentType: 'text/plain' }),
      ],
      ['updateObjectComment', (key: string) => client.updateObjectComment('files', key, 'note')],
      ['purgeCache', (key: string) => client.purgeCache('files', key)],
    ])('%s refuses a key it cannot send exactly, and sends nothing', async (_name, call) => {
      mockFetch.mockResolvedValue(okJson({}));
      for (const key of ['/report.pdf', 'a//b', 'a/./b', 'a/']) {
        await expect(call(key)).rejects.toThrow(RangeError);
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('downloadObject sends a normal key exactly', async () => {
      mockFetch.mockResolvedValueOnce(new Response(null));
      await client.downloadObject('files', { key: 'docs/report.pdf', size: 0, etag: 'e' });
      expect(pathOf()).toBe('/api/storage/files/objects/docs/report.pdf');
    });

    it('getSlugStats sends a multi-segment slug as segments, the root as empty', async () => {
      mockFetch.mockResolvedValue(okJson({ slug: '/', totalClicks: 1 }));
      await client.getSlugStats('/promo/summer sale', { domain: 'links.example.com' });
      expect(pathOf()).toBe('/api/analytics/clicks/promo/summer%20sale');
      mockFetch.mockClear();
      await client.getSlugStats('/', { domain: 'links.example.com' });
      expect(pathOf()).toBe('/api/analytics/clicks/');
    });
  });

  /**
   * v1.50.0, MCP list_audit_logs: every filter reaches the API by name, and
   * the answer is parsed attribution-only, so the IP address and the raw
   * details never leave the client.
   */
  describe('listAuditLogs', () => {
    const auditRow = {
      id: 41,
      domain: 'links.example.com',
      action: 'create',
      actorLogin: 'ada@example.com',
      actorName: 'Ada',
      path: '/promo',
      details: '{"after":"DETAILS-SENTINEL-41"}',
      ipAddress: '198.51.100.234',
      source: 'bifrost',
      createdAt: 1_765_000_000,
    };
    const meta = { total: 1, limit: 50, offset: 0, hasMore: false };

    it('calls GET /api/analytics/audit with every filter', async () => {
      mockFetch.mockResolvedValueOnce(auditPage([], { ...meta, total: 0, limit: 20, offset: 40 }));
      await client.listAuditLogs({
        domain: 'secondary.example.net',
        action: 'delete',
        actor: 'ada@example.com',
        path: '/a b',
        source: 'cf_audit',
        days: 7,
        limit: 20,
        offset: 40,
      });
      const url = new URL(calledUrl());
      expect(calledMethod()).toBe('GET');
      expect(url.pathname).toBe('/api/analytics/audit');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        domain: 'secondary.example.net',
        action: 'delete',
        actor: 'ada@example.com',
        path: '/a b',
        source: 'cf_audit',
        days: '7',
        limit: '20',
        offset: '40',
      });
    });

    it('sends no parameter for an omitted filter', async () => {
      mockFetch.mockResolvedValueOnce(auditPage([], { ...meta, total: 0 }));
      await client.listAuditLogs({ days: 30, limit: 50, offset: 0 });
      expect(Object.fromEntries(new URL(calledUrl()).searchParams)).toEqual({
        days: '30',
        limit: '50',
        offset: '0',
      });
    });

    it('returns attribution only: no IP address and no raw details', async () => {
      mockFetch.mockResolvedValueOnce(auditPage([auditRow], meta));
      const page = await client.listAuditLogs({ days: 30, limit: 50, offset: 0 });
      expect(page).toEqual({
        items: [
          {
            id: 41,
            domain: 'links.example.com',
            action: 'create',
            actorLogin: 'ada@example.com',
            actorName: 'Ada',
            path: '/promo',
            source: 'bifrost',
            createdAt: 1_765_000_000,
          },
        ],
        meta,
      });
      const serialised = JSON.stringify(page);
      expect(serialised).not.toContain('198.51.100.234');
      expect(serialised).not.toContain('DETAILS-SENTINEL-41');
    });

    it.each([
      ['a row missing a field', [{ id: 1 }], meta],
      ['rows that are not an array', { id: 1 }, meta],
      ['malformed meta', [auditRow], { total: 'one' }],
    ])('fails the call on %s', async (_label, items, pageMeta) => {
      mockFetch.mockResolvedValueOnce(auditPage(items, pageMeta));
      const error = await client
        .listAuditLogs({ days: 30, limit: 50, offset: 0 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuditLogPageError);
      expect(error).toBeInstanceOf(EdgeRouterError);
      expect((error as EdgeRouterError).message).toBe('Invalid audit log response');
      expect((error as EdgeRouterError).status).toBe(502);
    });

    it('refuses a page holding more entries than the limit asked for', async () => {
      mockFetch.mockResolvedValueOnce(
        auditPage([auditRow, { ...auditRow, id: 42 }], { ...meta, total: 2, limit: 1 }),
      );
      const error = await client
        .listAuditLogs({ days: 30, limit: 1, offset: 0 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuditLogPageError);
    });

    it('accepts a page holding exactly the limit', async () => {
      mockFetch.mockResolvedValueOnce(auditPage([auditRow], { ...meta, limit: 1 }));
      const page = await client.listAuditLogs({ days: 30, limit: 1, offset: 0 });
      expect(page.items).toHaveLength(1);
    });

    it.each([
      ['an offset', { offset: 50 }],
      ['a limit', { limit: 100 }],
    ])('refuses an answer echoing %s other than the one sent', async (_label, echoed) => {
      mockFetch.mockResolvedValueOnce(auditPage([auditRow], { ...meta, ...echoed }));
      const error = await client
        .listAuditLogs({ days: 30, limit: 50, offset: 0 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuditLogPageError);
    });

    it('does not check the total against the rows (the API counts and reads in parallel)', async () => {
      mockFetch.mockResolvedValueOnce(auditPage([auditRow], { ...meta, total: 0 }));
      const page = await client.listAuditLogs({ days: 30, limit: 50, offset: 0 });
      expect(page.items).toHaveLength(1);
    });

    it('refuses a negative total as an invalid page', async () => {
      mockFetch.mockResolvedValueOnce(auditPage([auditRow], { ...meta, total: -1 }));
      const error = await client
        .listAuditLogs({ days: 30, limit: 50, offset: 0 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuditLogPageError);
    });

    it('fails the call on an answer with no pagination meta', async () => {
      mockFetch.mockResolvedValueOnce(okJson([auditRow]));
      await expect(client.listAuditLogs({ days: 30, limit: 50, offset: 0 })).rejects.toThrow(
        'Invalid audit log response',
      );
    });

    /**
     * A failed request is sanitised at the client boundary. Only the status
     * and a fixed message leave `listAuditLogs`; the server's message, error,
     * details and status text, and the original error, are dropped.
     */
    const SENTINEL = '203.0.113.251';
    it.each([400, 401, 403, 500, 502])(
      'a failed answer (status %d) rejects with the status and a fixed message only',
      async status => {
        mockFetch.mockResolvedValueOnce({
          ok: false,
          status,
          statusText: `Bad ${SENTINEL}\nline`,
          json: async () => ({
            success: false,
            error: `ERR ${SENTINEL}\nline`,
            code: 'ANALYTICS_AUDIT_FAILED',
            message: `Message ${SENTINEL}\nline`,
            details: [{ ip: SENTINEL, note: 'detail\nline' }],
          }),
        });
        const error = await client
          .listAuditLogs({ days: 30, limit: 50, offset: 0 })
          .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AuditLogRequestError);
        expect(error).toBeInstanceOf(EdgeRouterError);
        const failure = error as AuditLogRequestError;
        expect(failure.status).toBe(status);
        expect(failure.message).toBe('Audit log request failed');
        expect(failure.details).toBeUndefined();
        expect(failure.code).toBeUndefined();
        expect(failure.cause).toBeUndefined();
        for (const text of [failure.message, JSON.stringify(failure), String(failure)]) {
          expect(text).not.toContain(SENTINEL);
          expect(text).not.toContain('\n');
        }
      },
    );

    it('a failed answer that is not JSON rejects with the status and the fixed message only', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 503,
        statusText: `Unavailable ${SENTINEL}`,
        text: async () => `upstream ${SENTINEL}\nline`,
      });
      const error = await client
        .listAuditLogs({ days: 30, limit: 50, offset: 0 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuditLogRequestError);
      expect((error as AuditLogRequestError).status).toBe(503);
      expect(JSON.stringify(error)).not.toContain(SENTINEL);
    });

    it('a rejected fetch rejects with status 0 and the fixed message only', async () => {
      mockFetch.mockRejectedValueOnce(new Error(`connect ${SENTINEL}\nrefused`));
      const error = await client
        .listAuditLogs({ days: 30, limit: 50, offset: 0 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuditLogRequestError);
      const failure = error as AuditLogRequestError;
      expect(failure.status).toBe(0);
      expect(failure.message).toBe('Audit log request failed');
      expect(failure.cause).toBeUndefined();
      expect(JSON.stringify(failure)).not.toContain(SENTINEL);
    });
  });

  describe('getSlugStats', () => {
    it('calls GET /api/analytics/clicks/:slug', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { slug: '/linkedin', totalClicks: 100 },
        }),
      });

      await client.getSlugStats('/linkedin', { domain: 'links.example.com' });

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/analytics/clicks/linkedin'),
        expect.any(Object),
      );
    });
  });

  const calledUrl = () => {
    const input = mockFetch.mock.calls[0][0];
    return input instanceof Request ? input.url : input.toString();
  };
  const calledMethod = () => (mockFetch.mock.calls[0][1] as { method: string }).method;

  // v1.35.0 — every domain-bearing method sends exactly the domain it is given
  // and nothing else: there is no client-level default to fall back to.
  describe('domain pass-through on migrate, views and QR methods', () => {
    it('migrateRoute posts oldPath, newPath and the given domain as query params', async () => {
      mockFetch.mockResolvedValueOnce(okJson({ path: '/new', domain: 'links.example.com' }));
      await client.migrateRoute('/old', '/new', 'links.example.com');
      expect(calledMethod()).toBe('POST');
      expect(calledUrl()).toContain('/api/routes/migrate?');
      expect(calledUrl()).toContain('oldPath=%2Fold');
      expect(calledUrl()).toContain('newPath=%2Fnew');
      expect(calledUrl()).toContain('domain=links.example.com');
    });

    it('getViews scopes to the given domain and sends no domain param when omitted', async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({ items: [], meta: { total: 0, limit: 50, offset: 0, hasMore: false } }),
      );
      await client.getViews({ domain: 'example.com', days: 7 });
      expect(calledUrl()).toContain('/api/analytics/views?');
      expect(calledUrl()).toContain('domain=example.com');
      expect(calledUrl()).toContain('days=7');

      mockFetch.mockReset();
      mockFetch.mockResolvedValueOnce(
        okJson({ items: [], meta: { total: 0, limit: 50, offset: 0, hasMore: false } }),
      );
      await client.getViews({ days: 7 });
      expect(calledUrl()).not.toContain('domain=');
    });

    it('listQrs sends the given domain and the optional filters', async () => {
      mockFetch.mockResolvedValueOnce(okJson({ items: [], meta: { total: 0 } }));
      await client.listQrs({ domain: 'links.example.com', type: 'url', limit: 5 });
      expect(calledMethod()).toBe('GET');
      expect(calledUrl()).toContain('/api/qr?');
      expect(calledUrl()).toContain('domain=links.example.com');
      expect(calledUrl()).toContain('type=url');
      expect(calledUrl()).toContain('limit=5');
    });

    it('getQr reads by id inside the given domain namespace', async () => {
      mockFetch.mockResolvedValueOnce(okJson({ id: 'qr_1' }));
      await client.getQr('qr_1', 'links.example.com');
      expect(calledMethod()).toBe('GET');
      expect(calledUrl()).toContain('/api/qr/qr_1?domain=links.example.com');
    });

    it('createQr posts the body into the given domain namespace', async () => {
      mockFetch.mockResolvedValueOnce(okJson({ id: 'qr_2' }));
      await client.createQr(
        { type: 'url', payload: { url: 'https://target.example.com' } },
        'links.example.com',
      );
      expect(calledMethod()).toBe('POST');
      expect(calledUrl()).toContain('/api/qr?domain=links.example.com');
      const init = mockFetch.mock.calls[0][1] as { body: string };
      expect(JSON.parse(init.body)).toEqual({
        type: 'url',
        payload: { url: 'https://target.example.com' },
      });
    });

    it('updateQr puts the body to the id inside the given domain namespace', async () => {
      mockFetch.mockResolvedValueOnce(okJson({ id: 'qr_3' }));
      await client.updateQr('qr_3', { description: 'renamed' }, 'secondary.example.net');
      expect(calledMethod()).toBe('PUT');
      expect(calledUrl()).toContain('/api/qr/qr_3?domain=secondary.example.net');
    });

    it('deleteQr deletes the id inside the given domain namespace', async () => {
      mockFetch.mockResolvedValueOnce(okJson({ deleted: true, id: 'qr_4' }));
      await client.deleteQr('qr_4', 'secondary.example.net');
      expect(calledMethod()).toBe('DELETE');
      expect(calledUrl()).toContain('/api/qr/qr_4?domain=secondary.example.net');
    });

    it('getQrImageSvg fetches the image for the id inside the given domain namespace', async () => {
      mockFetch.mockResolvedValueOnce(okText('<svg/>'));
      const svg = await client.getQrImageSvg('qr_5', 'links.example.com');
      expect(svg).toBe('<svg/>');
      expect(calledUrl()).toContain('/api/qr/qr_5/image?domain=links.example.com');
    });

    it('getRouteQrSvg searches the given domain route table for the path', async () => {
      mockFetch.mockResolvedValueOnce(okText('<svg/>'));
      const svg = await client.getRouteQrSvg('/linkedin', {
        domain: 'links.example.com',
        size: 256,
      });
      expect(svg).toBe('<svg/>');
      expect(calledUrl()).toContain('/api/qr/from-route?');
      expect(calledUrl()).toContain('domain=links.example.com');
      expect(calledUrl()).toContain('path=%2Flinkedin');
      expect(calledUrl()).toContain('size=256');
    });
  });

  describe('error handling', () => {
    it('throws EdgeRouterError on HTTP error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({ success: false, error: 'Route not found' }),
      });

      // A resolved call yields the route, not an EdgeRouterError, so the
      // instanceOf check below also fails the test when nothing is thrown.
      const error = await client
        .getRoute('/notfound', 'links.example.com')
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(EdgeRouterError);
      expect((error as EdgeRouterError).message).toBe('Route not found');
      expect((error as EdgeRouterError).status).toBe(404);
    });

    // v1.38.0: a failed answer that is not JSON is reported by its text, or
    // (empty) by its status text; only a successful one is a parse failure
    it('throws EdgeRouterError for a failed answer that is not JSON', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: async () => {
          throw new Error('Invalid JSON');
        },
      });

      const error = await client.listRoutes('links.example.com').catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(EdgeRouterError);
      expect((error as EdgeRouterError).message).toBe('Request failed: Internal Server Error');
      expect((error as EdgeRouterError).status).toBe(500);
    });
  });
});

// v1.38.0: the response envelope is read as unknown and checked before use
describe('EdgeRouterClient response envelope', () => {
  const mockFetch = vi.fn<StubFetch>();
  const client = new EdgeRouterClient({
    baseUrl: 'https://test.example.com',
    apiKey: 'test-api-key',
    fetch: textual(mockFetch),
  });
  beforeEach(() => mockFetch.mockReset());

  it.each([
    ['null', null],
    ['an array', [{ success: true }]],
    ['a string', 'success'],
  ])('a body that is %s is a parse failure, not a crash', async (_label, body) => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => body,
    });
    const error = await client.listRoutes('links.example.com').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EdgeRouterError);
    expect((error as EdgeRouterError).message).toContain('Failed to parse response');
  });

  it.each([
    [
      'the admin-host 404',
      404,
      { error: 'Not Found', path: '/api/routes', message: 'No route configured for this path.' },
      'Not Found: No route configured for this path.',
    ],
    [
      'a rate-limit 429',
      429,
      { error: 'Too Many Requests', message: 'Rate limit exceeded.', retryAfter: 30 },
      'Too Many Requests: Rate limit exceeded.',
    ],
    ['an error alone', 409, { error: 'Route already exists: /a' }, 'Route already exists: /a'],
  ])(
    'keeps the server text of %s, which has no success flag',
    async (_label, status, body, text) => {
      for (const call of [
        () => client.listRoutes('links.example.com'),
        () => client.getQrImageSvg('abc', 'links.example.com'),
      ]) {
        mockFetch.mockResolvedValueOnce({
          ok: false,
          status,
          statusText: 'x',
          json: async () => body,
        });
        const error = await call().catch((caught: unknown) => caught);
        expect((error as EdgeRouterError).message).toBe(text);
        expect((error as EdgeRouterError).status).toBe(status);
      }
    },
  );

  it('ignores an error or message that is not a string', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: async () => ({ success: false, error: { nested: true }, message: 7 }),
    });
    const error = await client.listRoutes('links.example.com').catch((caught: unknown) => caught);
    expect((error as EdgeRouterError).message).toBe('Request failed: Bad Request');
  });

  it('a multipart upload with a body that is not an object is a parse failure', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => null,
    });
    const error = await client
      .uploadObject('files', 'a.txt', new Blob(['x']), 'text/plain')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EdgeRouterError);
    expect((error as EdgeRouterError).message).toContain('Failed to parse response');
  });

  it('a raw request error body that is not an object keeps the default message', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      json: async () => ['upstream'],
    });
    const error = await client
      .getQrImageSvg('abc', 'links.example.com')
      .catch((caught: unknown) => caught);
    expect((error as EdgeRouterError).message).toBe('Request failed: Bad Gateway');
  });
});

// v1.38.0: a failed answer whose body is not JSON (a bare HTTPException
// message, a proxy's HTML page) is reported with its own text, as the
// dashboard shows it, never as "Failed to parse response"
describe('EdgeRouterClient plain-text error bodies', () => {
  const client = new EdgeRouterClient({
    baseUrl: 'https://test.example.com',
    apiKey: 'test-api-key',
    fetch: async () => currentResponse,
  });
  let currentResponse = new Response('');

  const failure = async (call: () => Promise<unknown>, response: Response) => {
    currentResponse = response;
    return call().catch((caught: unknown) => caught);
  };

  it.each([
    [404, 'Route not found: /x'],
    [400, 'Invalid JSON body'],
    [500, 'Internal Server Error'],
    [502, '  upstream\n  timed out  '],
  ])('a %s with a text body carries the text', async (status, body) => {
    for (const call of [
      () => client.deleteRoute('/x', 'links.example.com', { recoverInvalid: true }),
      () => client.uploadObject('files', 'a.txt', new Blob(['x']), 'text/plain'),
      () => client.getQrImageSvg('abc', 'links.example.com'),
    ]) {
      const error = await failure(call, new Response(body, { status, statusText: 'x' }));
      expect(error).toBeInstanceOf(EdgeRouterError);
      expect((error as EdgeRouterError).message).toBe(body.trim().replace(/\s+/g, ' '));
      expect((error as EdgeRouterError).status).toBe(status);
    }
  });

  it('cuts a long text body to 300 characters', async () => {
    const error = await failure(
      () => client.listRoutes('links.example.com'),
      new Response('x'.repeat(1000), { status: 500 }),
    );
    expect((error as EdgeRouterError).message).toBe('x'.repeat(300));
  });

  it('an empty error body falls back to the status text', async () => {
    const error = await failure(
      () => client.listRoutes('links.example.com'),
      new Response('', { status: 503, statusText: 'Service Unavailable' }),
    );
    expect((error as EdgeRouterError).message).toBe('Request failed: Service Unavailable');
  });

  it('a successful answer that is not JSON is still a parse failure', async () => {
    const error = await failure(
      () => client.listRoutes('links.example.com'),
      new Response('<html>ok</html>', { status: 200, statusText: 'OK' }),
    );
    expect((error as EdgeRouterError).message).toBe('Failed to parse response: OK');
  });
});

describe('createClientFromEnv', () => {
  it('creates client from env object', () => {
    const client = createClientFromEnv({
      EDGE_ROUTER_API_KEY: 'test-key',
      EDGE_ROUTER_URL: 'https://custom.example.com',
    });

    expect(client).toBeInstanceOf(EdgeRouterClient);
  });

  // v1.35.0 — a stale EDGE_ROUTER_DOMAIN in the operator's environment is read
  // by nothing. This is the regression guard for RESTORING the default: the
  // three analytics methods are called with no domain at all, so a
  // reintroduced client-level fallback would show up as a `domain=` parameter
  // that nobody asked for. createClientFromEnv builds no fetch of its own, so
  // the global is stubbed before construction rather than reaching into the
  // client's private field.
  describe('a stale EDGE_ROUTER_DOMAIN is ignored end to end', () => {
    const STALE = 'bifrost.example.com';
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      fetchMock = vi.fn<StubFetch>().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, data: { routes: [], total: 0, items: [] } }),
      });
      vi.stubGlobal('fetch', textual(fetchMock));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const staleClient = (): EdgeRouterClient =>
      createClientFromEnv({
        EDGE_ROUTER_API_KEY: 'test-key',
        EDGE_ROUTER_URL: 'https://custom.example.com',
        EDGE_ROUTER_DOMAIN: STALE,
      });

    it.each([
      ['getAnalyticsSummary', (c: EdgeRouterClient) => c.getAnalyticsSummary()],
      ['getClicks', (c: EdgeRouterClient) => c.getClicks()],
      ['getViews', (c: EdgeRouterClient) => c.getViews()],
    ])('%s with no domain sends no domain parameter at all', async (_name, call) => {
      await call(staleClient());

      const url = new URL(fetchMock.mock.calls[0][0] as string);
      expect(url.searchParams.has('domain')).toBe(false);
      expect(url.search).not.toContain(STALE);
    });

    it('sends only the domain the caller names', async () => {
      await staleClient().listRoutes('secondary.example.net');

      const url = new URL(fetchMock.mock.calls[0][0] as string);
      expect(url.searchParams.get('domain')).toBe('secondary.example.net');
      expect(url.search).not.toContain(STALE);
    });
  });

  it('uses default URL when not provided', () => {
    const client = createClientFromEnv({
      EDGE_ROUTER_API_KEY: 'test-key',
    });

    expect(client).toBeInstanceOf(EdgeRouterClient);
  });

  it('throws when API key is missing', () => {
    expect(() => createClientFromEnv({})).toThrow(
      'EDGE_ROUTER_API_KEY environment variable is required',
    );
  });
});

const okRoute = () => ({
  ok: true,
  json: async () => ({ success: true, data: { path: '/x' } }),
});

describe('EdgeRouterClient credential-target acknowledgement and changelog', () => {
  const mockFetch = vi.fn<StubFetch>();
  let client: EdgeRouterClient;

  beforeEach(() => {
    mockFetch.mockReset();
    client = new EdgeRouterClient({
      baseUrl: 'https://test.example.com',
      apiKey: 'test-api-key',
      fetch: textual(mockFetch),
    });
  });

  const sentBody = () => JSON.parse(mockFetch.mock.calls[0][1]?.body as string);

  it('omits the flag entirely when it was not set', async () => {
    mockFetch.mockResolvedValueOnce(okRoute());

    await client.createRoute(
      { path: '/x', type: 'redirect', target: 'https://app.example/ok' },
      'links.example.com',
    );

    expect(sentBody()).not.toHaveProperty('acknowledgeCredentialTarget');
  });

  it('attaches the flag on create, update, toggle and transfer when set', async () => {
    mockFetch.mockResolvedValue(okRoute());

    await client.createRoute(
      { path: '/x', type: 'redirect', target: 'https://app.example/ok' },
      'links.example.com',
      { acknowledgeCredentialTarget: true },
    );
    expect(sentBody().acknowledgeCredentialTarget).toBe(true);

    mockFetch.mockClear();
    await client.updateRoute('/x', { enabled: true }, 'links.example.com', {
      acknowledgeCredentialTarget: true,
    });
    expect(sentBody().acknowledgeCredentialTarget).toBe(true);

    mockFetch.mockClear();
    await client.toggleRoute('/x', true, 'links.example.com', {
      acknowledgeCredentialTarget: true,
    });
    expect(sentBody()).toMatchObject({ enabled: true, acknowledgeCredentialTarget: true });

    mockFetch.mockClear();
    await client.transferRoute('/x', 'links.example.com', 'secondary.example.net', {
      acknowledgeCredentialTarget: true,
    });
    expect(sentBody().acknowledgeCredentialTarget).toBe(true);
  });

  it('carries the refusal CODE and its sentence, and keeps the details', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: async () => ({
        success: false,
        error: 'ROUTE_TARGET_CREDENTIAL',
        message: 'This route target carries credential-named parameters (token).',
        details: { parameters: ['token'] },
      }),
    });

    await expect(
      client.createRoute(
        { path: '/x', type: 'redirect', target: 'https://app.example/cb?token=LIVE' },
        'links.example.com',
      ),
    ).rejects.toMatchObject({
      message:
        'ROUTE_TARGET_CREDENTIAL: This route target carries credential-named parameters (token).',
      status: 400,
      details: { parameters: ['token'] },
    });
  });

  it('keeps the machine code on the error, and an explicit code field wins', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({
        success: false,
        error: 'QR_NOT_FOUND',
        message: 'QR code not found: office-wifi',
      }),
    });
    await expect(client.getQr('office-wifi', 'links.example.com')).rejects.toMatchObject({
      message: 'QR_NOT_FOUND: QR code not found: office-wifi',
      status: 404,
      code: 'QR_NOT_FOUND',
    });

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      statusText: 'Conflict',
      json: async () => ({ success: false, code: 'SOME_CODE', error: 'Something failed' }),
    });
    await expect(client.getRoute('/x', 'links.example.com')).rejects.toMatchObject({
      message: 'SOME_CODE: Something failed',
      code: 'SOME_CODE',
    });
  });

  it('treats an empty error, message or code as absent: the status text stands in', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      json: async () => ({ success: false, error: '', message: '', code: '' }),
    });
    await expect(client.getRoute('/x', 'links.example.com')).rejects.toMatchObject({
      message: 'Request failed: Internal Server Error',
      code: undefined,
    });
  });

  it('never repeats a message that is the code itself', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      statusText: 'Conflict',
      json: async () => ({ success: false, error: 'SAME', message: 'SAME' }),
    });
    await expect(client.getRoute('/x', 'links.example.com')).rejects.toMatchObject({
      message: 'SAME',
      code: 'SAME',
    });
  });

  it('a code is an UPPER_SNAKE value only: an error sentence or a lower-case code field is text', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      json: async () => ({ error: 'Internal Server Error', message: 'boom' }),
    });
    await expect(client.getRoute('/x', 'links.example.com')).rejects.toMatchObject({
      // The label heads the text, but is never a code
      message: 'Internal Server Error: boom',
      code: undefined,
    });
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      statusText: 'Conflict',
      json: async () => ({ success: false, code: 'not a code', error: 'Something failed' }),
    });
    await expect(client.getRoute('/x', 'links.example.com')).rejects.toMatchObject({
      message: 'Something failed',
      code: undefined,
    });
  });

  it('carries the code from a raw (SVG or markdown) request too', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({
        success: false,
        error: 'QR_NOT_FOUND',
        message: 'QR code not found: gone',
      }),
    });
    await expect(client.getQrImageSvg('gone', 'links.example.com')).rejects.toMatchObject({
      message: 'QR_NOT_FOUND: QR code not found: gone',
      status: 404,
      code: 'QR_NOT_FOUND',
    });
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    });
    await expect(client.getChangelogMarkdown()).rejects.toMatchObject({
      message: 'Request failed: Bad Gateway',
      code: undefined,
    });
  });

  it('leaves an ordinary error body byte-identical', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({ success: false, error: 'Route not found: /x' }),
    });

    await expect(client.getRoute('/x', 'links.example.com')).rejects.toThrow(
      new EdgeRouterError('Route not found: /x', 404),
    );
  });

  it('fetches the changelog as raw markdown', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => '# Changelog\n\n## v1.36.0 (2026-09-17)\n',
    });

    const markdown = await client.getChangelogMarkdown();

    expect(mockFetch).toHaveBeenCalledWith(
      'https://test.example.com/api/changelog',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(markdown).toMatch(/^# Changelog/);
  });
});

const mismatch = (status: number) => ({
  name: 'DownloadMismatchError',
  message: 'The file changed while it was read, or did not arrive whole. Try again',
  status,
});
const failureOf = (call: Promise<unknown>) => call.catch((error: unknown) => error);

describe('the size limit on JSON answers', () => {
  const MIB = 1024 * 1024;
  const fetchMock = vi.fn<typeof fetch>();
  const client = new EdgeRouterClient({
    baseUrl: 'https://test.example.com',
    apiKey: 'k',
    fetch: fetchMock,
  });
  beforeEach(() => fetchMock.mockReset());

  /** `{"success":true,"data":"aaa…"}` of exactly `bytes` bytes, in chunks of 1 MiB. */
  function answerOf(bytes: number, init: ResponseInit = {}) {
    const head = '{"success":true,"data":"';
    const tail = '"}';
    let left = bytes - head.length - tail.length;
    const state = { cancelled: false, sent: 0 };
    const send = (controller: ReadableStreamDefaultController<Uint8Array>, text: string) => {
      state.sent += text.length;
      controller.enqueue(new TextEncoder().encode(text));
    };
    const body = new ReadableStream<Uint8Array>({
      start: controller => send(controller, head),
      pull(controller) {
        const size = Math.min(left, MIB);
        left -= size;
        if (size > 0) send(controller, 'a'.repeat(size));
        if (left > 0) return;
        send(controller, tail);
        controller.close();
      },
      cancel() {
        state.cancelled = true;
      },
    });
    return { response: new Response(body, init), state };
  }

  it('reads an answer of exactly the limit, 32 MiB', async () => {
    expect(MAX_JSON_ANSWER_BYTES).toBe(32 * MIB);
    fetchMock.mockResolvedValueOnce(answerOf(MAX_JSON_ANSWER_BYTES).response);
    const data = (await client.getObjectMeta('files', 'a')) as unknown as string;
    expect(data).toHaveLength(MAX_JSON_ANSWER_BYTES - '{"success":true,"data":""}'.length);
  });

  it.each<[string, () => Promise<unknown>, number]>([
    ['a request', () => client.listRoutes('example.com'), 200],
    [
      'an upload',
      () => client.uploadObject('files', 'a.pdf', new Blob(['x']), 'application/pdf'),
      201,
    ],
    ['a refused request for a text', () => client.getChangelogMarkdown(), 500],
  ])('refuses one byte more, on %s', async (_label, call, status) => {
    fetchMock.mockResolvedValueOnce(answerOf(MAX_JSON_ANSWER_BYTES + 1, { status }).response);
    const error = await failureOf(call());
    expect(error).toBeInstanceOf(AnswerTooLargeError);
    expect(error).toBeInstanceOf(EdgeRouterError);
    expect(error).toMatchObject({
      status,
      message: `Response too large (HTTP ${status}): over 32 MiB, so it was not read. For a listing, ask for less with a search, a filter or a smaller limit. A change may have been carried out: check before you repeat it`,
    });
  });

  it('stops reading an answer that goes on, and ends it', async () => {
    const { response, state } = answerOf(200 * MIB);
    fetchMock.mockResolvedValueOnce(response);
    expect(await failureOf(client.listRoutes('example.com'))).toBeInstanceOf(AnswerTooLargeError);
    expect(state.cancelled).toBe(true);
    expect(state.sent).toBeLessThan(MAX_JSON_ANSWER_BYTES + 4 * MIB);
  });

  it('reports the limit even when ending the answer fails', async () => {
    const chunk = new Uint8Array(MIB).fill(97);
    const body = new ReadableStream<Uint8Array>({
      pull: controller => controller.enqueue(chunk),
      cancel: () => Promise.reject(new Error('cancel failed')),
    });
    fetchMock.mockResolvedValueOnce(new Response(body));
    expect(await failureOf(client.listRoutes('example.com'))).toBeInstanceOf(AnswerTooLargeError);
  });

  it('leaves the audit log its own fixed error, with the status only', async () => {
    fetchMock.mockResolvedValueOnce(answerOf(MAX_JSON_ANSWER_BYTES + 1).response);
    const error = await failureOf(client.listAuditLogs({ days: 30, limit: 50, offset: 0 }));
    expect(error).toBeInstanceOf(AuditLogRequestError);
    expect(error).toMatchObject({ message: 'Audit log request failed', status: 200 });
  });

  it('does not count a text answer', async () => {
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(MAX_JSON_ANSWER_BYTES + 1)));
    expect(await client.getChangelogMarkdown()).toHaveLength(MAX_JSON_ANSWER_BYTES + 1);
  });

  describe('a file download is the file its details describe', () => {
    const SIZE = 3 * MIB;
    const bytes = Uint8Array.from({ length: SIZE }, (_, index) => index % 251);
    const download = (response: Response, etag = 'abc') => {
      fetchMock.mockResolvedValueOnce(response);
      return client.downloadObject('files', { key: 'a', size: SIZE, etag });
    };

    it.each<[string, Record<string, string>]>([
      ['no ETag', {}],
      ['the quoted ETag', { ETag: '"abc"' }],
      ['one a proxy marked weak', { ETag: 'W/"abc"' }],
    ])('returns every byte, in order, with %s', async (_name, headers) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, 5));
          controller.enqueue(bytes.slice(5));
          controller.close();
        },
      });
      const read = await download(new Response(body, { headers }));
      // Compared as one value: an array of 3 MiB is slow to compare
      expect(Buffer.from(read).equals(Buffer.from(bytes))).toBe(true);
    });

    it('stops reading a longer one', async () => {
      const { response, state } = answerOf(20 * MIB);
      expect(await failureOf(download(response))).toMatchObject(mismatch(200));
      expect(state.cancelled).toBe(true);
      expect(state.sent).toBeLessThan(6 * MIB);
    });

    it.each([
      ['a shorter one', () => new Response(bytes.slice(1)), 200],
      ['another ETag', () => new Response(bytes, { headers: { ETag: '"def"' } }), 200],
      ['a part (206)', () => new Response(bytes, { status: 206 }), 206],
      ['no content (204)', () => new Response(null, { status: 204 }), 204],
    ])('refuses %s', async (_name, answer, status) => {
      expect(await failureOf(download(answer()))).toMatchObject(mismatch(status));
    });

    it('returns an empty file as no bytes', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null));
      const body = await client.downloadObject('files', { key: 'a', size: 0, etag: 'e' });
      expect(body.byteLength).toBe(0);
    });
  });

  it('reads text split inside a character, and a byte-order mark', async () => {
    const bytes = new TextEncoder().encode('\ufeff{"success":true,"data":"Zoë 🌸"}');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(body));
    expect(await client.getObjectMeta('files', 'a')).toBe('Zoë 🌸');
  });

  it.each<[string, () => Response]>([
    ['is empty', () => new Response(null)],
    ['is cut short', () => new Response('{"succ')],
    [
      'breaks off',
      () =>
        new Response(
          new ReadableStream({ pull: controller => controller.error(new Error('reset')) }),
        ),
    ],
  ])('an answer that %s keeps its error', async (_label, answer) => {
    fetchMock.mockResolvedValueOnce(answer());
    const error = await failureOf(client.listRoutes('example.com'));
    expect(error).toMatchObject({ message: expect.stringMatching(/^Failed to parse response/) });
  });
});
