/**
 * Shared types for the Bifrost MCP server and other API clients
 *
 * These types mirror the main Worker types but are decoupled from
 * Cloudflare-specific bindings for use in API clients such as the MCP server.
 */

import type { GalleryGroup, GalleryKind, RouteGalleryFields } from './gallery.js';
import type { PreviewMode, RoutePreviewFields } from './link-preview.js';

// =============================================================================
// R2 Bucket Configuration
// =============================================================================

/**
 * Available R2 buckets for file serving
 * Matches bucket_name values in wrangler.toml
 */
export const R2_BUCKETS = [
  'files',
  'assets',
  'files-user1',
  'files-user2',
  'files-user3',
  'files-user4',
  'files-user5',
  'files-user6',
] as const;

export type R2BucketName = (typeof R2_BUCKETS)[number];

/**
 * Check if a string is a valid R2 bucket name
 */
export function isValidR2Bucket(bucket: string): bucket is R2BucketName {
  return R2_BUCKETS.includes(bucket as R2BucketName);
}

// =============================================================================
// Own-entry table reads
// =============================================================================

/**
 * The entry `table` holds under `key` as its OWN property, else `undefined`.
 * A lookup table is a plain object, so a plain `table[key]` with a name such
 * as `constructor`, `__proto__`, `toString` or `hasOwnProperty` reads back an
 * inherited function or `Object.prototype` instead of "no entry", and the
 * code that follows serves it, iterates it or calls it. A table read with a
 * name that arrives at run time (a request, a stored record, a file name, a
 * parsed document) goes through this helper, never a plain index;
 * `scripts/check-name-keyed-reads.mjs` holds the list of such tables.
 */
export function ownEntry<V>(
  table: Readonly<Partial<Record<string, V>>>,
  key: string,
): V | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

// =============================================================================
// Cloudflare zones and R2 custom domains (operator configuration)
// =============================================================================

/**
 * Cloudflare zone IDs for domains managed in this account (moved here from
 * the Worker's `src/types.ts` in v1.48.0, which re-exports it). Used by the
 * Zone Cache Purge API to invalidate CDN cache globally, and by the link
 * preview to pick the custom domain in the request host's zone.
 */
export const CLOUDFLARE_ZONE_IDS: Record<string, string> = {
  // Configure with your zone IDs. Find them in Cloudflare Dashboard > Domain > Overview.
  // Example: 'example.com': 'your-zone-id-here',
};

/** A configured zone by own key only: a host such as `constructor` names no zone. */
function zoneOf(name: string): string | undefined {
  return ownEntry(CLOUDFLARE_ZONE_IDS, name);
}

/**
 * Get the Cloudflare zone ID for a given domain.
 * Walks up from subdomain to parent domain (e.g., links.example.com → example.com).
 * Returns undefined for domains not in the CF account.
 */
export function getZoneIdForDomain(domain: string): string | undefined {
  const exact = zoneOf(domain);
  if (exact) return exact;
  const parts = domain.split('.');
  for (let i = 1; i < parts.length - 1; i++) {
    const parent = zoneOf(parts.slice(i).join('.'));
    if (parent) return parent;
  }
  return undefined;
}

/**
 * R2 bucket custom domain mapping: bucket name to its Cloudflare R2 custom
 * domain(s). Ships EMPTY. Moved here from the Worker's `src/types.ts` in
 * v1.48.0 (the Worker re-exports this same object), so the link-preview rules
 * in this package read it too:
 *
 * - the Zone Cache Purge API purges these URLs for an object;
 * - a route's link-preview image must be in a bucket listed here with at
 *   least one domain (`previewImageBuckets()` in `link-preview.ts`), so the
 *   image has a public address outside the Worker. With the map empty, no
 *   preview image can be set: link previews stay text-only cards.
 *
 * The link-preview rules read the map when they run, never once at load, so
 * an entry takes effect wherever this package is used.
 */
export const R2_BUCKET_CUSTOM_DOMAINS: Record<string, string[]> = {
  // Configure with your R2 custom domain URLs.
  // Example: files: ['files.example.com'],
};

/**
 * Encode an R2 key as a URL path, applying encodeURIComponent to each segment.
 * Preserves `/` as path separators while encoding special characters in each segment.
 * e.g., "docs/Q1 Report (2025).pdf" → "docs/Q1%20Report%20(2025).pdf"
 */
