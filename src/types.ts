import {
  encodeR2KeyAsPath,
  getZoneIdForDomain,
  ownEntry,
  R2_BUCKET_CUSTOM_DOMAINS,
  type RouteGalleryFields,
  type RoutePreviewFields,
} from '@bifrost/shared';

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

/**
 * Mapping from bucket names to Worker binding names
 */
export const BUCKET_BINDINGS = {
  files: 'FILES_BUCKET',
  assets: 'ASSETS_BUCKET',
  'files-user1': 'FILES_USER1_BUCKET',
  'files-user2': 'FILES_USER2_BUCKET',
  'files-user3': 'FILES_USER3_BUCKET',
  'files-user4': 'FILES_USER4_BUCKET',
  'files-user5': 'FILES_USER5_BUCKET',
  'files-user6': 'FILES_USER6_BUCKET',
} as const satisfies Record<R2BucketName, string>;

export type BucketBindingName = (typeof BUCKET_BINDINGS)[R2BucketName];

export const ALL_BUCKET_BINDINGS = {
  ...BUCKET_BINDINGS,
  'bifrost-backups': 'BACKUP_BUCKET',
} as const;

// =============================================================================
// Supported Domains
// =============================================================================

/**
 * Supported domains for the edge router
 * Routes for these domains are stored in the unified ROUTES KV namespace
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

/**
 * Check if a domain is supported
 */
export function isValidDomain(domain: string): domain is SupportedDomain {
  return SUPPORTED_DOMAINS.includes(domain as SupportedDomain);
}

// =============================================================================
// Cloudflare Zone Configuration (for Zone Cache Purge API)
// =============================================================================

// The zone IDs, the R2 custom-domain map and the key encoder live in
// `@bifrost/shared` (`shared/src/types.ts`, v1.48.0), so the link-preview
// rules there read the same map. Re-exported here: the Worker and its tests
// import them from this module, and it is the same object (an operator edits
// the map in `shared/src/types.ts`).
export {
  CLOUDFLARE_ZONE_IDS,
  encodeR2KeyAsPath,
  getZoneIdForDomain,
  R2_BUCKET_CUSTOM_DOMAINS,
} from '@bifrost/shared';

/**
 * Get all custom domain URLs + zone IDs that need cache purging for an R2 object.
 * Returns URLs like https://files.example.com/path/to/file.png with their zone IDs.
 * Skips domains without a known zone ID.
 */
export function getR2CustomDomainUrls(
  bucket: string,
  key: string,
): { url: string; zoneId: string }[] {
  // Own keys only: a stored bucket name such as `constructor` names no domains
  const domains = ownEntry(R2_BUCKET_CUSTOM_DOMAINS, bucket);
  if (!domains) return [];
  const encodedPath = encodeR2KeyAsPath(key);
  const results: { url: string; zoneId: string }[] = [];
  for (const domain of domains) {
    const zoneId = getZoneIdForDomain(domain);
    if (zoneId) {
      results.push({ url: `https://${domain}/${encodedPath}`, zoneId });
    }
  }
  return results;
}

/**
 * Cloudflare Worker bindings for the edge router
 */
