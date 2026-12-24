import {
  ExistingRoutePathSchema,
  galleryInputShape,
  MAX_ROUTE_KEY_BYTES,
  NewRoutePathSchema,
  previewCreateVideoShape,
  previewInputShape,
  previewModeShape,
  previewUpdateVideoShape,
  RouteCacheControlSchema,
  RouteHostHeaderSchema,
  RouteTargetSchema,
} from '@bifrost/shared';
import { z } from 'zod';
import { R2_BUCKETS } from '../types';

/**
 * KV key format for unified namespace
 *
 * Key format: {domain}:{path}
 * Example: example.com:/linkedin
 *
 * Colon separator chosen because:
 * - Colon is not valid in domain names (reserved for port)
 * - Path always starts with /, making format unambiguous
 * - Easy to parse: key.split(':') gives [domain, path]
 */

/**
 * Build a KV key for a route
 * @param domain - The domain (e.g., "example.com")
 * @param path - The route path (e.g., "/linkedin")
 */
export function routeKey(domain: string, path: string): string {
  return `${domain}:${path}`;
}

const utf8 = new TextEncoder();

/**
 * Whether `key` is within KV's 512-byte key limit (v1.37.2). KV refuses a
 * longer key on read as well as on write, so a lookup must not ask for one: no
 * route can be stored there. A key of at most 170 UTF-16 units always fits (a
 * unit is at most three UTF-8 bytes), so the common case encodes nothing.
 */
export function fitsKvKey(key: string): boolean {
  return (
    key.length * 3 <= MAX_ROUTE_KEY_BYTES || utf8.encode(key).byteLength <= MAX_ROUTE_KEY_BYTES
  );
}

/**
 * Whether `key` is shaped like a route key, `{domain}:/{path}` with a dotted
 * host name as the domain (v1.38.0). The namespace also holds `qr:` records
 * and, when the optional rate limiter is used, `ratelimit:` entries (client
 * IP addresses); a listing checks this BEFORE reading or logging a key, so
 * none of them is ever read or logged as a route.
 */
export function isRouteKey(key: string): boolean {
  const colon = key.indexOf(':');
  if (colon <= 0 || key[colon + 1] !== '/') return false;
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(key.slice(0, colon));
}

/**
 * Parse a KV key into domain and path
 * @param key - The KV key (e.g., "example.com:/linkedin")
 * @returns [domain, path] tuple
 */
export function parseRouteKey(key: string): [string, string] {
  const colonIndex = key.indexOf(':');
  if (colonIndex === -1) {
    throw new Error(`Invalid route key format: ${key}`);
  }
  const domain = key.substring(0, colonIndex);
  const path = key.substring(colonIndex + 1);
  return [domain, path];
}

/**
 * Build a prefix for listing all routes for a domain
 * @param domain - The domain to get routes for
 */
export function domainPrefix(domain: string): string {
  return `${domain}:`;
}

/**
 * Zod schema for route configuration validation
 */
export const RouteConfigSchema = z.object({
  // A stored path has to round-trip: `normalizePath()` strips `?`/`#` BEFORE
  // decoding, so `/p%3Fx` would be listed back in a form that normalises to a
  // DIFFERENT route. The target refuses control characters because the URL
  // parser strips tab/LF/CR from anywhere in a URL, which would let
  // `to<TAB>ken=LIVE` scan clean and then serve `?token=LIVE`. A path a
  // create or seed introduces is well-formed Unicode too (NewRoutePathSchema);
  // an update names an existing route, so UpdateRouteSchema keeps the rules it
  // was stored under.
  path: NewRoutePathSchema.describe('URL path pattern (e.g., "/github", "/blog/*")'),

  type: z.enum(['redirect', 'proxy', 'r2']).describe('Route handler type'),

  target: RouteTargetSchema.describe('Target URL or R2 object key'),

  statusCode: z
    .union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)])
    .optional()
    .describe('HTTP redirect status code'),

  preserveQuery: z.boolean().optional().default(true).describe('Preserve query params on redirect'),

  preservePath: z.boolean().optional().default(false).describe('Preserve path for wildcard routes'),

  cacheControl: RouteCacheControlSchema.optional().describe('Cache-Control header value'),

  hostHeader: RouteHostHeaderSchema.optional().describe('Override Host header for proxy requests'),

  forceDownload: z
    .boolean()
    .optional()
    .default(false)
    .describe('Force browser to download instead of display inline (R2 only)'),

  bucket: z
    .enum(R2_BUCKETS)
    .optional()
    .describe('R2 bucket for file serving (R2 only, default: "files")'),

  enabled: z.boolean().optional().default(true).describe('Enable/disable route'),

  // Link-preview fields (v1.48.0): bounded raw text, an image bucket with a
  // custom domain, a video size; the image's pixel size is never accepted
  // (the Worker reads it from the image). Sanitised and checked against the
  // preview rules by the write paths (`normalizeNewPreview`, `previewRuleError`)
  ...previewModeShape,
  ...previewInputShape,
  ...previewCreateVideoShape,

  // Link-gallery fields: the shared input shape
  ...galleryInputShape,
});

