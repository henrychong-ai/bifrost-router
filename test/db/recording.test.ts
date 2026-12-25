import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  AuditLogData,
  FileDownloadData,
  LinkClickData,
  PageViewData,
  ProxyRequestData,
} from '../../src/db/analytics';
import {
  recordAuditLog,
  recordClick,
  recordFileDownload,
  recordPageView,
  recordProxyRequest,
  recordUnifiedTrafficEvent,
} from '../../src/db/analytics';

/**
 * SQL helper to create all analytics tables.
 * Column definitions match the Drizzle schema in src/db/schema.ts.
 */
async function createTables(db: D1Database) {
  await db
    .prepare(`
    CREATE TABLE IF NOT EXISTS link_clicks (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      domain TEXT NOT NULL,
      slug TEXT NOT NULL,
      target_url TEXT NOT NULL,
      query_string TEXT,
      referrer TEXT,
      user_agent TEXT,
      country TEXT,
      city TEXT,
      colo TEXT,
      continent TEXT,
      http_protocol TEXT,
      timezone TEXT,
      ip_address TEXT,
      created_at INTEGER DEFAULT (unixepoch()) NOT NULL
    )
  `)
    .run();

  await db
    .prepare(`
    CREATE TABLE IF NOT EXISTS page_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      domain TEXT NOT NULL,
      path TEXT NOT NULL,
      query_string TEXT,
      referrer TEXT,
      user_agent TEXT,
      country TEXT,
      city TEXT,
      colo TEXT,
      continent TEXT,
      http_protocol TEXT,
      timezone TEXT,
      ip_address TEXT,
      created_at INTEGER DEFAULT (unixepoch()) NOT NULL
    )
  `)
    .run();

  await db
    .prepare(`
    CREATE TABLE IF NOT EXISTS file_downloads (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      domain TEXT NOT NULL,
      path TEXT NOT NULL,
      r2_key TEXT NOT NULL,
      content_type TEXT,
      file_size INTEGER,
      query_string TEXT,
      referrer TEXT,
      user_agent TEXT,
      country TEXT,
      city TEXT,
      colo TEXT,
      continent TEXT,
      timezone TEXT,
      http_protocol TEXT,
      ip_address TEXT,
      cache_status TEXT,
      created_at INTEGER DEFAULT (unixepoch()) NOT NULL
    )
  `)
    .run();

  await db
    .prepare(`
    CREATE TABLE IF NOT EXISTS proxy_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      domain TEXT NOT NULL,
      path TEXT NOT NULL,
      target_url TEXT NOT NULL,
      response_status INTEGER,
      content_type TEXT,
      content_length INTEGER,
      query_string TEXT,
      referrer TEXT,
      user_agent TEXT,
      country TEXT,
      city TEXT,
      colo TEXT,
      continent TEXT,
      timezone TEXT,
      http_protocol TEXT,
      ip_address TEXT,
      created_at INTEGER DEFAULT (unixepoch()) NOT NULL
    )
  `)
    .run();

  await db
    .prepare(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      domain TEXT NOT NULL,
      action TEXT NOT NULL,
      actor_login TEXT,
      actor_name TEXT,
      path TEXT,
      details TEXT,
      ip_address TEXT,
      source TEXT NOT NULL DEFAULT 'bifrost',
      created_at INTEGER DEFAULT (unixepoch()) NOT NULL
    )
  `)
    .run();
}

/** Every text of a request, each made by `text`. */
const requestTexts = (text: (label: string) => string) => ({
  queryString: text('q'),
  referrer: text('r'),
  userAgent: text('u'),
  country: text('c'),
  city: text('t'),
  colo: text('o'),
  continent: text('n'),
  httpProtocol: text('h'),
  timezone: text('z'),
  ipAddress: text('i'),
});

/** Record one row in each table and read the texts of the four back. */
async function recordAll(text: (label: string) => string) {
  const tables = ['link_clicks', 'page_views', 'file_downloads', 'proxy_requests'] as const;
  for (const table of tables) await env.DB.prepare(`DELETE FROM ${table}`).run();
  const request = { domain: text('d'), ...requestTexts(text) };
  await recordClick(env.DB, { ...request, slug: text('s'), targetUrl: text('g') });
  await recordPageView(env.DB, { ...request, path: text('p') });
  await recordFileDownload(env.DB, {
    ...request,
    path: text('p'),
    r2Key: text('k'),
    contentType: text('y'),
  });
  await recordProxyRequest(env.DB, {
    ...request,
    path: text('p'),
    targetUrl: text('g'),
    contentType: text('y'),
  });
  const rows = await Promise.all(
    tables.map(table => env.DB.prepare(`SELECT * FROM ${table}`).first<Record<string, unknown>>()),
  );
  return rows.map(row =>
    Object.entries(row ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

describe('recording functions', () => {
  beforeAll(async () => {
    await createTables(env.DB);
  });

  // ---------------------------------------------------------------------------
  // recordClick
  // ---------------------------------------------------------------------------
  describe('recordClick', () => {
    it('inserts a row with minimal required fields', async () => {
      const data: LinkClickData = {
        domain: 'links.example.com',
        slug: '/minimal',
        targetUrl: 'https://example.com',
      };

      await recordClick(env.DB, data);

      const result = await env.DB.prepare('SELECT * FROM link_clicks WHERE slug = ?')
        .bind('/minimal')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('links.example.com');
      expect(row['slug']).toBe('/minimal');
      expect(row['target_url']).toBe('https://example.com');
      expect(row['query_string']).toBeNull();
      expect(row['referrer']).toBeNull();
      expect(row['user_agent']).toBeNull();
      expect(row['country']).toBeNull();
      expect(row['city']).toBeNull();
      expect(row['colo']).toBeNull();
      expect(row['continent']).toBeNull();
      expect(row['http_protocol']).toBeNull();
      expect(row['timezone']).toBeNull();
      expect(row['ip_address']).toBeNull();
      expect(row['created_at']).toBeTypeOf('number');
    });

    it('inserts a row with all optional fields populated', async () => {
      const data: LinkClickData = {
        domain: 'links.example.com',
        slug: '/full-click',
        targetUrl: 'https://github.com/example-user',
        queryString: '?utm_source=twitter',
        referrer: 'https://twitter.com',
        userAgent: 'Mozilla/5.0',
        country: 'SG',
        city: 'Singapore',
        colo: 'SIN',
        continent: 'AS',
        httpProtocol: 'HTTP/2',
        timezone: 'Asia/Singapore',
        ipAddress: '1.2.3.4',
      };

      await recordClick(env.DB, data);

      const result = await env.DB.prepare('SELECT * FROM link_clicks WHERE slug = ?')
        .bind('/full-click')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('links.example.com');
      expect(row['slug']).toBe('/full-click');
      expect(row['target_url']).toBe('https://github.com/example-user');
      expect(row['query_string']).toBe('?utm_source=twitter');
      expect(row['referrer']).toBe('https://twitter.com');
      expect(row['user_agent']).toBe('Mozilla/5.0');
      expect(row['country']).toBe('SG');
      expect(row['city']).toBe('Singapore');
      expect(row['colo']).toBe('SIN');
      expect(row['continent']).toBe('AS');
      expect(row['http_protocol']).toBe('HTTP/2');
      expect(row['timezone']).toBe('Asia/Singapore');
      expect(row['ip_address']).toBe('1.2.3.4');
    });

    it('does not throw on database error (swallows errors)', async () => {
      // Pass an object that would cause the recording to fail internally
      // by using an invalid DB (cast to satisfy TS)
      const fakeDb = {
        prepare: () => {
          throw new Error('DB unavailable');
        },
      } as unknown as D1Database;

      // Should not throw -- errors are swallowed
      await expect(
        recordClick(fakeDb, {
          domain: 'links.example.com',
          slug: '/err',
          targetUrl: 'https://example.com',
        }),
      ).resolves.toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // recordPageView
  // ---------------------------------------------------------------------------
  describe('recordPageView', () => {
    it('inserts a row with minimal required fields', async () => {
      const data: PageViewData = {
        domain: 'example.com',
        path: '/about',
      };

      await recordPageView(env.DB, data);

      const result = await env.DB.prepare('SELECT * FROM page_views WHERE path = ?')
        .bind('/about')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('example.com');
      expect(row['path']).toBe('/about');
      expect(row['query_string']).toBeNull();
      expect(row['referrer']).toBeNull();
      expect(row['user_agent']).toBeNull();
      expect(row['country']).toBeNull();
      expect(row['created_at']).toBeTypeOf('number');
    });

    it('inserts a row with all optional fields populated', async () => {
      const data: PageViewData = {
        domain: 'example.com',
        path: '/full-view',
        queryString: '?page=2',
        referrer: 'https://google.com',
        userAgent: 'Chrome/120',
        country: 'MY',
        city: 'Kuala Lumpur',
        colo: 'KUL',
        continent: 'AS',
        httpProtocol: 'HTTP/3',
        timezone: 'Asia/Kuala_Lumpur',
        ipAddress: '10.0.0.1',
      };

      await recordPageView(env.DB, data);

      const result = await env.DB.prepare('SELECT * FROM page_views WHERE path = ?')
        .bind('/full-view')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('example.com');
      expect(row['path']).toBe('/full-view');
      expect(row['query_string']).toBe('?page=2');
      expect(row['referrer']).toBe('https://google.com');
      expect(row['user_agent']).toBe('Chrome/120');
      expect(row['country']).toBe('MY');
      expect(row['city']).toBe('Kuala Lumpur');
      expect(row['colo']).toBe('KUL');
      expect(row['continent']).toBe('AS');
      expect(row['http_protocol']).toBe('HTTP/3');
      expect(row['timezone']).toBe('Asia/Kuala_Lumpur');
      expect(row['ip_address']).toBe('10.0.0.1');
    });

    it('does not throw on database error (swallows errors)', async () => {
      const fakeDb = {
        prepare: () => {
          throw new Error('DB unavailable');
        },
      } as unknown as D1Database;

      await expect(
        recordPageView(fakeDb, { domain: 'example.com', path: '/err' }),
      ).resolves.toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // recordFileDownload
  // ---------------------------------------------------------------------------
  describe('recordFileDownload', () => {
    it('inserts a row with minimal required fields', async () => {
      const data: FileDownloadData = {
        domain: 'example.com',
        path: '/files/doc.pdf',
        r2Key: 'documents/doc.pdf',
      };

      await recordFileDownload(env.DB, data);

      const result = await env.DB.prepare('SELECT * FROM file_downloads WHERE r2_key = ?')
        .bind('documents/doc.pdf')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('example.com');
      expect(row['path']).toBe('/files/doc.pdf');
      expect(row['r2_key']).toBe('documents/doc.pdf');
      expect(row['content_type']).toBeNull();
      expect(row['file_size']).toBeNull();
      expect(row['cache_status']).toBeNull();
      expect(row['query_string']).toBeNull();
      expect(row['referrer']).toBeNull();
      expect(row['created_at']).toBeTypeOf('number');
    });

    it('inserts a row with all optional fields populated', async () => {
      const data: FileDownloadData = {
        domain: 'example.com',
        path: '/files/full-doc.pdf',
        r2Key: 'documents/full-doc.pdf',
        contentType: 'application/pdf',
        fileSize: 1048576,
        cacheStatus: 'HIT',
        queryString: '?v=2',
        referrer: 'https://example.com/docs',
        userAgent: 'Safari/17',
        country: 'US',
        city: 'New York',
        colo: 'EWR',
        continent: 'NA',
        httpProtocol: 'HTTP/2',
        timezone: 'America/New_York',
        ipAddress: '192.168.1.1',
      };

      await recordFileDownload(env.DB, data);

      const result = await env.DB.prepare('SELECT * FROM file_downloads WHERE r2_key = ?')
        .bind('documents/full-doc.pdf')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('example.com');
      expect(row['path']).toBe('/files/full-doc.pdf');
      expect(row['r2_key']).toBe('documents/full-doc.pdf');
      expect(row['content_type']).toBe('application/pdf');
      expect(row['file_size']).toBe(1048576);
      expect(row['cache_status']).toBe('HIT');
      expect(row['query_string']).toBe('?v=2');
      expect(row['referrer']).toBe('https://example.com/docs');
      expect(row['user_agent']).toBe('Safari/17');
      expect(row['country']).toBe('US');
      expect(row['city']).toBe('New York');
      expect(row['colo']).toBe('EWR');
      expect(row['continent']).toBe('NA');
      expect(row['http_protocol']).toBe('HTTP/2');
      expect(row['timezone']).toBe('America/New_York');
      expect(row['ip_address']).toBe('192.168.1.1');
    });

    it('does not throw on database error (swallows errors)', async () => {
      const fakeDb = {
        prepare: () => {
          throw new Error('DB unavailable');
        },
      } as unknown as D1Database;

      await expect(
        recordFileDownload(fakeDb, {
          domain: 'example.com',
          path: '/err',
          r2Key: 'err',
        }),
      ).resolves.toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // recordProxyRequest
  // ---------------------------------------------------------------------------
  describe('recordProxyRequest', () => {
    it('inserts a row with minimal required fields', async () => {
      const data: ProxyRequestData = {
        domain: 'example.com',
        path: '/api/data',
        targetUrl: 'https://api.example.com/api/data',
      };

      await recordProxyRequest(env.DB, data);

      const result = await env.DB.prepare('SELECT * FROM proxy_requests WHERE path = ?')
        .bind('/api/data')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('example.com');
      expect(row['path']).toBe('/api/data');
      expect(row['target_url']).toBe('https://api.example.com/api/data');
      expect(row['response_status']).toBeNull();
      expect(row['content_type']).toBeNull();
      expect(row['content_length']).toBeNull();
      expect(row['query_string']).toBeNull();
      expect(row['referrer']).toBeNull();
      expect(row['created_at']).toBeTypeOf('number');
    });

    it('inserts a row with all optional fields populated', async () => {
      const data: ProxyRequestData = {
        domain: 'example.com',
        path: '/api/full-proxy',
        targetUrl: 'https://api.example.com/api/full-proxy',
        responseStatus: 200,
        contentType: 'application/json',
        contentLength: 4096,
        queryString: '?format=json',
        referrer: 'https://example.com',
        userAgent: 'Axios/1.6',
        country: 'JP',
        city: 'Tokyo',
        colo: 'NRT',
        continent: 'AS',
        httpProtocol: 'HTTP/2',
        timezone: 'Asia/Tokyo',
        ipAddress: '203.0.113.42',
      };

      await recordProxyRequest(env.DB, data);

      const result = await env.DB.prepare('SELECT * FROM proxy_requests WHERE path = ?')
        .bind('/api/full-proxy')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('example.com');
      expect(row['path']).toBe('/api/full-proxy');
      expect(row['target_url']).toBe('https://api.example.com/api/full-proxy');
      expect(row['response_status']).toBe(200);
      expect(row['content_type']).toBe('application/json');
      expect(row['content_length']).toBe(4096);
      expect(row['query_string']).toBe('?format=json');
      expect(row['referrer']).toBe('https://example.com');
      expect(row['user_agent']).toBe('Axios/1.6');
      expect(row['country']).toBe('JP');
      expect(row['city']).toBe('Tokyo');
      expect(row['colo']).toBe('NRT');
      expect(row['continent']).toBe('AS');
      expect(row['http_protocol']).toBe('HTTP/2');
      expect(row['timezone']).toBe('Asia/Tokyo');
      expect(row['ip_address']).toBe('203.0.113.42');
    });

    it('does not throw on database error (swallows errors)', async () => {
      const fakeDb = {
        prepare: () => {
          throw new Error('DB unavailable');
        },
      } as unknown as D1Database;

      await expect(
        recordProxyRequest(fakeDb, {
          domain: 'example.com',
          path: '/err',
          targetUrl: 'https://example.com',
        }),
      ).resolves.toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // recordAuditLog
  // ---------------------------------------------------------------------------
  describe('recordAuditLog', () => {
    it('inserts a row with minimal required fields', async () => {
      const data: AuditLogData = {
        domain: 'example.com',
        action: 'create',
      };

      await recordAuditLog(env.DB, data);

      const result = await env.DB.prepare(
        "SELECT * FROM audit_logs WHERE domain = ? AND action = 'create'",
      )
        .bind('example.com')
        .all();

      expect(result.results.length).toBeGreaterThanOrEqual(1);
      const row = result.results[0];
      expect(row['domain']).toBe('example.com');
      expect(row['action']).toBe('create');
      expect(row['actor_login']).toBeNull();
      expect(row['actor_name']).toBeNull();
      expect(row['path']).toBeNull();
      expect(row['details']).toBeNull();
      expect(row['ip_address']).toBeNull();
      expect(row['created_at']).toBeTypeOf('number');
    });

    it('inserts a row with all optional fields populated', async () => {
      const data: AuditLogData = {
        domain: 'example.com',
        action: 'update',
        actorLogin: 'admin@example.com',
        actorName: 'Example Admin',
        path: '/linkedin',
        details: JSON.stringify({ before: { target: 'old' }, after: { target: 'new' } }),
        ipAddress: '10.0.0.5',
      };

      await recordAuditLog(env.DB, data);

      const result = await env.DB.prepare(
        "SELECT * FROM audit_logs WHERE action = 'update' AND actor_login = ?",
      )
        .bind('admin@example.com')
        .all();

      expect(result.results.length).toBe(1);
      const row = result.results[0];
      expect(row['domain']).toBe('example.com');
      expect(row['action']).toBe('update');
      expect(row['actor_login']).toBe('admin@example.com');
      expect(row['actor_name']).toBe('Example Admin');
      expect(row['path']).toBe('/linkedin');
      expect(row['details']).toBe(
        JSON.stringify({ before: { target: 'old' }, after: { target: 'new' } }),
      );
      expect(row['ip_address']).toBe('10.0.0.5');
    });

    it('records all audit action types', async () => {
      const actions = [
        'delete',
        'toggle',
        'seed',
        'migrate',
        'r2_upload',
        'r2_delete',
        'r2_rename',
        'r2_metadata_update',
      ] as const;

      for (const action of actions) {
        await recordAuditLog(env.DB, {
          domain: 'example.com',
          action,
          actorLogin: 'test-runner',
          path: `/action-test-${action}`,
        });
      }

      for (const action of actions) {
        const result = await env.DB.prepare('SELECT * FROM audit_logs WHERE path = ?')
          .bind(`/action-test-${action}`)
          .all();

        expect(result.results.length).toBe(1);
        expect(result.results[0]['action']).toBe(action);
      }
    });

    it('does not throw on database error (swallows errors)', async () => {
      const fakeDb = {
        prepare: () => {
          throw new Error('DB unavailable');
        },
      } as unknown as D1Database;

      await expect(
        recordAuditLog(fakeDb, {
          domain: 'example.com',
          action: 'create',
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe('no text above a limit in the per-feature tables', () => {
    const REQUEST_LIMITS = {
      query_string: 2048,
      referrer: 1024,
      user_agent: 512,
      country: 255,
      city: 255,
      colo: 255,
      continent: 255,
      http_protocol: 255,
      timezone: 255,
      ip_address: 64,
    };
    const request = { domain: 253, ...REQUEST_LIMITS };
    /**
     * Every free-text column of the four tables, in the order of recordAll, with its
     * limit. `cache_status` is none: it holds only HIT or MISS.
     */
    const LIMITS = [
      { ...request, slug: 1024, target_url: 8192 },
      { ...request, path: 1024 },
      { ...request, path: 1024, r2_key: 1024, content_type: 255 },
      { ...request, path: 1024, target_url: 8192, content_type: 255 },
    ];

    it('cuts every text column of a hostile request', async () => {
      const lengths = (await recordAll(label => label.repeat(16_000))).map(row =>
        Object.fromEntries(row.map(([column, text]) => [column, text.length])),
      );
      expect(lengths).toEqual(LIMITS);
    });

    it('never cuts through a character', async () => {
      // One unit, then characters of two: an even limit falls inside one of them
      const texts = (await recordAll(() => `x${'\u{1F600}'.repeat(8_000)}`)).flat();
      expect(texts.filter(([, text]) => !text.isWellFormed() || text.includes('\uFFFD'))).toEqual(
        [],
      );
      expect(
        new Set(texts.filter(([name]) => name === 'user_agent').map(([, text]) => text)),
      ).toEqual(new Set([`x${'\u{1F600}'.repeat(255)}`]));
    });

    it.each(['Zürich \u{1F600}', ''])('stores an ordinary value as it came: %j', async text => {
      // Column by column: one that became null is missing here
      const stored = (await recordAll(() => text)).map(row => Object.fromEntries(row));
      expect(stored).toEqual(
        LIMITS.map(columns => Object.fromEntries(Object.keys(columns).map(name => [name, text]))),
      );
    });

    it('cuts the path and the host of a traffic event', async () => {
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS unified_traffic_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL, path TEXT NOT NULL,
          event_type TEXT NOT NULL, outcome TEXT NOT NULL, response_status INTEGER NOT NULL,
          response_bytes INTEGER, cache_status TEXT, country TEXT, traffic_class TEXT NOT NULL,
          latency_ms INTEGER NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch())
        )`).run();
      await recordUnifiedTrafficEvent(env.DB, {
        domain: 'd'.repeat(16_000),
        path: `/${'p'.repeat(16_000)}`,
        eventType: 'not_found',
        outcome: 'client_error',
        responseStatus: 404,
        trafficClass: 'unknown',
        latencyMs: 1,
      });
      expect(
        await env.DB.prepare(
          'SELECT length(domain) AS domain, length(path) AS path FROM unified_traffic_events',
        ).first(),
      ).toEqual({ domain: 253, path: 1024 });
    });

    it('stores values that just fit, and none as null', async () => {
      const agent = 'a'.repeat(512);
      await recordClick(env.DB, {
        domain: 'limits.example',
        slug: `/${'s'.repeat(1023)}`,
        targetUrl: `https://example.com/${'t'.repeat(8192 - 20)}`,
        userAgent: agent,
      });
      expect(
        await env.DB.prepare(
          "SELECT user_agent, length(slug) AS slug, length(target_url) AS target, referrer FROM link_clicks WHERE domain = 'limits.example'",
        ).first(),
      ).toEqual({ user_agent: agent, slug: 1024, target: 8192, referrer: null });
    });
  });
});