export type Bindings = {
  /** RFC 9116 security contact address served at /.well-known/security.txt. */
  SECURITY_CONTACT_EMAIL?: string;

  // Environment variables
  ENVIRONMENT: 'development' | 'production';
  VERSION: string;

  // Admin API domain (e.g., "bifrost.example.com")
  // The admin API is only accessible from this domain
  ADMIN_API_DOMAIN?: string;

  /**
   * R2 object-key normalization mode (v1.27.0). `'sanitize'` → new keys
   * (upload/rename/move targets) are normalized to lowercase-kebab server-side;
   * anything else (incl. unset) → no normalization. Existing objects + read/
   * delete/metadata paths are never normalized. Dashboard normalizes its own
   * keys client-side regardless; this flag governs programmatic callers.
   */
  R2_KEY_NORMALIZE?: string;

  // Unified KV namespace for all routes (key format: {domain}:{path})
  ROUTES: KVNamespace;

  // D1 database for analytics
  DB: D1Database;

  /** Privacy-bounded unified request stream: dormant unless exactly `shadow` (documented values: `off`, `shadow`). */
  UNIFIED_TRAFFIC_MODE?: string;
  /** Explicit timezone-bearing RFC3339 activation point. */
  UNIFIED_TRAFFIC_CUTOVER_AT?: string;
  /** Positive whole-day retention for unified rows. */
  UNIFIED_TRAFFIC_RETENTION_DAYS?: string;

  // R2 copy size limit for rename/metadata operations (in MB, default: 100)
  R2_COPY_SIZE_LIMIT_MB?: string;

  // Admin API key (set as secret)
  ADMIN_API_KEY?: string;

  // R2 buckets for file serving
  FILES_BUCKET?: R2Bucket;
  ASSETS_BUCKET?: R2Bucket;
  FILES_USER1_BUCKET?: R2Bucket;
  FILES_USER2_BUCKET?: R2Bucket;
  FILES_USER3_BUCKET?: R2Bucket;
  FILES_USER4_BUCKET?: R2Bucket;
  FILES_USER5_BUCKET?: R2Bucket;
  FILES_USER6_BUCKET?: R2Bucket;

  // R2 bucket for automated backups (KV routes)
  BACKUP_BUCKET?: R2Bucket;

  // R2 bucket for feedback artifacts (screenshots + capture bundles, v1.26.0)
  // Isolated — NOT in R2_BUCKETS / ALL_BUCKET_BINDINGS; reachable only via the
  // scoped feedback-attachment endpoint.
  FEEDBACK_BUCKET?: R2Bucket;

  // Cloudflare API token for Zone Cache Purge (optional, graceful degradation without it)
  CLOUDFLARE_API_TOKEN?: string;

  /**
   * Feature flag for the R2 event-notification audit consumer (v1.28.0).
   * "on" — queue messages are correlated/recorded into audit_logs.
   * Anything else — the consumer acks and discards (90s rollback; the R2
   * notification rules can stay attached).
   */
  R2_EVENT_AUDIT?: string;

  /**
   * Feature flag for the Cloudflare account audit-log poller (v1.28.0).
   * "on" — the *\/30 cron polls /accounts/{id}/audit_logs and records
   * R2-scoped control-plane changes as source='cf_audit' rows.
   * Anything else — the cron no-ops. Requires CF_AUDIT_API_TOKEN + CF_ACCOUNT_ID.
   */
  CF_AUDIT_POLL?: string;

  /**
   * Dedicated CF API token for the audit-log poller (secret), a user token with
   * Account → Account Settings: Read and nothing else: Cloudflare has no
   * permission for the audit log alone (README "Layer 2"). Deliberately separate
   * from CLOUDFLARE_API_TOKEN (cache-purge scope) for independent rotation.
   */
  CF_AUDIT_API_TOKEN?: string;

  /** Cloudflare account id for the audit-log poller (identifier, not a secret) */
  CF_ACCOUNT_ID?: string;

  /**
   * The bot token (`xoxb-…`, scope `chat:write`) that Slack notices are sent
   * with (optional secret). Alone it switches nothing on: each notice has a
   * channel of its own below. Sent in a header only, so it is in no address a
   * trace records (src/utils/slack-message.ts).
   */
  SLACK_BOT_TOKEN?: string;

  /**
   * Slack channel id for backup alerts and the notice of a large database
   * (optional: `wrangler secret put BACKUP_ALERT_SLACK_CHANNEL`). Unset, the
   * nightly backup sends no alert, runs no extra health check and logs nothing
   * about it (README "Optional: Backup failure alerts").
   */
  BACKUP_ALERT_SLACK_CHANNEL?: string;

  /**
   * Slack channel id for a notice on each new feedback submission (optional:
   * `wrangler secret put FEEDBACK_SLACK_CHANNEL`). Unset or empty, nothing is
   * sent and nothing logged. The notice carries the short id, type and priority
   * only (README "Optional: Feedback Slack notice").
   */
  FEEDBACK_SLACK_CHANNEL?: string;

  // Service Bindings for Worker-to-Worker calls
  EXAMPLE_SITE?: Fetcher;
};

/**
 * Service binding names for domain fallback
 */
export type ServiceBindingName = 'EXAMPLE_SITE';

/**
 * Domain to Service Binding fallback mapping
 * When no KV route matches, forward to the service binding
 */
export const DOMAIN_SERVICE_FALLBACK: Record<string, ServiceBindingName> = {
  'example.com': 'EXAMPLE_SITE',
};

/**
 * Get service binding for fallback (if configured)
 */
export function getServiceFallback(env: Bindings, hostname: string): Fetcher | undefined {
  // Own entries only: the hostname is the request's (or a previewed URL's), and
  // a name such as `constructor` is no configured domain
  const binding = ownEntry(DOMAIN_SERVICE_FALLBACK, hostname);
  if (!binding) return undefined;
  return env[binding];
}

/**
 * Hono app type with bindings
 */
export type AppEnv = {
  Bindings: Bindings;
  Variables: {
    unifiedEventType?:
      | 'redirect'
      | 'r2'
      | 'proxy'
      | 'service'
      | 'not_found'
      | 'sensitive_denied'
      | 'system';
    /**
     * R2 key actually served by `handleR2`, set before the edge-cache lookup so
     * the `file_downloads` recorder attributes a cache HIT to the real object
     * rather than falling back to `route.target`.
     */
    servedR2Key?: string;
    /**
     * The platform whose link-preview fetcher was answered with the preview
     * document instead of the file (v1.48.0), set by `handleR2`. The
     * catch-all records no file download for such a response, and the
     * unified traffic row is classed `automation`.
     */
    linkPreviewPlatform?: string;
    /**
     * The one film a signed media address lets the storage download serve
     * (v1.49.0), set by the media-address check in `src/routes/admin.ts` once
     * the address has verified. The download then serves only that bucket,
     * key and R2 version.
     */
    mediaGrant?: MediaGrant;
  };
};

