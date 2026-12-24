import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Link clicks analytics table
 *
 * Records each redirect/link click with metadata for analytics.
 * One row per click (event log pattern).
 */
export const linkClicks = sqliteTable('link_clicks', {
  /** Auto-increment primary key */
  id: integer('id').primaryKey({ autoIncrement: true }),

  /** Domain that received the click (e.g., 'example.com') */
  domain: text('domain').notNull(),

  /** Path/slug that was clicked (e.g., '/linkedin') */
  slug: text('slug').notNull(),

  /** Target URL the user was redirected to */
  targetUrl: text('target_url').notNull(),

  /** Query string from the request (e.g., '?utm_source=twitter') */
  queryString: text('query_string'),

  /** HTTP Referer header (where user came from) */
  referrer: text('referrer'),

  /** User-Agent header */
  userAgent: text('user_agent'),

  /** Country code from Cloudflare cf.country (e.g., 'SG') */
  country: text('country'),

  /** City from Cloudflare cf.city (e.g., 'Singapore') */
  city: text('city'),

  /** Cloudflare datacenter code from cf.colo (e.g., 'SIN') */
  colo: text('colo'),

  /** Continent code from cf.continent (e.g., 'AS') */
  continent: text('continent'),

  /** HTTP protocol version from cf.httpProtocol (e.g., 'HTTP/2') */
  httpProtocol: text('http_protocol'),

  /** IANA timezone from cf.timezone (e.g., 'Asia/Singapore') */
  timezone: text('timezone'),

  /** Client IP address from CF-Connecting-IP header */
  ipAddress: text('ip_address'),

  /** Unix timestamp (seconds since epoch) */
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
});

/**
 * Page views analytics table
 *
 * Records page views for pages served through the edge router.
 * Only tracks HTML responses (not assets like JS, CSS, images).
 */
export const pageViews = sqliteTable('page_views', {
  /** Auto-increment primary key */
  id: integer('id').primaryKey({ autoIncrement: true }),

  /** Domain that received the view */
  domain: text('domain').notNull(),

  /** Path that was viewed */
  path: text('path').notNull(),

  /** Query string from the request (e.g., '?page=2') */
  queryString: text('query_string'),

  /** HTTP Referer header */
  referrer: text('referrer'),

  /** User-Agent header */
  userAgent: text('user_agent'),

  /** Country code from Cloudflare cf.country (e.g., 'SG') */
  country: text('country'),

  /** City from Cloudflare cf.city (e.g., 'Singapore') */
  city: text('city'),

  /** Cloudflare datacenter code from cf.colo (e.g., 'SIN') */
  colo: text('colo'),

  /** Continent code from cf.continent (e.g., 'AS') */
  continent: text('continent'),

  /** HTTP protocol version from cf.httpProtocol (e.g., 'HTTP/2') */
  httpProtocol: text('http_protocol'),

  /** IANA timezone from cf.timezone (e.g., 'Asia/Singapore') */
  timezone: text('timezone'),

  /** Client IP address from CF-Connecting-IP header */
  ipAddress: text('ip_address'),

  /** Unix timestamp (seconds since epoch) */
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
});

/**
 * Type for inserting a new link click
 */
export type NewLinkClick = typeof linkClicks.$inferInsert;

/**
 * Type for selecting a link click
 */
export type LinkClick = typeof linkClicks.$inferSelect;

/**
 * Type for inserting a new page view
 */
export type NewPageView = typeof pageViews.$inferInsert;

/**
 * Type for selecting a page view
 */
export type PageView = typeof pageViews.$inferSelect;

/**
 * File downloads analytics table
 *
 * Records each R2 file download with metadata for analytics.
 * Tracks R2-specific fields like content type and file size.
 */