export function encodeR2KeyAsPath(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}

// =============================================================================
// Domain Configuration
// =============================================================================

/**
 * Supported domains for the edge router
 */
export const SUPPORTED_DOMAINS = [
  'example.com',
  'links.example.com',
  'bifrost.example.com',
  'secondary.example.net',
  'user1.example.com',
  'user2.example.com',
  'user3.example.com',
  'user4.example.com',
  'user5.example.com',
] as const;

export type SupportedDomain = (typeof SUPPORTED_DOMAINS)[number];

/** The supported domains as one comma-separated list — the ONE spelling every description and error uses. */
export const SUPPORTED_DOMAINS_LIST = SUPPORTED_DOMAINS.join(', ');

/**
 * Check if a domain is supported
 */
export function isSupportedDomain(domain: string): domain is SupportedDomain {
  return SUPPORTED_DOMAINS.includes(domain as SupportedDomain);
}

// =============================================================================
// Route Types
// =============================================================================

/**
 * Route types supported by the router
 */
export type RouteType = 'redirect' | 'proxy' | 'r2';

/**
 * HTTP redirect status codes
 */
export type RedirectStatusCode = 301 | 302 | 307 | 308;

/**
 * Whether `value` is a redirect status code a route write accepts (v1.38.0).
 * One definition for the Worker (a stored code no write accepts answers 302)
 * and the dashboard (such a code is shown as stored, marked unsupported).
 */
export function isRedirectStatusCode(value: unknown): value is RedirectStatusCode {
  return value === 301 || value === 302 || value === 307 || value === 308;
}

/**
 * Route configuration as stored in KV and returned by API (v1.48.0: with the
 * optional link-preview fields)
 */
export interface Route extends RoutePreviewFields, RouteGalleryFields {
  /** Only in the answer to a change: its gallery entry follows later. */
  galleryNote?: string;

  /** Path pattern (e.g., "/github", "/blog/*") */
  path: string;

  /** Route handler type */
  type: RouteType;

  /** Target URL (redirect/proxy) or R2 object key */
  target: string;

  /** HTTP status code for redirects (default: 302) */
  statusCode?: RedirectStatusCode;

  /** Preserve query params on redirect (default: true) */
  preserveQuery?: boolean;

  /** Preserve path for wildcard routes (default: false) */
  preservePath?: boolean;

  /** Cache-Control header for proxied/R2 content */
  cacheControl?: string;

  /** Override Host header for proxy requests (e.g., "example.com" when proxying to cdn.webflow.com) */
  hostHeader?: string;

  /** Force browser to download instead of display inline (R2 only, default: false) */
  forceDownload?: boolean;

  /** R2 bucket name for file serving (R2 only, default: "files") */
  bucket?: R2BucketName;

  /** Enable/disable route without deleting (default: true) */
  enabled?: boolean;

  /** Creation timestamp (Unix milliseconds — `Date.now()`) */
  createdAt: number;

  /** Last update timestamp (Unix milliseconds — `Date.now()`) */
  updatedAt: number;
}

/** The gallery fields a write may send; '' clears a text. */
export interface GalleryInputFields {
  showInGallery?: boolean | undefined;
  galleryTitle?: string | undefined;
  galleryDescription?: string | undefined;
  galleryGroup?: GalleryGroup | '' | undefined;
  galleryKind?: GalleryKind | '' | undefined;
  galleryFeatured?: boolean | undefined;
}

/**
 * Input for creating a new route
 */
export interface CreateRouteInput extends GalleryInputFields {
  path: string;
  type: RouteType;
  target: string;
  statusCode?: RedirectStatusCode | undefined;
  preserveQuery?: boolean | undefined;
  preservePath?: boolean | undefined;
  cacheControl?: string | undefined;
  hostHeader?: string | undefined;
  forceDownload?: boolean | undefined;
  bucket?: R2BucketName | undefined;
  enabled?: boolean | undefined;
  /** Link-preview fields (v1.48.0); the image's pixel size is read by the Worker. */
  previewMode?: '' | PreviewMode | undefined;
  previewTitle?: string | undefined;
  previewDescription?: string | undefined;
  previewImageBucket?: string | undefined;
  previewImageKey?: string | undefined;
  previewVideoWidth?: number | undefined;
  previewVideoHeight?: number | undefined;
}