/**
 * Zod schema for creating a new route (no timestamps)
 */
export const CreateRouteSchema = RouteConfigSchema;

/**
 * Zod schema for updating a route (all fields optional except path)
 *
 * ⚠️ `.partial()` makes a field optional but KEEPS its `.default()`, so the
 * four create fields that carry one would be filled in on every update that
 * left them out — and `updateRoute` spreads the parsed object over the stored
 * record. A one-field edit would re-enable a disabled route and reset the other
 * three to their create defaults. They are therefore re-declared here as plain
 * optionals: absent stays absent, and the stored value is kept. A new field
 * with a create default needs the same entry (pinned by the "fills in nothing"
 * test in `test/kv/schema.test.ts`).
 */
export const UpdateRouteSchema = RouteConfigSchema.partial()
  .extend({
    preserveQuery: z.boolean().optional().describe('Preserve query params on redirect'),
    preservePath: z.boolean().optional().describe('Preserve path for wildcard routes'),
    forceDownload: z
      .boolean()
      .optional()
      .describe('Force browser to download instead of display inline (R2 only)'),
    enabled: z.boolean().optional().describe('Enable/disable route'),
    // An update clears a video size with `null` (v1.48.0)
    ...previewUpdateVideoShape,
    // The route being updated EXISTS: migrate checks its new path with
    // NewRoutePathSchema before it merges the patch under that path
    path: ExistingRoutePathSchema.describe('URL path pattern starting with /'),
  })
  .required({
    path: true,
  });

/**
 * Request body of `POST /api/routes/transfer`.
 *
 * ⚠️ It gates TYPES only, on purpose. The handler keeps its own emptiness,
 * leading-slash, route-path and supported-domain checks, each with its own
 * message, so none of them is repeated here.
 *
 * `acknowledgeCredentialTarget` is deliberately NOT declared: the handler reads
 * it off the RAW body, where anything other than a literal `true` already means
 * "not acknowledged". Declaring it as a boolean would start refusing requests
 * that are accepted today.
 */
export const TransferRouteRequestSchema = z.object({
  path: z.string(),
  fromDomain: z.string(),
  toDomain: z.string(),
});

/**
 * Inferred types from Zod schemas
 */
export type CreateRouteInput = z.infer<typeof CreateRouteSchema>;
export type UpdateRouteInput = z.infer<typeof UpdateRouteSchema>;

/**
 * Current schema version for migrations
 */
export const SCHEMA_VERSION = '2.0.0';

// =============================================================================
// QR code keys (v1.30.0)
// =============================================================================

/**
 * Namespace prefix separating QR records from route keys in the shared KV
 * namespace. Route keys are `{domain}:{path}` and domains never contain ':',
 * so `qr:`-prefixed keys cannot collide with any route key — but full-namespace
 * scanners (getAllRoutesAllDomains, backups) must be aware of them.
 */
export const QR_KV_NAMESPACE = 'qr:';

/**
 * Build a KV key for a QR code record
 * @param domain - The domain the QR belongs to (e.g., "links.example.com")
 * @param id - The QR id (generated 12-char hex or user slug)
 */
export function qrKey(domain: string, id: string): string {
  return `${QR_KV_NAMESPACE}${domain}:${id}`;
}

/**
 * Parse a QR KV key into domain and id
 * @param key - The KV key (e.g., "qr:links.example.com:office-wifi")
 * @returns [domain, id] tuple
 */
export function parseQRKey(key: string): [string, string] {
  if (!key.startsWith(QR_KV_NAMESPACE)) {
    throw new Error(`Invalid QR key format: ${key}`);
  }
  const rest = key.substring(QR_KV_NAMESPACE.length);
  const colonIndex = rest.indexOf(':');
  if (colonIndex === -1) {
    throw new Error(`Invalid QR key format: ${key}`);
  }
  return [rest.substring(0, colonIndex), rest.substring(colonIndex + 1)];
}

/**
 * Build a prefix for listing all QR codes for a domain
 */
export function qrDomainPrefix(domain: string): string {
  return `${QR_KV_NAMESPACE}${domain}:`;
}