export const fileDownloads = sqliteTable('file_downloads', {
  /** Auto-increment primary key */
  id: integer('id').primaryKey({ autoIncrement: true }),

  /** Domain that received the request (e.g., 'example.com') */
  domain: text('domain').notNull(),

  /** Path that was requested (e.g., '/wedding/reception') */
  path: text('path').notNull(),

  /** R2 object key that was served */
  r2Key: text('r2_key').notNull(),

  /** Content-Type of the served file */
  contentType: text('content_type'),

  /** File size in bytes */
  fileSize: integer('file_size'),

  /** Query string from the request */
  queryString: text('query_string'),

  /** HTTP Referer header (where user came from) */
  referrer: text('referrer'),

  /** User-Agent header */
  userAgent: text('user_agent'),

  /** Country code from Cloudflare cf.country (e.g., 'SG') */
  country: text('country'),

  /** City from Cloudflare cf.city (e.g., 'Singapore') */
  city: text('city'),

  /** Cloudflare datacenter code from cf.colo (e.g., 'SIN') */
  colo: text('colo'),

  /** Continent code from cf.continent (e.g., 'AS') */
  continent: text('continent'),

  /** IANA timezone from cf.timezone (e.g., 'Asia/Singapore') */
  timezone: text('timezone'),

  /** HTTP protocol version from cf.httpProtocol (e.g., 'HTTP/2') */
  httpProtocol: text('http_protocol'),

  /** Client IP address from CF-Connecting-IP header */
  ipAddress: text('ip_address'),

  /** Cache status (HIT/MISS) from Cloudflare Cache API */
  cacheStatus: text('cache_status'),

  /** Unix timestamp (seconds since epoch) */
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
});

/**
 * Type for inserting a new file download
 */
export type NewFileDownload = typeof fileDownloads.$inferInsert;

/**
 * Type for selecting a file download
 */
export type FileDownload = typeof fileDownloads.$inferSelect;

/**
 * Proxy requests analytics table
 *
 * Records each proxy request with metadata for analytics.
 * Tracks proxy-specific fields like target URL and response status.
 */
export const proxyRequests = sqliteTable('proxy_requests', {
  /** Auto-increment primary key */
  id: integer('id').primaryKey({ autoIncrement: true }),

  /** Domain that received the request (e.g., 'example.com') */
  domain: text('domain').notNull(),

  /** Path that was requested (e.g., '/api/data') */
  path: text('path').notNull(),

  /** Target URL being proxied to */
  targetUrl: text('target_url').notNull(),

  /** HTTP response status code from proxy target */
  responseStatus: integer('response_status'),

  /** Content-Type of the proxied response */
  contentType: text('content_type'),

  /** Content-Length of the proxied response */
  contentLength: integer('content_length'),

  /** Query string from the request */
  queryString: text('query_string'),

  /** HTTP Referer header (where user came from) */
  referrer: text('referrer'),

  /** User-Agent header */
  userAgent: text('user_agent'),

  /** Country code from Cloudflare cf.country (e.g., 'SG') */
  country: text('country'),

  /** City from Cloudflare cf.city (e.g., 'Singapore') */
  city: text('city'),

  /** Cloudflare datacenter code from cf.colo (e.g., 'SIN') */
  colo: text('colo'),

  /** Continent code from cf.continent (e.g., 'AS') */
  continent: text('continent'),

  /** IANA timezone from cf.timezone (e.g., 'Asia/Singapore') */
  timezone: text('timezone'),

  /** HTTP protocol version from cf.httpProtocol (e.g., 'HTTP/2') */
  httpProtocol: text('http_protocol'),

  /** Client IP address from CF-Connecting-IP header */
  ipAddress: text('ip_address'),

  /** Unix timestamp (seconds since epoch) */
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
});

/**
 * Type for inserting a new proxy request
 */
export type NewProxyRequest = typeof proxyRequests.$inferInsert;

/**
 * Type for selecting a proxy request
 */
export type ProxyRequest = typeof proxyRequests.$inferSelect;

/**
 * Privacy-bounded unified public-request stream (v1.32.0, migration 0011).
 * It deliberately excludes IP, User-Agent, referrer, target URL, and query.
 */
