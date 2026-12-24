import { env } from 'cloudflare:test';

/** The tables, indexes and rows of the analytics counting test and benchmark. */
export const LEGACY_ROWS_PER_STREAM = 400;
export const UNIFIED_ROWS = 600;

/** What the dashboard asks for by default, on the seeded data. */
export const SUMMARY_OPTIONS = {
  domain: 'example.com',
  days: 30,
  unifiedTrafficEnabled: true,
  unifiedTrafficMode: 'shadow' as const,
  unifiedTrafficCutoverAt: 1,
  unifiedTrafficRetentionDays: 30,
};

export async function createSchema(): Promise<void> {
  const statements = [
    `CREATE TABLE link_clicks (id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL,
      slug TEXT NOT NULL, target_url TEXT NOT NULL, query_string TEXT, referrer TEXT,
      user_agent TEXT, country TEXT, city TEXT, colo TEXT, continent TEXT,
      http_protocol TEXT, timezone TEXT, ip_address TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE page_views (id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL,
      path TEXT NOT NULL, query_string TEXT, referrer TEXT, user_agent TEXT, country TEXT,
      city TEXT, colo TEXT, continent TEXT, http_protocol TEXT, timezone TEXT,
      ip_address TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE file_downloads (id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL,
      path TEXT NOT NULL, r2_key TEXT NOT NULL, content_type TEXT, file_size INTEGER,
      query_string TEXT, referrer TEXT, user_agent TEXT, country TEXT, city TEXT, colo TEXT,
      continent TEXT, timezone TEXT, http_protocol TEXT, ip_address TEXT, cache_status TEXT,
      created_at INTEGER NOT NULL)`,
    `CREATE TABLE proxy_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL,
      path TEXT NOT NULL, target_url TEXT NOT NULL, response_status INTEGER, content_type TEXT,
      content_length INTEGER, query_string TEXT, referrer TEXT, user_agent TEXT, country TEXT,
      city TEXT, colo TEXT, continent TEXT, timezone TEXT, http_protocol TEXT, ip_address TEXT,
      created_at INTEGER NOT NULL)`,
    `CREATE TABLE unified_traffic_events (id INTEGER PRIMARY KEY AUTOINCREMENT,
      domain TEXT NOT NULL, path TEXT NOT NULL, event_type TEXT NOT NULL, outcome TEXT NOT NULL,
      response_status INTEGER NOT NULL, response_bytes INTEGER, cache_status TEXT, country TEXT,
      traffic_class TEXT NOT NULL, latency_ms INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    'CREATE INDEX idx_link_clicks_domain_created ON link_clicks(domain, created_at)',
    'CREATE INDEX idx_page_views_domain_created ON page_views(domain, created_at)',
    'CREATE INDEX idx_link_clicks_created_at ON link_clicks(created_at)',
    'CREATE INDEX idx_page_views_created_at ON page_views(created_at)',
    'CREATE INDEX idx_file_downloads_domain ON file_downloads(domain)',
    'CREATE INDEX idx_file_downloads_created_at ON file_downloads(created_at)',
    'CREATE INDEX idx_proxy_requests_domain ON proxy_requests(domain)',
    'CREATE INDEX idx_proxy_requests_created_at ON proxy_requests(created_at)',
    'CREATE INDEX idx_unified_traffic_domain_created_at ON unified_traffic_events(domain, created_at)',
    'CREATE INDEX idx_unified_traffic_created_at ON unified_traffic_events(created_at)',
  ];
  for (const statement of statements) await env.DB.prepare(statement).run();
}

async function runBatches(statements: D1PreparedStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += 100) {
    await env.DB.batch(statements.slice(offset, offset + 100));
  }
}

export async function seedDeterministicRows(): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const userAgent = 'Mozilla/5.0';
  const statements: D1PreparedStatement[] = [];

  for (let index = 0; index < LEGACY_ROWS_PER_STREAM; index += 1) {
    const domain = index % 2 === 0 ? 'example.com' : 'links.example.com';
    const path = index % 3 === 0 ? `legacy-${index % 40}` : `/legacy-${index % 40}`;
    const createdAt = now - (index % 20) * 3_600;
    statements.push(
      env.DB.prepare(
        'INSERT INTO link_clicks (domain, slug, target_url, user_agent, country, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(domain, path, `https://target.example/${index % 20}`, userAgent, 'SG', createdAt),
      env.DB.prepare(
        'INSERT INTO page_views (domain, path, user_agent, country, created_at) VALUES (?, ?, ?, ?, ?)',
      ).bind(domain, path, userAgent, 'SG', createdAt),
      env.DB.prepare(
        'INSERT INTO file_downloads (domain, path, r2_key, file_size, user_agent, country, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(domain, path, `files/${index % 40}`, 1_024 + index, userAgent, 'SG', createdAt),
      env.DB.prepare(
        'INSERT INTO proxy_requests (domain, path, target_url, response_status, user_agent, country, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        domain,
        path,
        `https://backend.example/${index % 40}`,
        index % 25 === 0 ? 503 : 200,
        userAgent,
        'SG',
        createdAt,
      ),
    );
  }

  for (let index = 0; index < UNIFIED_ROWS; index += 1) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO unified_traffic_events
          (domain, path, event_type, outcome, response_status, response_bytes,
           cache_status, country, traffic_class, latency_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        index % 2 === 0 ? 'example.com' : 'links.example.com',
        `/public-${index % 60}`,
        'service',
        'success',
        200,
        2_048,
        'HIT',
        'SG',
        index % 7 === 0 ? 'automation' : 'browser',
        index % 200,
        now - (index % 20) * 3_600,
      ),
    );
  }
  await runBatches(statements);
}