/** What a verified media address allows: one object at one R2 version (v1.49.0). */
export interface MediaGrant {
  bucket: string;
  key: string;
  version: string;
}

/**
 * Route types supported by the router
 */
export type RouteType = 'redirect' | 'proxy' | 'r2';

/**
 * HTTP redirect status codes
 */
export type RedirectStatusCode = 301 | 302 | 307 | 308;

/**
 * Base route configuration fields
 */
interface BaseRouteConfig {
  /** Path pattern (e.g., "/github", "/blog/*") */
  path: string;

  /** Enable/disable route without deleting (default: true) */
  enabled?: boolean;

  /** Creation timestamp (Unix milliseconds — `Date.now()`) */
  createdAt: number;

  /** Last update timestamp (Unix milliseconds — `Date.now()`) */
  updatedAt: number;
}

/**
 * Redirect route configuration
 */
export interface RedirectRouteConfig extends BaseRouteConfig {
  type: 'redirect';
  /** Target URL to redirect to */
  target: string;
  /** HTTP status code for redirects (default: 302) */
  statusCode?: RedirectStatusCode;
  /** Preserve query params on redirect (default: true) */
  preserveQuery?: boolean;
  /** Preserve path for wildcard routes (default: false) */
  preservePath?: boolean;
}

/**
 * Proxy route configuration
 */
export interface ProxyRouteConfig extends BaseRouteConfig {
  type: 'proxy';
  /** Target URL to proxy to */
  target: string;
  /** Cache-Control header for proxied content */
  cacheControl?: string;
  /** Override Host header for proxy requests (e.g., "example.com" when proxying to cdn.webflow.com) */
  hostHeader?: string;
}

/**
 * R2 route configuration
 */
export interface R2RouteConfig extends BaseRouteConfig, RoutePreviewFields {
  type: 'r2';
  /** R2 object key */
  target: string;
  /** R2 bucket name (default: "files") */
  bucket?: R2BucketName;
  /** Cache-Control header for R2 content */
  cacheControl?: string;
  /** Force browser to download instead of display inline (default: false) */
  forceDownload?: boolean;
}

/**
 * Discriminated union of all route configurations
 * Use this for type-safe route handling
 */
export type TypedRouteConfig = RedirectRouteConfig | ProxyRouteConfig | R2RouteConfig;

/**
 * Route configuration stored in KV
 * Union type for backwards compatibility
 */
export interface KVRouteConfig extends RoutePreviewFields, RouteGalleryFields {
  /** Path pattern (e.g., "/github", "/blog/*") */
  path: string;

  /** Route handler type */
  type: RouteType;

  /** Target URL (redirect/proxy) or R2 object key */
  target: string;

  /** HTTP status code for redirects (default: 302) */
  statusCode?: RedirectStatusCode | undefined;

  /** Preserve query params on redirect (default: true) */
  preserveQuery?: boolean | undefined;

  /** Preserve path for wildcard routes (default: false) */
  preservePath?: boolean | undefined;

  /** Cache-Control header for proxied/R2 content */
  cacheControl?: string | undefined;

  /** Override Host header for proxy requests (e.g., "example.com" when proxying to cdn.webflow.com) */
  hostHeader?: string | undefined;

  /** Force browser to download instead of display inline (R2 only, default: false) */
  forceDownload?: boolean | undefined;

  /** R2 bucket name for file serving (R2 only, default: "files") */
  bucket?: R2BucketName | undefined;

  /** Enable/disable route without deleting (default: true) */
  enabled?: boolean | undefined;

  /** Creation timestamp (Unix milliseconds — `Date.now()`) */
  createdAt: number;

  /** Last update timestamp (Unix milliseconds — `Date.now()`) */
  updatedAt: number;
}

/**
 * Type guard for redirect routes
 */
export function isRedirectRoute(
  route: KVRouteConfig,
): route is KVRouteConfig & { type: 'redirect' } {
  return route.type === 'redirect';
}

/**
 * Type guard for proxy routes
 */
export function isProxyRoute(route: KVRouteConfig): route is KVRouteConfig & { type: 'proxy' } {
  return route.type === 'proxy';
}

/**
 * Type guard for R2 routes
 */
export function isR2Route(route: KVRouteConfig): route is KVRouteConfig & { type: 'r2' } {
  return route.type === 'r2';
}

/**
 * Route metadata stored in KV
 */
export interface RoutesMetadata {
  /** Schema version for migrations */
  version: string;

  /** Last update timestamp (Unix milliseconds — `Date.now()`) */
  updatedAt: number;

  /** Total route count */
  count: number;
}

/**
 * API response types
 */
export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
}