export const unifiedTrafficEvents = sqliteTable('unified_traffic_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  domain: text('domain').notNull(),
  path: text('path').notNull(),
  eventType: text('event_type').notNull(),
  outcome: text('outcome').notNull(),
  responseStatus: integer('response_status').notNull(),
  responseBytes: integer('response_bytes'),
  cacheStatus: text('cache_status'),
  country: text('country'),
  trafficClass: text('traffic_class').notNull().default('unknown'),
  latencyMs: integer('latency_ms').notNull(),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
});

export type NewUnifiedTrafficEvent = typeof unifiedTrafficEvents.$inferInsert;
export type UnifiedTrafficEvent = typeof unifiedTrafficEvents.$inferSelect;

/**
 * Audit logs table
 *
 * Records admin actions for audit trail (create, update, delete, toggle, seed).
 * Captures actor identity via Tailscale headers when available.
 */
export const auditLogs = sqliteTable('audit_logs', {
  /** Auto-increment primary key */
  id: integer('id').primaryKey({ autoIncrement: true }),

  /** Domain affected by the action (e.g., 'example.com') */
  domain: text('domain').notNull(),

  /** Action type: create, update, delete, toggle, seed */
  action: text('action').notNull(),

  /** Actor identifier from Tailscale-User-Login header, or 'api-key' */
  actorLogin: text('actor_login'),

  /** Actor display name from Tailscale-User-Name header */
  actorName: text('actor_name'),

  /** Route path affected by the action (e.g., '/linkedin') */
  path: text('path'),

  /** JSON blob with action-specific details (before/after state, etc.) */
  details: text('details'),

  /** Client IP address from CF-Connecting-IP header */
  ipAddress: text('ip_address'),

  /**
   * Which pipeline recorded the entry (v1.28.0):
   *  - 'bifrost'  — Bifrost dashboard/MCP/API write sites (default)
   *  - 'r2_event' — R2 event notification consumer (external object mutations)
   *  - 'cf_audit' — Cloudflare account audit-log poller (control-plane changes)
   */
  source: text('source').notNull().default('bifrost'),

  /** Unix timestamp (seconds since epoch) */
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
});

/**
 * Type for inserting a new audit log
 */
export type NewAuditLog = typeof auditLogs.$inferInsert;

/**
 * Type for selecting an audit log
 */
export type AuditLog = typeof auditLogs.$inferSelect;

/**
 * R2 event correlation markers (v1.28.0)
 *
 * Consumption markers for the R2 event-notification dedup: each Bifrost-sourced
 * audit row can absorb at most ONE object-create and ONE object-delete event
 * (rename/move = one of each). The PK makes the claim atomic under concurrent
 * queue batches; audit rows themselves stay immutable.
 */
export const r2EventCorrelations = sqliteTable(
  'r2_event_correlations',
  {
    /** audit_logs.id of the Bifrost-sourced row that explains the event */
    auditId: integer('audit_id').notNull(),

    /** 'create' | 'delete' — which event slot this claim consumes */
    eventKind: text('event_kind').notNull(),

    /** Event time (unix seconds) from the R2 event payload */
    eventTime: integer('event_time').notNull(),

    /** Unix timestamp (seconds since epoch) */
    createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
  },
  table => ({
    pk: primaryKey({ columns: [table.auditId, table.eventKind] }),
  }),
);

/**
 * R2 event fingerprints (v1.28.0, migration 0010) — event-level idempotency
 * for the at-least-once queue. One row per processed R2 event; a redelivery
 * hits the PK and is acked without re-processing. Pruned opportunistically by
 * the consumer (correlation window is ±120s, so rows >7 days are dead).
 */
export const r2EventSeen = sqliteTable('r2_event_seen', {
  /** Stable event fingerprint: action|bucket|key|eventTime|eTag */
  fingerprint: text('fingerprint').primaryKey(),

  /** Unix timestamp (seconds since epoch) */
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
});

/**
 * Named poll cursors (v1.28.0) — watermark state for incremental pollers
 * (cf-audit-poll). Kept in D1 rather than the ROUTES KV namespace.
 */