/**
 * Input for updating an existing route (path cannot be changed)
 */
export interface UpdateRouteInput extends GalleryInputFields {
  type?: RouteType | undefined;
  target?: string | undefined;
  statusCode?: RedirectStatusCode | undefined;
  preserveQuery?: boolean | undefined;
  preservePath?: boolean | undefined;
  cacheControl?: string | undefined;
  hostHeader?: string | undefined;
  forceDownload?: boolean | undefined;
  bucket?: R2BucketName | undefined;
  enabled?: boolean | undefined;
  /**
   * Link-preview fields (v1.48.0): an empty title clears every preview field,
   * an empty description, image bucket or key clears that part, and null
   * clears a video size.
   */
  /** `none`: no card; '' goes back to an automatic one, where the operator turned it on */
  previewMode?: '' | PreviewMode | undefined;
  previewTitle?: string | undefined;
  previewDescription?: string | undefined;
  previewImageBucket?: string | undefined;
  previewImageKey?: string | undefined;
  previewVideoWidth?: number | null | undefined;
  previewVideoHeight?: number | null | undefined;
}

/**
 * A route `GET /api/routes/by-target` answers (v1.48.0): one that uses the
 * object, as the file it serves (`usage: 'file'`) or as its link-preview
 * image (`usage: 'preview-image'`). `previewImage: true` marks every route
 * that shows the object as its link-preview image, also one that serves it.
 * Each is named by the domain and path of its KV key.
 */
export type RouteByTarget = Route & {
  domain: string;
  usage: 'file' | 'preview-image';
  previewImage?: true;
};

// =============================================================================
// Analytics Types
// =============================================================================

/**
 * Link click record from analytics database
 */
export interface LinkClick {
  id: number;
  domain: string;
  slug: string;
  targetUrl: string;
  queryString: string | null;
  referrer: string | null;
  userAgent: string | null;
  country: string | null;
  city: string | null;
  colo: string | null;
  continent: string | null;
  httpProtocol: string | null;
  timezone: string | null;
  ipAddress: string | null;
  createdAt: number;
}

/**
 * Page view record from analytics database
 */
export interface PageView {
  id: number;
  domain: string;
  path: string;
  queryString: string | null;
  referrer: string | null;
  userAgent: string | null;
  country: string | null;
  city: string | null;
  colo: string | null;
  continent: string | null;
  httpProtocol: string | null;
  timezone: string | null;
  ipAddress: string | null;
  createdAt: number;
}

/**
 * Top item with count (used in summaries)
 */
export interface TopItem {
  name: string;
  count: number;
  extra?: string;
}

/** Domain-aware redirect leaderboard row. */
export interface TopClick {
  domain: string;
  path: string;
  sourceUrl: string;
  targetUrl: string;
  count: number;
  previousCount: number;
  share: number;
  deltaPercent: number | null;
  /** @deprecated Use `path`. */
  name: string;
  /** @deprecated Use `targetUrl`. */
  extra: string;
}

/** Domain-aware reverse-proxy leaderboard row. */
export interface TopProxy {
  domain: string;
  path: string;
  sourceUrl: string;
  targetUrl: string;
  count: number;
  previousCount: number;
  share: number;
  deltaPercent: number | null;
}

/** Domain-aware service-backed HTML page leaderboard row. */
export interface TopPage {
  domain: string;
  path: string;
  sourceUrl: string;
  count: number;
  previousCount: number;
  share: number;
  deltaPercent: number | null;
  /** @deprecated Use `path`. */
  name: string;
}

export interface TopDomain {
  domain: string;
  count: number;
  share: number;
}

/**
 * Time series data point
 */
export interface TimeSeriesPoint {
  date: string;
  count: number;
}

/**
 * Analytics summary response from /api/analytics/summary
 */