export const pollCursors = sqliteTable('poll_cursors', {
  /** Cursor name (e.g. 'cf-audit-poll') */
  name: text('name').primaryKey(),

  /** JSON-encoded cursor value */
  value: text('value').notNull(),

  /** Unix timestamp (seconds since epoch) */
  updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
});

/**
 * File comments table
 *
 * A free-text note per R2 file, stored in this D1 sidecar keyed by
 * (bucket, key). R2 custom metadata is copy-only and capped at 8 KB, so a
 * sidecar lets comment edits be a single UPSERT regardless of file size.
 */
export const fileComments = sqliteTable(
  'file_comments',
  {
    /** R2 bucket name (e.g., 'files') */
    bucket: text('bucket').notNull(),

    /** R2 object key the comment is attached to */
    key: text('key').notNull(),

    /** Free-text note (plain text, ≤1000 chars) */
    comment: text('comment').notNull(),

    /** Actor identifier from Tailscale-User-Login header, or null */
    updatedBy: text('updated_by'),

    /** Unix timestamp (seconds since epoch) */
    updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
  },
  table => ({
    pk: primaryKey({ columns: [table.bucket, table.key] }),
  }),
);

/**
 * Type for inserting a new file comment
 */
export type NewFileComment = typeof fileComments.$inferInsert;

/**
 * Type for selecting a file comment
 */
export type FileComment = typeof fileComments.$inferSelect;

/**
 * Feedback work-queue table (v1.26.0)
 *
 * The AI-actionable feedback brain: a structured row per submission
 * (bug / feature / question / other). Triage fields are admin-set; screenshots
 * and the capture bundle live in the `bifrost-feedback` R2 bucket, referenced by
 * key. Migration: drizzle/0009_feedback.sql (apply per environment).
 */
export const feedback = sqliteTable('feedback', {
  /** UUIDv7 primary key (time-ordered, generated by the handler). */
  id: text('id').primaryKey(),

  /** Human-quotable short id, `F-<n>`, allocated atomically from `counters`. */
  shortId: text('short_id').notNull(),

  /** Submission category: bug | feature | question | other. */
  type: text('type').notNull(),

  /**
   * Priority on the P0-P3 scale: 0 = P0 Mission-critical, 1 = P1 Urgent,
   * 2 = P2 Important, 3 = P3 Routine. NOT NULL, defaulting to 3 — the literal
   * value of `FEEDBACK_PRIORITY_DEFAULT` (@bifrost/shared), which this file
   * cannot import (it holds no cross-package imports). A new row starts at the
   * BOTTOM of the scale and triage raises it; 0 is the TOP level, so the old
   * NOT NULL DEFAULT 0 Linear scale would now read Mission-critical.
   *
   * The `.default(3)` is load-bearing on the INSERT side too: drizzle enumerates
   * every column it is given, so without it an omitted field is written as NULL
   * rather than picking up the column default. Rebuilt by migration 0012, which
   * also drops the old `severity` column — priority is the single urgency axis.
   */
  priority: integer('priority').notNull().default(3),

  /** Triage lifecycle status. */
  status: text('status').notNull().default('new'),

  /** Short title. */
  title: text('title').notNull(),

  /** Full description. */
  description: text('description').notNull(),

  /** Optional structured fields. */
  steps: text('steps'),
  expected: text('expected'),
  actual: text('actual'),

  /** JSON blob of Tier-1 environment context (url, browser, os, viewport, …). */
  contextJson: text('context_json').notNull(),

  /** JSON array of R2 keys for stored screenshots. */
  screenshotKeys: text('screenshot_keys'),

  /** R2 key of the credential-redacted console/network/breadcrumb capture bundle. */
  captureKey: text('capture_key'),

  /** Admin-set triage metadata (all free text). */
  labels: text('labels'),
  area: text('area'),
  assignee: text('assignee'),
  triageNotes: text('triage_notes'),
  linkedPr: text('linked_pr'),
  externalRef: text('external_ref'),

  /** Optional free-text submitter metadata (NOT an identity claim — single-admin model). */
  submitterEmail: text('submitter_email'),
  submitterName: text('submitter_name'),

  /** ISO-8601 timestamps. */
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  resolvedAt: text('resolved_at'),
});