export interface AnalyticsSummary {
  period: string;
  domain: string;
  clicks: {
    total: number;
    previousTotal: number;
    deltaPercent: number | null;
    uniqueUrls: number;
    uniqueSlugs: number;
  };
  views: {
    total: number;
    previousTotal: number;
    deltaPercent: number | null;
    uniqueUrls: number;
    uniquePaths: number;
  };
  downloads: {
    total: number;
    previousTotal: number;
    deltaPercent: number | null;
    totalBytes: number;
    cacheHitRate: number | null;
  };
  proxy: {
    total: number;
    previousTotal: number;
    deltaPercent: number | null;
    errorCount: number;
    errorRate: number | null;
  };
  overview: {
    recordedEvents: number;
    previousRecordedEvents: number;
    deltaPercent: number | null;
    activeDomains: number;
    uniqueUrls: number;
  };
  filters: {
    days: number;
    country: string | null;
    search: string | null;
    includeMonitoring: boolean;
  };
  monitoring: {
    included: boolean;
    classifier: 'cloudflare-healthchecks';
    rows: { clicks: number; views: number; downloads: number; proxy: number; total: number };
  };
  coverage: {
    status: 'partial';
    cutoverAt: number | null;
    note: string;
    unifiedTraffic: {
      mode: 'off' | 'shadow';
      enabled: boolean;
      retentionDays: number | null;
      recordedRequests: number;
      reconciled: false;
      includedInHeadline: false;
    };
    streams: { clicks: string; views: string; downloads: string; proxy: string };
  };
  topClicks: TopClick[];
  topProxies: TopProxy[];
  topPages: TopPage[];
  topDomains: TopDomain[];
  topCountries: TopItem[];
  topReferrers: TopItem[];
  clicksByDay: TimeSeriesPoint[];
  viewsByDay: TimeSeriesPoint[];
  activityByDay: Array<{
    date: string;
    clicks: number;
    views: number;
    downloads: number;
    proxy: number;
    total: number;
  }>;
  recentClicks: Array<{
    domain: string;
    slug: string;
    path: string;
    sourceUrl: string;
    target: string;
    targetUrl: string;
    country: string | null;
    createdAt: number;
  }>;
  recentViews: Array<{
    domain: string;
    path: string;
    sourceUrl: string;
    country: string | null;
    createdAt: number;
  }>;
  recentActivity: Array<{
    eventId: string;
    type: 'click' | 'view' | 'download' | 'proxy';
    domain: string;
    path: string;
    sourceUrl: string;
    targetUrl: string | null;
    country: string | null;
    createdAt: number;
  }>;
  insights: Array<{
    id: string;
    severity: 'info' | 'positive' | 'warning';
    title: string;
    description: string;
    href: string | null;
  }>;
}

/**
 * Slug-specific statistics
 */
export interface SlugStats {
  slug: string;
  totalClicks: number;
  target: string | null;
  clicksByDay: TimeSeriesPoint[];
  topCountries: TopItem[];
  topReferrers: TopItem[];
}

/**
 * Pagination metadata
 */
export interface PaginationMeta {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  includeMonitoring?: boolean;
}

/**
 * Paginated response wrapper
 */
export interface PaginatedResponse<T> {
  items: T[];
  meta: PaginationMeta;
}

// =============================================================================
// API Response Types
// =============================================================================

/**
 * Standard API response wrapper
 */
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  details?: unknown;
}

/**
 * API response with pagination
 */
export interface PaginatedApiResponse<T> {
  success: boolean;
  data?: T[];
  meta?: PaginationMeta;
  error?: string;
}

// =============================================================================
// Query Options
// =============================================================================

/**
 * Options for analytics queries
 */
export interface AnalyticsQueryOptions {
  /** Filter by domain */
  domain?: string | undefined;
  /** Time range in days (default: 30, max: 365) */
  days?: number | undefined;
  /** Results per page (default: 100, max: 1000) */
  limit?: number | undefined;
  /** Pagination offset */
  offset?: number | undefined;
  /** Filter clicks by slug */
  slug?: string | undefined;
  /** Filter views by path */
  path?: string | undefined;
  /** Filter by country code (2-letter ISO) */
  country?: string | undefined;
  /** Search domain, path, target, and referrer fields. */
  search?: string | undefined;
  /** Include Cloudflare Health Checks rows (excluded by default). */
  includeMonitoring?: boolean | undefined;
}

// =============================================================================
// R2 Storage Types (for Storage API)
// =============================================================================

/**
 * All R2 buckets including read-only backup bucket
 */
export const ALL_R2_BUCKETS = [...R2_BUCKETS, 'bifrost-backups'] as const;
export type AllR2BucketName = (typeof ALL_R2_BUCKETS)[number];

/**
 * Read-only buckets (no write operations allowed)
 */
export const READ_ONLY_BUCKETS: readonly AllR2BucketName[] = ['bifrost-backups'];

/**
 * R2 object metadata
 */
export interface R2ObjectInfo {
  key: string;
  size: number;
  etag: string;
  uploaded: string;
  httpMetadata?:
    | {
        contentType?: string | undefined;
        cacheControl?: string | undefined;
        contentDisposition?: string | undefined;
        contentLanguage?: string | undefined;
        contentEncoding?: string | undefined;
      }
    | undefined;
  customMetadata?: Record<string, string> | undefined;

  /**
   * The object's R2 version: new with every write of the object, also
   * of the same bytes. A replacement, a metadata update and a delete take it
   * back as `expectedVersion`. Absent only in an older Worker's answer.
   */
  version?: string | undefined;

  /**
   * Free-text comment / note for this file, stored in the D1 `file_comments`
   * sidecar keyed by (bucket, key). Present only when a comment exists.
   */
  comment?: string;

  /** Actor identifier that last edited the comment (or null). */
  commentUpdatedBy?: string | null;

  /** Unix timestamp (seconds) of the last comment edit. */
  commentUpdatedAt?: number;

  /**
   * `true` when the comment could not be read: there may be one, so an
   * edit must not start from an empty field.
   */
  commentUnreadable?: true;

  /**
   * Only in the answer to an upload, rename or move: the file was
   * written, but its note was not, or may be wrong. A whole sentence for the
   * reader; it holds the text of a note that was not saved.
   */
  noteWarning?: string;
}

/**
 * Result of PUT /api/storage/:bucket/comment/:key (v1.30.0) — the file-comment sidecar UPSERT. `comment: null`
 * means the note was cleared.
 */
export interface R2CommentUpdateResult {
  bucket: string;
  key: string;
  comment: string | null;
  commentUpdatedBy: string | null;
  commentUpdatedAt: number | null;
}

/**
 * Most direct entries (folders and files) one offset-mode storage listing
 * materialises: the R2 per-call ceiling, so the listing is one `bucket.list`.
 * A folder with more entries reports `meta.totalIsExact: false`.
 */
export const STORAGE_LIST_MATERIALISE_CAP = 1000;

/**
 * R2 list response
 */
export interface R2ListResponse {
  objects: R2ObjectInfo[];
  truncated: boolean;
  cursor?: string;
  delimitedPrefixes: string[];
  /**
   * Offset-pagination metadata — present when listed in offset mode (no cursor).
   * Lets the dashboard reuse the shared PaginationControls. Absent in cursor mode.
   */
  meta?: {
    total: number;
    count: number;
    offset: number;
    limit: number;
    hasMore: boolean;
    /**
     * False when the folder holds more direct entries than the materialise
     * cap: `total` is then a floor and `hasMore` covers only the materialised
     * entries. Optional so a response from an older server still reads.
     */
    totalIsExact?: boolean;
  };
  /**
   * Offset mode only: the folder has more direct entries than the materialise
   * cap, so `meta.total` is a floor (first N) rather than the exact count.
   */
  capped?: boolean;
}

/**
 * R2 buckets response
 */
export interface R2BucketsResponse {
  buckets: Array<{
    name: AllR2BucketName;
    access: 'read-write' | 'read-only';
  }>;
}

/**
 * R2 upload response
 */
export interface R2UploadResponse extends R2ObjectInfo {
  routeCreated?: boolean;
  routeError?: string;
}

/**
 * R2 list objects query params
 */
export interface R2ListObjectsParams {
  prefix?: string | undefined;
  cursor?: string | undefined;
  /** Offset-mode pagination; mutually exclusive with cursor. */
  offset?: number | undefined;
  limit?: number | undefined;
  delimiter?: string | undefined;
}

/**
 * R2 update metadata params
 */
export interface R2UpdateMetadataParams {
  contentType?: string | undefined;
  cacheControl?: string | undefined;
  contentDisposition?: string | undefined;
}