/**
 * Type for inserting a new feedback row
 */
export type NewFeedback = typeof feedback.$inferInsert;

/**
 * Type for selecting a feedback row
 */
export type FeedbackRow = typeof feedback.$inferSelect;

/**
 * Counters table (v1.26.0)
 *
 * Generic atomic sequence allocator. The `feedback` row holds the next `F-<n>`
 * value. D1 serialises writes, so `INSERT … ON CONFLICT DO UPDATE … RETURNING`
 * is atomic.
 */
export const counters = sqliteTable('counters', {
  /** Counter name (e.g., 'feedback'). */
  name: text('name').primaryKey(),

  /** Current value. */
  value: integer('value').notNull().default(0),
});

/**
 * Type for selecting a counter row
 */
export type Counter = typeof counters.$inferSelect;

/**
 * Recently created QR codes (v1.41.0, migration 0013)
 *
 * One row per INCARNATION of a code, `(domain, id, created_at)`: `created_at`
 * is the record's own createdAt, its identity, never compared as an ordering
 * (isolates' clocks disagree). A create inserts its row and never touches an
 * existing one; a delete sets `deleted` on its incarnation's row, inserting it
 * when the create's write has not landed yet. `noted_at` is the writer's clock
 * at the row's first write, used only for the listing window and the prune.
 * `listQRs` merges a live row's id only for the incarnation KV serves
 * (`src/db/qr-recent.ts`). Index `idx_qr_recent_domain_noted` on
 * `(domain, noted_at)` serves the windowed read and the bounded prune.
 */
export const qrRecent = sqliteTable(
  'qr_recent',
  {
    /** The code's domain */
    domain: text('domain').notNull(),

    /** The code's id */
    id: text('id').notNull(),

    /** The incarnation: the record's own createdAt, Unix MILLISECONDS (identity, not an order) */
    createdAt: integer('created_at').notNull(),

    /** 1 once this incarnation was deleted */
    deleted: integer('deleted').notNull().default(0),

    /** The writer's clock at the row's first write, ms: the window and the prune only */
    notedAt: integer('noted_at').notNull(),
  },
  table => ({
    pk: primaryKey({ columns: [table.domain, table.id, table.createdAt] }),
    // Declared to match drizzle/0013, which creates it
    domainNoted: index('idx_qr_recent_domain_noted').on(table.domain, table.notedAt),
  }),
);

/**
 * The links on (or taken off) a domain's gallery page (migration 0014). Derived from the routes in KV and holding public text only; a row
 * with `listed` 0 is a tombstone that keeps the removal's `version`. The index
 * its listed rows are read by is in the migration.
 */
export const galleryLinks = sqliteTable(
  'gallery_links',
  {
    domain: text('domain').notNull(),
    path: text('path').notNull(),
    listed: integer('listed', { mode: 'boolean' }).notNull().default(false),
    /** Marked, but the full page has no room for it yet: not listed. */
    waiting: integer('waiting', { mode: 'boolean' }).notNull().default(false),
    title: text('title').notNull().default(''),
    description: text('description'),
    /** One of GALLERY_GROUPS; read as text and checked when the page is drawn. */
    linkGroup: text('link_group').notNull().default('other'),
    /** One of GALLERY_KINDS; likewise. */
    kind: text('kind').notNull().default('page'),
    featured: integer('featured', { mode: 'boolean' }).notNull().default(false),
    /** Unix milliseconds of the save this row reflects: the newer save wins. */
    version: integer('version').notNull(),
  },
  table => [primaryKey({ columns: [table.domain, table.path] })],
);

/** The gallery switches of a domain; no row means everything is off. */
export const gallerySettings = sqliteTable('gallery_settings', {
  domain: text('domain').notNull().primaryKey(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  indexable: integer('indexable', { mode: 'boolean' }).notNull().default(false),
  updatedAt: integer('updated_at').notNull(),
  updatedBy: text('updated_by'),
});
