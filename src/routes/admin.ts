import {
  canonicalJson,
  ExistingRoutePathSchema,
  GALLERY_ERRORS,
  type InvalidRouteRow,
  isAutomaticPictureKey,
  isGalleryDomain,
  isStoredWildcardTooDeep,
  isWildcardRoutePath,
  MAX_WILDCARD_DEPTH,
  NewRoutePathSchema,
  previewRuleError,
  ROUTE_WRITE_MAX_BYTES,
  RoutesListQuerySchema,
  searchAndRankRoutes,
  UNKNOWN_FIELD,
  unknownFieldsText,
} from '@bifrost/shared';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { isDailyBackupScheduled } from '../backup/constants';
import { checkBackupHealth } from '../backup/health';
import { kvVerifiedArchiveStore } from '../backup/verified-archive';
import type { AuditAction } from '../db/analytics';
import { recordAuditLog } from '../db/analytics';
import { logGalleryFailure } from '../gallery/log';
import {
  afterRouteWrite,
  afterUnmarkedSeed,
  beforeRouteWrite,
  type GalleryStep,
  galleryIsFull,
  listableEntry,
} from '../gallery/store';
import { CHANGELOG_MARKDOWN } from '../generated/changelog-text';
import { redirectTargetError } from '../handlers/redirect';
import { normalizePath } from '../kv/lookup';
import { normalizeNewGallery, patchAppliesGalleryRules } from '../kv/route-gallery';
import {
  normalizeNewPreview,
  patchAppliesPreviewRules,
  withoutLostPicture,
} from '../kv/route-preview';
import {
  applyRoutePatch,
  assertRouteKeyFits,
  createRoute,
  deleteRoute,
  getRoute,
  getRouteAtExactKey,
  type IncompleteRouteMove,
  InvalidStoredRouteError,
  listAllDomainRoutes,
  lookUpR2Target,
  mergeRoutePatch,
  migrateRoute,
  type NewRouteRecord,
  presentRoute,
  ROUTE_CHANGED_DURING_EDIT_MESSAGE,
  RouteMoveRefusedError,
  type RoutePatch,
  RouteSourceChangedError,
  recoverInvalidRoute,
  routeAtKeyPath,
  type SeedResult,
  SeedWriteFailure,
  scanRoutes,
  seedRoutes,
  serializeStoredRoute,
  transferRoute,
  UnfinishedRouteMoveError,
  updateRoute,
} from '../kv/routes';
import {
  CreateRouteSchema,
  routeKey,
  SCHEMA_VERSION,
  TransferRouteRequestSchema,
  UpdateRouteSchema,
} from '../kv/schema';
import { ADMIN_API_CORS_ORIGINS, cors } from '../middleware/cors';
import { authenticateMediaAddress, hasMediaParameter } from '../middleware/media-address';
import type { AppEnv, KVRouteConfig } from '../types';
import { ALL_BUCKET_BINDINGS, isValidDomain, SUPPORTED_DOMAINS } from '../types';
import { servesAdminApi } from '../utils/admin-host';
import { isRecord } from '../utils/boundary';
import { purgeRouteUrl } from '../utils/cache';
import { CodedHTTPException } from '../utils/coded-http-exception';
import { credentialTargetParameters } from '../utils/credential-target';
import { validateApiKey } from '../utils/crypto';
import { errorName } from '../utils/error-name';
import { adminKeyFromAuthorization } from '../utils/internal-headers';
import { requestBodyGuard } from '../utils/json-body';
import {
  INVALID_FIELD,
  knownRequest,
  linkAsSent,
  readLink,
  refuseUnknownFields,
} from '../utils/known-fields';
import { ownHostResolver } from '../utils/og-own-host';
import { describeOpenGraphFailure, parseOpenGraph } from '../utils/og-parser';
import { withinTime } from '../utils/time-limit';
import { writeBodyLimit } from '../utils/write-body-limit';
import { analyticsRoutes } from './analytics';
import { schedulePictureCheck } from './automatic-pictures';
import { feedbackRoutes } from './feedback';
import { galleryRoutes } from './gallery';
import { qrRoutes } from './qr';
import {
  getActorInfo,
  getDomainFromRequest,
  getDomainOrDefaultFromRequest,
  getRequiredDomainFromRequest,
} from './request-context';
import {
  galleryFullRefusal,
  galleryRefusal,
  ignoredMarkNote,
  isMarkOfOldCopy,
  markOffNote,
  settleGallery,
} from './route-gallery';
import {
  isPreviewImageRefusal,
  PREVIEW_IMAGE_NOT_FOUND,
  patchTouchesPreviewImage,
  previewImageForWrite,
  previewImageSizeForWrite,
} from './route-preview-image';
import { storageRoutes } from './storage';

/**
 * Zone-purge one route's own URL after a mutation — r2 routes only.
 *
 * Only the r2 serve path writes to `caches.default`, so repointing, disabling,
 * deleting, or moving an r2 route left the OLD body being served from every
 * edge PoP until `max-age` expired. Redirect and proxy routes are never edge-
 * cached by Bifrost, so this is a deliberate no-op for them.
 *
 * Best-effort and non-blocking, mirroring the audit-log pattern: `waitUntil`
 * inside try/catch because `c.executionCtx` is unavailable under test. The
 * purge promise carries its own rejection handler — an unhandled rejection
 * inside `waitUntil` can abort the whole invocation, and a transient Cloudflare
 * API failure must not take the mutation's response down with it.
 */
function purgeRouteUrlIfR2(
  c: Context<AppEnv>,
  route: { type?: string } | null | undefined,
  domain: string,
  path: string,
): void {
  if (route?.type === 'r2') purgeRoutePublicUrl(c, domain, path);
}

/**
 * Zone-purge a route's public URL whatever its type (best-effort, as
 * {@link purgeRouteUrlIfR2}): for a deleted record that could not be read,
 * whose type is unknown (v1.38.0).
 */
function purgeRoutePublicUrl(c: Context<AppEnv>, domain: string, path: string): void {
  // Purge the CANONICAL path — callers may pass the raw request value
  // ('/Report/'), while the cached URL and the stored route use the normalized
  // form ('/report'). Residual: mixed-case REQUEST-URL variants are separate
  // cache keys and expire via TTL only.
  purgeStoredPathUrl(c, domain, normalizePath(path));
}

/**
 * Zone-purge the public URL of a path EXACTLY as stored (v1.38.0): each
 * segment is percent-encoded by `purgeRouteUrl` and nothing is normalised
 * again, so the exact-key recovery of `/p?x` purges `/p%3Fx`, never `/p`
 * (`normalizePath()` is not idempotent). Best-effort and non-blocking, as
 * {@link purgeRouteUrlIfR2}.
 */
function purgeStoredPathUrl(c: Context<AppEnv>, domain: string, storedPath: string): void {
  // Cloudflare's purge-by-URL does not expand wildcards. Purge by prefix is
  // offered on every plan (rate-limited) but is not used: whether it evicts
  // entries this Worker wrote with the Cache API is unverified (TODO.md).
  // Issuing the URL purge anyway would delete nothing while reporting success
  // — worse than an honest skip, because an operator would believe the cache
  // was cleared.
  if (storedPath.includes('*')) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'purge not possible for wildcard route — cached sub-paths expire via TTL',
        domain,
        path: storedPath,
      }),
    );
    return;
  }

  try {
    c.executionCtx.waitUntil(
      purgeRouteUrl(domain, storedPath, c.env.CLOUDFLARE_API_TOKEN).catch(error => {
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'cache purge failed',
            domain,
            path: storedPath,
            errorName: errorName(error),
          }),
        );
      }),
    );
  } catch {
    // executionCtx not available (e.g., in tests) - skip cache purge
  }
}

/**
 * Refuse a route write whose TARGET carries a credential-named query parameter,
 * unless the operator acknowledged it.
 *
 * A configured target is not request data — it is stored in KV and copied into
 * `link_clicks.target_url` and `proxy_requests.target_url`. (This Worker's
 * `Route matched` log line carries only the host, the route path and the route
 * type, so the target does not reach the logs here.) The recorder redaction
 * stops the analytics tables holding a credential that arrived in the REQUEST;
 * this stops one being planted in the route itself. A short link is a public
 * handle: anyone who opens it exercises the credential.
 *
 * The predicate is the NAME-ONLY predicate, deliberately NOT the narrowed
 * legacy rule, so `?code=SUMMER25` IS flagged as `code`. A human can look at it
 * and acknowledge; a silent shape heuristic cannot.
 *
 * Scope:
 *  - Only a write that leaves the route ENABLED is guarded. Disabling, or
 *    creating something already disabled, serves nothing — and refusing a
 *    DISABLE would block the very action that reduces exposure. Enabling is
 *    guarded, so a credential-bearing route can never be live unacknowledged.
 *  - `r2` targets are object keys, not URLs, and have no query component.
 *
 * Returns the refusal body, or `null` when the write may proceed. The caller
 * keeps the parameter names for the audit row when it proceeds WITH the
 * acknowledgement; values are never read, returned, or logged.
 */
interface CredentialTargetRefusal {
  success: false;
  error: 'ROUTE_TARGET_CREDENTIAL';
  message: string;
  details: { parameters: string[] };
}

function credentialTargetRefusal(parameters: string[], subject: string): CredentialTargetRefusal {
  return {
    success: false,
    error: 'ROUTE_TARGET_CREDENTIAL',
    message: `${subject} carries credential-named parameter${parameters.length === 1 ? '' : 's'} (${parameters.join(', ')}); anyone with the short link can use ${parameters.length === 1 ? 'it' : 'them'}. Re-send with acknowledgeCredentialTarget: true to store it anyway.`,
    details: { parameters },
  };
}

/**
 * Credential-shaped targets the seed's check found, unacknowledged, on the
 * routes it was about to create (v1.47.0). Thrown from seedRoutes' check
 * before any write; the handler answers it as its acknowledgement refusal.
 */
class SeedCredentialRefusal extends Error {
  constructor(
    readonly parameters: string[],
    readonly paths: string[],
  ) {
    super('A seeded route target needs acknowledgement');
    this.name = 'SeedCredentialRefusal';
  }
}

/** One seed entry's refusal, in the shape of the validation answer's `details`. */
interface SeedEntryRefusal {
  path: string;
  issues: Array<{ code: 'custom'; message: string; path: [] }>;
}

/**
 * The refusals of the entries a seed was about to create: the link-preview
 * rules (v1.48.0), a preview image that is missing, too large or not a JPEG or
 * PNG, the gallery rules, or a gallery with no room for them. Thrown from
 * seedRoutes' check before any write; every refused entry is listed against its
 * path, and the handler answers 400 as for any other entry that fails
 * validation.
 */
class SeedEntriesRefusal extends Error {
  constructor(readonly details: SeedEntryRefusal[]) {
    super('Some seeded routes are refused');
    this.name = 'SeedEntriesRefusal';
  }
}

/** The preview image a seed entry names, as one comparable id, or null for none. */
function seedImageId(route: NewRouteRecord): string | null {
  return route.previewImageBucket && route.previewImageKey
    ? `${route.previewImageBucket}\u0000${route.previewImageKey}`
    : null;
}

/** A seed entry's refusal text as a validation issue. */
const seedEntryRefusal = (path: string, message: string): SeedEntryRefusal => ({
  path,
  issues: [{ code: 'custom', message, path: [] }],
});

/** Longest a seed waits for the gallery list, however many of its links are marked. */
const SEED_LIST_LIMIT_MS = 10_000;

/**
 * The raw request body's acknowledgement flag. Read from the RAW body on
 * purpose: the stored-shape schemas do not carry it, so Zod strips it on parse
 * and it can never reach KV or a route response.
 */
function readCredentialAcknowledgement(body: unknown): boolean {
  return isRecord(body) && body['acknowledgeCredentialTarget'] === true;
}

/**
 * Admin API routes for route management
 *
 * All endpoints require ADMIN_API_KEY header
 * Middleware order: Domain Check → CORS (for preflight) → Auth → Media
 * address (a request with `media`, v1.49.0) → Body guard
 * Note: Domain check comes first to hide admin API on other domains
 * Note: Rate limiting handled by Cloudflare WAF, not in Worker code
 */
export const adminRoutes = new Hono<AppEnv>();

/**
 * No cache may keep an answer: this API is behind a key, and what it answers
 * is for the caller alone. First in the chain, so it sees every answer,
 * refusals and errors included. A handler that sets its own Cache-Control
 * (the changelog, a download) keeps it.
 */
adminRoutes.use('*', async (c, next) => {
  await next();
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'private, no-store');
});

/**
 * Domain restriction middleware (FIRST - hides admin API on non-primary domains)
 * Returns 404 for requests not from ADMIN_API_DOMAIN
 * This reduces attack surface by exposing admin API on only one domain
 */
adminRoutes.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  const adminDomain = c.env.ADMIN_API_DOMAIN;

  // If ADMIN_API_DOMAIN is not set, allow all domains (for development)
  if (!servesAdminApi(url.hostname, adminDomain)) {
    // Return 404 to hide existence of admin API on other domains
    return c.json(
      {
        error: 'Not Found',
        path: c.req.path,
        message: 'No route configured for this path.',
      },
      404,
    );
  }
  await next();
  return undefined;
});

/**
 * CORS middleware for cross-origin requests (SECOND - handles preflight without auth)
 * No origin is allowed (v1.39.0): the dashboard reaches the API through its
 * own server, never from the browser (ADMIN_API_CORS_ORIGINS)
 */
adminRoutes.use('*', cors({ origins: [...ADMIN_API_CORS_ORIGINS] }));

/**
 * API key authentication middleware (SECOND - after CORS handles preflight)
 * Uses timing-safe comparison to prevent timing attacks. A CORS preflight
 * never gets here: the CORS middleware answers it, the one bypass (v1.40.0;
 * this middleware used to skip every OPTIONS request as well).
 */
adminRoutes.use('*', async (c, next) => {
  const apiKey =
    c.req.header('X-Admin-Key') || adminKeyFromAuthorization(c.req.header('Authorization'));
  const expectedKey = c.env.ADMIN_API_KEY;

  if (!expectedKey) {
    throw new HTTPException(500, { message: 'Admin API key not configured' });
  }

  // Use timing-safe comparison to prevent timing attacks
  if (!validateApiKey(apiKey, expectedKey)) {
    throw new HTTPException(401, { message: 'Invalid or missing API key' });
  }

  await next();
});

/**
 * Signed media addresses (v1.49.0; after auth, before the body guard): after
 * the key check, any request carrying
 * a `media` query parameter is judged by the address alone. Only a verified
 * address of the storage download goes on, with `mediaGrant` set, so the
 * download serves that one film; anything else is the fixed 403
 * (`src/middleware/media-address.ts`).
 */
adminRoutes.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if (hasMediaParameter(url)) {
    c.set(
      'mediaGrant',
      await authenticateMediaAddress({
        method: c.req.method,
        url,
        header: name => c.req.header(name),
        adminKey: c.env.ADMIN_API_KEY,
      }),
    );
  }
  await next();
});

/**
 * The body guard (LAST - after auth and the media-address check, before every route): JSON or no body,
 * multipart only on the upload endpoints (v1.39.0; utils/json-body.ts)
 */
adminRoutes.use('*', requestBodyGuard());

/**
 * GET /api/routes - List all routes OR get single route
 *
 * List mode (no ?path): Returns all routes for domain (or all domains)
 * Single mode (?path=/linkedin): Returns specific route
 *
 * Supports: X-Domain header or ?domain= query param (both sent must agree, or
 * 400), and ?path= query param
 */
adminRoutes.get('/routes', async c => {
  const pathQuery = c.req.query('path');

  // Single route lookup mode (a read: keeps the ADMIN_API_DOMAIN default)
  if (pathQuery) {
    const domainResult = getDomainOrDefaultFromRequest(c);

    if (!domainResult.valid) {
      return c.json(
        {
          success: false,
          error: domainResult.error,
          supportedDomains: SUPPORTED_DOMAINS,
        },
        400,
      );
    }

    const domain = domainResult.domain;
    // A stored record that cannot be read is not answered as absent
    // (v1.38.0): 409 ROUTE_RECORD_INVALID, as every write but DELETE answers
    const stored = presentRoute(await getRoute(c.env.ROUTES, domain, pathQuery));
    // Named by the path it is served at, as the listings name it, never by the
    // record's own `path` field
    const route = stored && { ...stored, path: normalizePath(pathQuery) };

    if (!route) {
      throw new HTTPException(404, {
        message: `Route not found: ${pathQuery}`,
      });
    }

    return c.json({
      success: true,
      data: route,
    });
  }

  // List all routes mode
  const domainResult = getDomainFromRequest(c);

  // Return 400 for invalid domain values
  if (!domainResult.valid) {
    return c.json(
      {
        success: false,
        error: domainResult.error,
        supportedDomains: SUPPORTED_DOMAINS,
      },
      400,
    );
  }

  const domain = domainResult.domain;

  // Parse search/pagination query params. An invalid query is refused (400),
  // never answered with an unfiltered list (v1.38.0): an over-long search
  // (SEARCH_PARAM_MAX_LENGTH, in the schema), a limit or offset that is not a
  // whole number in range, an unknown type or enabled value
  const queryParams = RoutesListQuerySchema.safeParse({
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
    search: c.req.query('search'),
    type: c.req.query('type'),
    enabled: c.req.query('enabled'),
  });
  if (!queryParams.success) {
    const issue = queryParams.error.issues[0];
    return c.json(
      {
        success: false,
        error: `Invalid query: ${issue ? `${issue.path.join('.')}: ${issue.message}` : 'validation failed'}`,
      },
      400,
    );
  }

  const { limit, offset, search, type: typeFilter, enabled: enabledFilter } = queryParams.data;

  // Get all routes for domain(s). In a one-domain list the domain is the
  // same for every route, so the rows carry no domain until the page is
  // built: a search must not match it (v1.38.0). The listing keeps the
  // records that cannot be read apart from the readable ones, by the read's
  // own status (never by a field of a record, which a readable record may
  // hold): each is listed as a minimal row (`{ domain, path, invalid: true }`,
  // v1.38.0), after the readable routes, so it can be found and deleted.
  // Each route is named by the path of its KV key, where it is served
  // (v1.48.0), never by the record's own `path` field, which a record written
  // outside the API could hold differently
  const scan = await scanRoutes(c.env.ROUTES, domain || undefined);
  const listing: {
    routes: Array<KVRouteConfig & { domain?: string }>;
    invalid: InvalidRouteRow[];
  } = {
    routes: scan.routes.map(entry =>
      domain ? routeAtKeyPath(entry) : { ...routeAtKeyPath(entry), domain: entry.domain },
    ),
    invalid: scan.invalid,
  };

  // Newest first (v1.38.0), so pages follow the order the dashboard shows. A
  // search keeps only its matches, ordered by relevance (exact path, path
  // prefix, other path matches, other fields; the domain as typed only, and
  // only in the all-domains list), newest first on ties: the shared matcher
  // (`@bifrost/shared` search.ts) the dashboard, Cmd+K and MCP `list_routes`
  // all read through this list.
  const readable: Array<KVRouteConfig & { domain?: string }> = listing.routes.toSorted(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
  );
  const matched = search ? searchAndRankRoutes(readable, search) : readable;
  const filtered = matched.filter(
    route =>
      (!typeFilter || route.type === typeFilter) &&
      (enabledFilter === undefined || (route.enabled !== false) === (enabledFilter === 'true')),
  );

  // An unreadable record matches a search by its path (and its domain in the
  // all-domains list) only; its type and state are unknown, so a type or
  // enabled filter shows none
  const unreadable =
    typeFilter || enabledFilter !== undefined
      ? []
      : listing.invalid.map(row => ({
          row,
          // What a search may match: the path, and the domain in the
          // all-domains list only
          path: row.path,
          ...(domain ? {} : { domain: row.domain }),
        }));
  const unreadableMatched = search ? searchAndRankRoutes(unreadable, search) : unreadable;

  const rows: Array<KVRouteConfig | InvalidRouteRow> = [
    ...filtered.map(route => (domain ? { ...route, domain } : route)),
    ...unreadableMatched.map(({ row }) => row),
  ];
  const total = rows.length;

  // Apply pagination (only if limit is provided)
  const page =
    limit !== undefined
      ? rows.slice(offset, offset + limit)
      : offset > 0
        ? rows.slice(offset)
        : rows;

  return c.json({
    success: true,
    data: {
      routes: page,
      meta: {
        version: SCHEMA_VERSION,
        updatedAt: Date.now(),
        count: page.length,
        total,
        offset,
        hasMore: offset + page.length < total,
      },
      targetDomain: domain || 'all',
      supportedDomains: SUPPORTED_DOMAINS,
    },
  });
});

/**
 * Route-write body ceiling: create, update, seed, migrate and transfer read
 * at most ROUTE_WRITE_MAX_BYTES (64 KiB) and answer a larger body 413
 * `PAYLOAD_TOO_LARGE` before parsing it. A seed batch is bounded by it too.
 */
const routeWriteBodyLimit = writeBodyLimit(ROUTE_WRITE_MAX_BYTES, 'route writes');

/**
 * The fields each route write knows: its schema's, and the ones the handler
 * reads off the raw body (the credential acknowledgement, the precondition).
 */
const CREATE_FIELDS = { ...CreateRouteSchema.shape, acknowledgeCredentialTarget: true };
const UPDATE_FIELDS = {
  ...UpdateRouteSchema.shape,
  acknowledgeCredentialTarget: true,
  expectedUpdatedAt: true,
};
const SEED_FIELDS = { routes: true, acknowledgeCredentialTarget: true };
const TRANSFER_FIELDS = { ...TransferRouteRequestSchema.shape, acknowledgeCredentialTarget: true };

/**
 * How Zod words an issue that has no text of its own ("Invalid string: …", "Too big: …"):
 * it does not say which field it is about. A text of ours that begins so gets the name too.
 */
const UNNAMED_FIELD = /^(?:Invalid|Too (?:big|small))\b/;

/**
 * The body of a 400 to a route write whose fields the schema refused. `message` is
 * the first reason as a sentence, which the dashboard and the MCP tools show; every
 * reason is in `details`.
 */
function validationRefusal(
  issues: ReadonlyArray<{ message: string; path: ReadonlyArray<PropertyKey> }>,
) {
  const [first] = issues;
  const field = first?.path.map(String).join('.');
  return {
    success: false,
    error: 'Validation failed',
    ...(first && {
      message:
        field && UNNAMED_FIELD.test(first.message) ? `${field}: ${first.message}` : first.message,
    }),
    details: issues,
  };
}

/**
 * POST /api/routes - Create a new route
 */
adminRoutes.post('/routes', knownRequest(['domain']), routeWriteBodyLimit, async c => {
  const domainResult = getRequiredDomainFromRequest(c);

  // Return 400 for invalid domain values
  if (!domainResult.valid) {
    return c.json(
      {
        success: false,
        error: domainResult.error,
        supportedDomains: SUPPORTED_DOMAINS,
      },
      400,
    );
  }

  const domain = domainResult.domain;
  const sent: unknown = await c.req.json<unknown>().catch(() => {
    throw new HTTPException(400, { message: 'Invalid JSON body' });
  });
  const body = readLink(sent, { domain });
  refuseUnknownFields(body, CREATE_FIELDS);

  // Validate input
  const result = CreateRouteSchema.safeParse(body);
  if (!result.success) {
    return c.json(validationRefusal(result.error.issues), 400);
  }

  // Link-preview fields (v1.48.0) and gallery fields as they will be stored
  // (sanitised, empty values dropped), so the rules below check the record
  // that is written
  const input = normalizeNewGallery(normalizeNewPreview(result.data));
  const targetError = redirectTargetError(input);
  if (targetError) return c.json({ success: false, error: targetError }, 400);
  const ruleRefusal =
    previewRuleErrorAtStoredPath(input) ?? galleryRefusal(c, domain, input.path, input);
  if (ruleRefusal) return c.json({ success: false, error: ruleRefusal }, 400);

  // Credential-shaped target guard. After validation and before the existence
  // check: a refusal must not disclose whether the path is already taken.
  const credentialParams = credentialTargetParameters(input);
  if (credentialParams.length > 0 && !readCredentialAcknowledgement(body)) {
    return c.json(credentialTargetRefusal(credentialParams, 'This route target'), 400);
  }

  // Before the existence check: it can wait seconds for a slow list, and nothing
  // may lie between that check and the write that relies on it
  const fullRefusal = await galleryFullRefusal(c, domain, null, input);
  if (fullRefusal) return c.json({ success: false, error: fullRefusal }, 400);

  // Check if route already exists. A stored record that cannot be read is
  // present too: never overwritten, 409 ROUTE_RECORD_INVALID (v1.38.0)
  const existing = await getRoute(c.env.ROUTES, domain, input.path);
  if (existing.status === 'invalid') throw new InvalidStoredRouteError();
  if (existing.status === 'ok') {
    return c.json(
      {
        success: false,
        error: `Route already exists: ${input.path}`,
      },
      409,
    );
  }

  // The preview image (v1.48.0): read from its bucket, a JPEG or PNG within
  // the size limit; its pixel size is stored, never a client's
  const imageSize = await previewImageForWrite(
    c.env,
    domain,
    { ...input, path: normalizePath(input.path) } as KVRouteConfig,
    true,
    null,
  );
  if (isPreviewImageRefusal(imageSize)) {
    return c.json({ success: false, error: imageSize.error }, 400);
  }

  const route = await createRoute(c.env.ROUTES, domain, { ...input, ...imageSize });

  // Record audit log (non-blocking) - only if executionCtx is available
  try {
    const actor = getActorInfo(c);
    c.executionCtx.waitUntil(
      recordAuditLog(c.env.DB, {
        domain,
        action: 'create',
        actorLogin: actor.login,
        actorName: actor.name,
        path: input.path,
        details: JSON.stringify({
          route,
          // Names only, never values — the operator overrode the guard and the
          // audit row must say so.
          ...(credentialParams.length > 0
            ? { credentialTargetAcknowledged: credentialParams }
            : {}),
        }),
        ipAddress: c.req.header('CF-Connecting-IP') || null,
      }),
    );
  } catch {
    // executionCtx not available (e.g., in tests) - skip audit logging
  }

  // A create can land on a URL that previously 404'd or served a deleted route.
  purgeRouteUrlIfR2(c, route, domain, input.path);
  const noted = await settleGallery(c, domain, route);

  return c.json(
    {
      success: true,
      data: { ...route, ...noted },
    },
    201,
  );
});

/**
 * PUT /api/routes - Update a route
 *
 * Requires ?path= query parameter to specify which route to update.
 * This avoids URL encoding issues with paths containing "/" characters.
 */
adminRoutes.put('/routes', knownRequest(['path', 'domain']), routeWriteBodyLimit, async c => {
  const path = c.req.query('path');

  if (!path) {
    return c.json(
      {
        success: false,
        error: 'Path query parameter is required',
      },
      400,
    );
  }

  const domainResult = getRequiredDomainFromRequest(c);

  // Return 400 for invalid domain values
  if (!domainResult.valid) {
    return c.json(
      {
        success: false,
        error: domainResult.error,
        supportedDomains: SUPPORTED_DOMAINS,
      },
      400,
    );
  }

  const domain = domainResult.domain;

  // A missing route is a 404 before anything about the patch is judged
  // (v1.37.2), so the answer does not depend on what was sent. A stored record
  // that cannot be read is never merged with a patch (v1.38.0): 409, and the
  // operator deletes it and creates it again
  const beforeState = await getRoute(c.env.ROUTES, domain, path);
  if (beforeState.status === 'missing') {
    throw new HTTPException(404, { message: `Route not found: ${path}` });
  }
  if (beforeState.status === 'invalid') throw new InvalidStoredRouteError();
  const beforeRoute = beforeState.value;

  const sent: unknown = await c.req.json<unknown>().catch(() => {
    throw new HTTPException(400, { message: 'Invalid JSON body' });
  });
  const body = readLink(sent, { domain, paths: [path] });
  refuseUnknownFields(body, UPDATE_FIELDS);

  // Validate input. A body that is not a JSON object goes to the schema as it
  // is, so it is refused as a type error — spread over `path` it would read as
  // an empty patch (and `null` then failed AFTER the write, on the audit step).
  const result = UpdateRouteSchema.safeParse(isRecord(body) ? { ...body, path } : body);
  if (!result.success) {
    return c.json(validationRefusal(result.error.issues), 400);
  }
  // The schema accepted an object, so its fields can be read for the audit row.
  const fields: Record<string, unknown> = isRecord(body) ? body : {};

  // Optional client precondition (v1.40.0): the `updatedAt` of the route as
  // the client loaded it. A route changed since (or with no such stamp) is
  // refused with the same 409 as a change during the edit, so an edit made
  // before the dialog was opened is caught too.
  const expected = readExpectedUpdatedAt(fields);
  if (!expected.valid) return c.json(EXPECTED_UPDATED_AT_REFUSAL, 400);
  if (expected.value !== undefined && beforeRoute.updatedAt !== expected.value) {
    throw new RouteSourceChangedError(ROUTE_CHANGED_DURING_EDIT_MESSAGE);
  }

  // The effective record is the patch applied as it will be written
  // (applyRoutePatch: link-preview fields sanitised and cleared, v1.48.0).
  // The preview rules apply when the patch touches the preview or the type:
  // stored preview data never refuses an unrelated edit
  const effectiveRoute = applyRoutePatch(beforeRoute, result.data);
  // The stored target of a redirect is never refused, only another one
  const targetError = redirectTargetError(effectiveRoute, beforeRoute);
  if (targetError) return c.json({ success: false, error: targetError }, 400);
  if (patchAppliesPreviewRules(result.data)) {
    const previewRefusal = previewRuleErrorAtStoredPath(effectiveRoute);
    if (previewRefusal) return c.json({ success: false, error: previewRefusal }, 400);
  }
  // The gallery rules likewise: a stored mark never refuses an unrelated edit
  if (patchAppliesGalleryRules(result.data, beforeRoute, effectiveRoute)) {
    const refusal = galleryRefusal(c, domain, path, effectiveRoute, {
      known: beforeRoute.showInGallery === true,
    });
    if (refusal) return c.json({ success: false, error: refusal }, 400);
  }
  const isMarkOld = await isMarkOfOldCopy(c, domain, path, beforeRoute, effectiveRoute, sent);
  const markOff = isMarkOld ? { showInGallery: false } : {};
  Object.assign(effectiveRoute, markOff);

  // Credential-shaped target guard — on the EFFECTIVE post-update route, so a
  // patch that leaves a credential target in place, or a re-enable of a stored
  // one, is guarded exactly like a fresh target.
  const credentialParams = credentialTargetParameters(effectiveRoute);
  if (credentialParams.length > 0 && !readCredentialAcknowledgement(body)) {
    return c.json(
      credentialTargetRefusal(
        credentialParams,
        result.data.target === undefined ? "This route's stored target" : 'This route target',
      ),
      400,
    );
  }

  // A patch that names the preview image has it measured again (v1.48.0)
  const imageSize = await previewImageForWrite(
    c.env,
    domain,
    effectiveRoute,
    patchTouchesPreviewImage(result.data),
    beforeRoute,
  );
  if (isPreviewImageRefusal(imageSize)) {
    return c.json({ success: false, error: imageSize.error }, 400);
  }

  const fullRefusal = await galleryFullRefusal(c, domain, beforeRoute, effectiveRoute);
  if (fullRefusal) return c.json({ success: false, error: fullRefusal }, 400);

  // A link this save takes off its gallery page leaves the page right before
  // the write, so a refused save leaves the page as it is
  const gallery: GalleryStep = { unlistLater: null };

  // The record checked above is the one written (v1.39.0): a route that has
  // changed since that read is refused with 409 ROUTE_SOURCE_CHANGED, never
  // merged, and one deleted since is 404, never recreated (best effort; see
  // updateRoute)
  const route = await updateRoute(
    c.env.ROUTES,
    domain,
    path,
    { ...result.data, ...imageSize, ...markOff },
    beforeRoute,
    async written => {
      gallery.unlistLater = await beforeRouteWrite(
        c.env,
        domain,
        normalizePath(path),
        beforeRoute,
        written,
      );
    },
  );

  if (!route) {
    throw new HTTPException(404, { message: `Route not found: ${path}` });
  }

  // Determine if this is a toggle action or general update. The
  // acknowledgement is a request-only flag, not an edited field, so it must not
  // turn a toggle into an 'update' in the audit trail.
  const editedKeys = Object.keys(fields).filter(
    key => key !== 'acknowledgeCredentialTarget' && key !== 'expectedUpdatedAt',
  );
  // One that also took an old mark off is no plain toggle: its row shows both records
  const isToggle = editedKeys.length === 1 && editedKeys[0] === 'enabled' && !isMarkOld;
  const action: AuditAction = isToggle ? 'toggle' : 'update';

  // Record audit log (non-blocking) - only if executionCtx is available
  try {
    const actor = getActorInfo(c);
    c.executionCtx.waitUntil(
      recordAuditLog(c.env.DB, {
        domain,
        action,
        actorLogin: actor.login,
        actorName: actor.name,
        path,
        details: JSON.stringify({
          // A toggle keeps its short row with the route key and `enabled`
          // before and after (v1.38.0), so an edit that only switched the
          // route keeps a before/after trail like any other update
          ...(isToggle
            ? {
                enabled: fields['enabled'],
                key: `${domain}:${route.path}`,
                before: { enabled: beforeRoute.enabled !== false },
                after: { enabled: route.enabled !== false },
              }
            : { before: beforeRoute, after: route }),
          ...(credentialParams.length > 0
            ? { credentialTargetAcknowledged: credentialParams }
            : {}),
        }),
        ipAddress: c.req.header('CF-Connecting-IP') || null,
      }),
    );
  } catch {
    // executionCtx not available (e.g., in tests) - skip audit logging
  }

  schedulePictureCheck(c, beforeRoute, route, [[domain, route.path]]);

  // Covers toggle and retarget. The BEFORE type matters too: repointing an r2
  // route at a redirect leaves the cached file body serving from the edge under
  // the same URL. Both sides share one URL, so one purge covers either case.
  purgeRouteUrlIfR2(c, route.type === 'r2' ? route : beforeRoute, domain, path);

  // A removal still outstanding has its own retry
  const { unlistLater } = gallery;
  const noted = await settleGallery(c, domain, unlistLater ? null : route, {
    unlistLater,
    wasListed: listableEntry(c.env, domain, route.path, beforeRoute) !== null,
  });

  return c.json({
    success: true,
    data: {
      ...route,
      ...noted,
      ...ignoredMarkNote(c, domain, result.data),
      ...markOffNote(isMarkOld),
    },
  });
});

/**
 * The optional client precondition of a route edit or move (v1.40.0),
 * `expectedUpdatedAt`: the route's `updatedAt` as the client loaded it. Read
 * off the raw body (a request flag, never a route field); absent is no
 * precondition, anything but a non-negative integer is refused.
 */
function readExpectedUpdatedAt(
  body: Record<string, unknown>,
): { valid: true; value?: number } | { valid: false } {
  if (!Object.hasOwn(body, 'expectedUpdatedAt')) return { valid: true };
  const value = body['expectedUpdatedAt'];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? { valid: true, value }
    : { valid: false };
}

/** The 400 answer to an `expectedUpdatedAt` that is not a non-negative integer. */
const EXPECTED_UPDATED_AT_REFUSAL = validationRefusal([
  {
    path: ['expectedUpdatedAt'],
    message: 'expectedUpdatedAt must be the route updatedAt (a non-negative integer)',
  },
]);

/**
 * DELETE /api/routes - Delete a route
 *
 * Requires ?path= query parameter to specify which route to delete.
 * This avoids URL encoding issues with paths containing "/" characters (e.g., root path "/").
 */
adminRoutes.delete(
  '/routes',
  knownRequest(['path', 'domain', 'recover'], { noBody: true }),
  async c => {
    const path = c.req.query('path');

    if (!path) {
      return c.json(
        {
          success: false,
          error: 'Path query parameter is required',
        },
        400,
      );
    }

    const domainResult = getRequiredDomainFromRequest(c);

    // Return 400 for invalid domain values
    if (!domainResult.valid) {
      return c.json(
        {
          success: false,
          error: domainResult.error,
          supportedDomains: SUPPORTED_DOMAINS,
        },
        400,
      );
    }

    const domain = domainResult.domain;

    // The recovery of a record that cannot be read (v1.38.0): the EXACT key
    if (c.req.query('recover') !== undefined) {
      return recoverInvalidRouteRecord(c, domain, path);
    }

    // The ordinary delete never reaches a route other than the one it names
    // (v1.41.2). `deleteRoute` normalises, so a DELETE quoting a LEGACY listed
    // value would resolve to another key and delete a DIFFERENT, live record:
    // - a path that does not round-trip (`/p?x` → `/p`) is REFUSED (400), as
    //   create, update, migrate and transfer refuse it;
    // - a path that is not in normalised form (`/Promo`, `/promo/`) is refused
    //   (409 ROUTE_KEY_NOT_NORMALIZED) when a record is stored at that EXACT key,
    //   readable or not, since that record is what the caller is looking at.
    //   With nothing there it keeps normalising (`/Promo/` deletes `/promo`).
    //   An already-normalised path costs no extra read.
    // Such a record is removed by its exact key only when it cannot be read
    // (`recover=invalid`); a readable one cannot be deleted at its own key
    // through the API (`normalize-case` re-keys a capitalised one whose
    // lower-case path is free, after which the ordinary delete reaches it).
    const deletePath = ExistingRoutePathSchema.safeParse(path);
    if (!deletePath.success) {
      return c.json({ success: false, error: deletePath.error.issues[0].message }, 400);
    }
    const normalizedDeletePath = normalizePath(path);
    if (normalizedDeletePath !== path) {
      const atExactKey = await getRouteAtExactKey(c.env.ROUTES, domain, path);
      if (atExactKey.status !== 'missing') {
        throw new CodedHTTPException(
          409,
          'ROUTE_KEY_NOT_NORMALIZED',
          routeKeyNotNormalizedMessage(normalizedDeletePath),
        );
      }
    }

    // One read: the state the delete found, for the audit row and the purge.
    // A record that cannot be read is deleted too, which is how it is recovered
    // (v1.38.0). Off the gallery page right before the route goes; when the list
    // cannot be reached the route goes all the same, and its entry follows
    const gallery: GalleryStep = { unlistLater: null };
    const deleted = await deleteRoute(c.env.ROUTES, domain, path, async stored => {
      gallery.unlistLater = await beforeRouteWrite(
        c.env,
        domain,
        normalizedDeletePath,
        stored.status === 'ok' ? stored.value : null,
        null,
      );
    });

    if (deleted.status === 'missing') {
      throw new HTTPException(404, { message: `Route not found: ${path}` });
    }
    const key = `${domain}:${normalizePath(path)}`;

    // Record audit log (non-blocking) - only if executionCtx is available
    try {
      const actor = getActorInfo(c);
      c.executionCtx.waitUntil(
        recordAuditLog(c.env.DB, {
          domain,
          action: 'delete',
          actorLogin: actor.login,
          actorName: actor.name,
          path,
          // An unreadable record's row names its key and state, never the value
          details: JSON.stringify(
            deleted.status === 'ok' ? { route: deleted.value } : { key, state: 'invalid' },
          ),
          ipAddress: c.req.header('CF-Connecting-IP') || null,
        }),
      );
    } catch {
      // executionCtx not available (e.g., in tests) - skip audit logging
    }

    if (deleted.status === 'ok') {
      schedulePictureCheck(c, deleted.value, null, [[domain, normalizedDeletePath]]);
    }

    // The route is gone from KV but the edge still serves the file it pointed
    // at. An unreadable record's type is unknown, so its public URL (from the
    // key: domain and normalised path) is purged whatever it served; purging a
    // URL that was not cached is harmless.
    if (deleted.status === 'ok') purgeRouteUrlIfR2(c, deleted.value, domain, path);
    else purgeRoutePublicUrl(c, domain, path);
    const { unlistLater } = gallery;
    const noted = await settleGallery(c, domain, null, { unlistLater });

    return c.json({
      success: true,
      message: `Route deleted: ${path}`,
      ...(noted.galleryNote ? { data: noted } : {}),
    });
  },
);

/**
 * The link-preview rules (`previewRuleError`) on the path the route is stored
 * at (v1.48.0): the path as sent may be percent-encoded (`/docs/%2A`), and
 * only once normalised, as the key is, does a wildcard route show as one.
 */
function previewRuleErrorAtStoredPath<T extends { path?: string | undefined }>(
  route: T,
): string | null {
  return previewRuleError(
    typeof route.path === 'string' ? { ...route, path: normalizePath(route.path) } : route,
  );
}

/**
 * The refusal of an ordinary delete whose path names a stored record at a key
 * that is not in normalised form (v1.41.2): the delete would normalise and
 * remove the route at `normalizedPath` instead.
 */
export function routeKeyNotNormalizedMessage(normalizedPath: string): string {
  return (
    `A route is stored at this exact path, which is not in normalised form; deleting it here ` +
    `would delete ${normalizedPath} instead, so nothing was deleted. If it cannot be read, ` +
    `delete it with recover=invalid; a readable one cannot be deleted at its own key through the API.`
  );
}

/** The fixed refusal of a recovery aimed at a readable route. */
export const ROUTE_RECOVERY_READABLE =
  'The route at this key can be read: delete it with the ordinary delete, not the recovery.';

/**
 * `DELETE /api/routes?path=&domain=&recover=invalid` — delete the record at
 * EXACTLY `{domain}:{path}`, only when it cannot be read (v1.38.0). The path
 * is the one the listing's unreadable row shows, taken as the stored key: it
 * is neither normalised nor checked by the route-path schema (a legacy key may
 * hold `?` or capitals), so the call can never reach another route. 404 when
 * the key holds nothing, 409 `ROUTE_RECORD_READABLE` when it holds a readable
 * route (the ordinary delete is for that); otherwise deleted, its public URL
 * purged exactly as stored (each segment percent-encoded, nothing normalised
 * again; the record's type is unknown, and purging an uncached URL is
 * harmless) and audited with the key and `state: "invalid"`.
 */
async function recoverInvalidRouteRecord(
  c: Context<AppEnv>,
  domain: string,
  path: string,
): Promise<Response> {
  if (c.req.query('recover') !== 'invalid') {
    return c.json({ success: false, error: 'recover must be "invalid"' }, 400);
  }
  if (!path.startsWith('/')) {
    return c.json({ success: false, error: 'Path must start with /' }, 400);
  }
  const outcome = await recoverInvalidRoute(c.env.ROUTES, domain, path);
  if (outcome === 'missing') {
    throw new HTTPException(404, { message: `Route not found: ${path}` });
  }
  if (outcome === 'readable') {
    throw new CodedHTTPException(409, 'ROUTE_RECORD_READABLE', ROUTE_RECOVERY_READABLE);
  }
  try {
    const actor = getActorInfo(c);
    c.executionCtx.waitUntil(
      recordAuditLog(c.env.DB, {
        domain,
        action: 'delete',
        actorLogin: actor.login,
        actorName: actor.name,
        path,
        // The key and state only, never the unreadable value
        details: JSON.stringify({ key: routeKey(domain, path), state: 'invalid', recovery: true }),
        ipAddress: c.req.header('CF-Connecting-IP') || null,
      }),
    );
  } catch {
    // executionCtx not available (e.g., in tests) - skip audit logging
  }
  purgeStoredPathUrl(c, domain, path);
  // Its gallery entry, if there is one: the page has not shown it since the
  // record became unreadable
  await beforeRouteWrite(c.env, domain, path, null, null);
  return c.json({ success: true, message: `Unreadable route record deleted: ${path}` });
}

/**
 * POST /api/routes/seed - Seed routes from static config
 */
adminRoutes.post('/routes/seed', knownRequest(['domain']), routeWriteBodyLimit, async c => {
  const domainResult = getRequiredDomainFromRequest(c);

  // Return 400 for invalid domain values
  if (!domainResult.valid) {
    return c.json(
      {
        success: false,
        error: domainResult.error,
        supportedDomains: SUPPORTED_DOMAINS,
      },
      400,
    );
  }

  const domain = domainResult.domain;
  // Read as unknown; anything but an object carrying a `routes` array, `null`
  // included, is refused below.
  const body: unknown = await c.req.json<unknown>().catch(() => {
    throw new HTTPException(400, { message: 'Invalid JSON body' });
  });

  if (!isRecord(body) || !Array.isArray(body['routes'])) {
    return c.json(
      {
        success: false,
        error: 'Request body must contain a "routes" array',
      },
      400,
    );
  }

  refuseUnknownFields(body, SEED_FIELDS);

  // Validate all routes
  const validRoutes: NewRouteRecord[] = [];
  const errors = [];

  const submitted: unknown[] = body['routes'];
  for (const sent of submitted) {
    const { link: route, refused } = linkAsSent(sent, { domain });
    const unknown = isRecord(route)
      ? Object.keys(route).filter(name => !Object.hasOwn(CreateRouteSchema.shape, name))
      : [];
    const issue =
      refused !== undefined
        ? { code: INVALID_FIELD, message: refused }
        : unknown.length > 0
          ? { code: UNKNOWN_FIELD, message: unknownFieldsText(unknown) }
          : undefined;
    if (issue) {
      errors.push({
        path: isRecord(route) ? route['path'] : undefined,
        issues: [{ ...issue, path: [] }],
      });
      continue;
    }
    const result = CreateRouteSchema.safeParse(route);
    if (result.success) {
      // Link-preview (v1.48.0) and gallery fields as they will be stored; their
      // rules and the images are checked on the entries seed will create only
      validRoutes.push(normalizeNewGallery(normalizeNewPreview(result.data)));
    } else {
      // A seed entry may be `null` or a primitive, which has no path to report.
      errors.push({
        path: isRecord(route) ? route['path'] : undefined,
        issues: result.error.issues,
      });
    }
  }

  if (errors.length > 0) {
    return c.json(
      {
        success: false,
        error: 'Some routes failed validation',
        details: errors,
      },
      400,
    );
  }

  // Credential-shaped target guard. Seed takes full route bodies, so it can
  // plant exactly what create refuses; one acknowledgement covers the batch,
  // and the refusal names the offending paths so an operator can find them in
  // a 50-route payload. It runs AFTER validation, so a malformed batch reports
  // what is malformed instead of sending the operator round the
  // acknowledgement loop first, and over the entries the seed will CREATE only
  // (v1.47.0): seedRoutes hands its check exactly those, after its existence
  // reads and before any write, so re-running a seed file whose
  // credential-shaped route already exists (or an entry that loses to an
  // earlier duplicate) needs no acknowledgement, and a refusal writes nothing.
  const credentialAcknowledged = readCredentialAcknowledgement(body);
  const checkCredentialTargets = (toWrite: readonly { path: string; target: string }[]) => {
    if (credentialAcknowledged) return;
    const parameters = new Set<string>();
    const paths: string[] = [];
    for (const route of toWrite) {
      const names = credentialTargetParameters(route);
      for (const name of names) parameters.add(name);
      if (names.length > 0) paths.push(route.path);
    }
    if (parameters.size > 0) throw new SeedCredentialRefusal([...parameters], paths);
  };

  // The checks on exactly the entries the seed will create (seedRoutes hands
  // them over after its existence reads, before any write), in order: what a
  // redirect may lead to, the link-preview rules (v1.48.0; a skipped entry
  // never refuses the batch for its preview) and the gallery rules, room on the
  // gallery page, the credential acknowledgement, then each preview image,
  // measured once per distinct bucket and key, in parallel, its size shared
  // by every route naming it. Every refused rule or image is listed against
  // the route naming it; nothing is written. The answer is the records to
  // write, each image's measured size added
  const checkWrites = async (toWrite: NewRouteRecord[]): Promise<NewRouteRecord[]> => {
    const ruleRefusals = toWrite.flatMap(route => {
      const refusal =
        redirectTargetError(route) ??
        previewRuleErrorAtStoredPath(route) ??
        galleryRefusal(c, domain, route.path, route, { known: true });
      return refusal ? [seedEntryRefusal(route.path, refusal)] : [];
    });
    if (ruleRefusals.length > 0) throw new SeedEntriesRefusal(ruleRefusals);
    const marking = toWrite.filter(route => route.showInGallery === true);
    if (await galleryIsFull(c.env, domain, marking.length)) {
      throw new SeedEntriesRefusal(
        marking.map(({ path }) => seedEntryRefusal(path, GALLERY_ERRORS.full)),
      );
    }
    checkCredentialTargets(toWrite);

    const distinct = new Map<string, NewRouteRecord>();
    for (const route of toWrite) {
      const id = seedImageId(route);
      if (id && !distinct.has(id)) distinct.set(id, route);
    }
    const measured = new Map(
      await Promise.all(
        [...distinct].map(
          async ([id, route]) => [id, await previewImageSizeForWrite(c.env, route, true)] as const,
        ),
      ),
    );
    const imageRefusals: SeedEntryRefusal[] = [];
    const prepared = toWrite.map(route => {
      const id = seedImageId(route);
      const size = id ? measured.get(id) : undefined;
      // A picture the dashboard made is gone with its file, or was never copied to this
      // environment: the link comes without it
      if (
        isPreviewImageRefusal(size) &&
        size.error === PREVIEW_IMAGE_NOT_FOUND &&
        isAutomaticPictureKey(route.previewImageKey)
      ) {
        return { ...route, previewImageBucket: undefined, previewImageKey: undefined };
      }
      if (isPreviewImageRefusal(size)) {
        imageRefusals.push(seedEntryRefusal(route.path, size.error));
        return route;
      }
      return size ? { ...route, ...size } : route;
    });
    if (imageRefusals.length > 0) throw new SeedEntriesRefusal(imageRefusals);
    return prepared;
  };

  // The seed audit row (v1.47.0): what the seed changed, not what it was
  // sent. The routes it created, by stored path, and how many entries it
  // skipped (existing routes and losing duplicates). A seed that creates
  // nothing still records the attempt, with `created: 0`; one whose KV write
  // failed part-way records the routes written before it, with `failed: true`.
  // `credentialTargetAcknowledged` names the credential-shaped parameters of
  // the routes written only. Non-blocking, and only if executionCtx is
  // available; recordAuditLog never throws.
  const recordSeed = (outcome: SeedResult, failed: boolean) => {
    const written = new Set(outcome.createdStoredPaths);
    const acknowledged = new Set<string>();
    for (const route of validRoutes) {
      // The first entry per stored path is the one written (seed's dedupe)
      if (!written.delete(normalizePath(route.path))) continue;
      for (const name of credentialTargetParameters(route)) acknowledged.add(name);
    }
    try {
      const actor = getActorInfo(c);
      c.executionCtx.waitUntil(
        recordAuditLog(c.env.DB, {
          domain,
          action: 'seed',
          actorLogin: actor.login,
          actorName: actor.name,
          path: null,
          details: JSON.stringify({
            created: outcome.created,
            skipped: outcome.skipped,
            paths: outcome.createdStoredPaths,
            ...(failed ? { failed: true } : {}),
            ...(acknowledged.size > 0 ? { credentialTargetAcknowledged: [...acknowledged] } : {}),
          }),
          ipAddress: c.req.header('CF-Connecting-IP') || null,
        }),
      );
    } catch {
      // executionCtx not available (e.g., in tests) - skip audit logging
    }
  };

  // The created links that are marked for the gallery, read back as stored so
  // that each row carries its route's own save time; an unmarked one takes off
  // what a link before it left on the page. Never fails the seed, and one time
  // limit covers all of it: what is not done by then, or cannot be read back,
  // is left to the half-hourly comparison
  const listSeeded = async (outcome: SeedResult): Promise<void> => {
    if (!isGalleryDomain(domain)) return;
    const unmarked = new Set(outcome.createdStoredPaths);
    const marked = new Set<string>();
    const seen = new Set<string>();
    for (const route of validRoutes) {
      // The first entry per stored path is the one written (seed's dedupe)
      const path = normalizePath(route.path);
      if (seen.has(path)) continue;
      seen.add(path);
      if (route.showInGallery === true && unmarked.delete(path)) marked.add(path);
    }
    try {
      await withinTime(SEED_LIST_LIMIT_MS, async signal => {
        await afterUnmarkedSeed(c.env, domain, unmarked, startedAt);
        for (const path of marked) {
          if (signal.aborted) return;
          const stored = await getRoute(c.env.ROUTES, domain, path).catch(() => null);
          if (signal.aborted) return;
          if (stored?.status === 'ok') await afterRouteWrite(c.env, domain, stored.value);
        }
      });
    } catch (error) {
      logGalleryFailure('gallery-seed-unfinished', domain, error);
    }
  };

  const startedAt = Date.now();
  // A refusal before any write records nothing. A write that failed part-way
  // records what was written, then answers with the original error, as before
  const result = await seedRoutes(c.env.ROUTES, domain, validRoutes, checkWrites).catch(
    async (error: unknown) => {
      if (error instanceof SeedCredentialRefusal || error instanceof SeedEntriesRefusal) {
        return error;
      }
      if (!(error instanceof SeedWriteFailure)) throw error;
      recordSeed(error.partial, true);
      await listSeeded(error.partial);
      throw error.error;
    },
  );
  if (result instanceof SeedEntriesRefusal) {
    return c.json(
      { success: false, error: 'Some routes failed validation', details: result.details },
      400,
    );
  }
  if (result instanceof SeedCredentialRefusal) {
    return c.json(
      {
        ...credentialTargetRefusal(result.parameters, 'A seeded route target'),
        details: { parameters: result.parameters, paths: result.paths },
      },
      400,
    );
  }
  recordSeed(result, false);
  await listSeeded(result);

  // The answer keeps its shape: the counts and the input paths written, and a note
  // when a mark on one of them means nothing on this domain
  const written = new Set(result.createdStoredPaths);
  const marked = validRoutes.find(
    route => route.showInGallery === true && written.has(normalizePath(route.path)),
  );
  return c.json({
    success: true,
    data: {
      created: result.created,
      skipped: result.skipped,
      createdPaths: result.createdPaths,
      ...ignoredMarkNote(c, domain, marked),
    },
  });
});

const UNFINISHED_MOVE_TEXT: Readonly<Record<IncompleteRouteMove, string>> = {
  'source-present': 'The link is at its new address, and still at the old one as well.',
  'source-changed':
    'The link is at its new address, and still at the old one as well, where it was changed meanwhile.',
  unconfirmed:
    'The link is at its new address. Whether it is still at the old one could not be read.',
  'copy-unconfirmed':
    'The link was left at its old address. Whether it was written to the new one is not known.',
};

/**
 * The answer to a move that stopped half-way: what is where, and to look first. Its audit
 * row is the caller's; the log line holds the state and the error's class only.
 */
function unfinishedMoveAnswer(c: Context<AppEnv>, error: UnfinishedRouteMoveError): Response {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'A move of a link stopped half-way',
      incomplete: error.incomplete,
      errorName: errorName(error.cause),
    }),
  );
  return c.json(
    {
      success: false,
      error: 'ROUTE_MOVE_INCOMPLETE',
      message: `Storage reported a failure. ${UNFINISHED_MOVE_TEXT[error.incomplete]} Look at both addresses in a minute, before you try again${error.incomplete === 'copy-unconfirmed' ? '' : ', and delete the one that should not be there'}.`,
    },
    500,
  );
}

/**
 * POST /api/routes/migrate - Migrate a route to a new path
 */
adminRoutes.post(
  '/routes/migrate',
  knownRequest(['oldPath', 'newPath', 'domain']),
  routeWriteBodyLimit,
  async c => {
    const oldPath = c.req.query('oldPath');
    const newPath = c.req.query('newPath');

    if (!oldPath) {
      return c.json({ success: false, error: 'oldPath query parameter is required' }, 400);
    }
    if (!newPath) {
      return c.json({ success: false, error: 'newPath query parameter is required' }, 400);
    }
    if (!oldPath.startsWith('/')) {
      return c.json({ success: false, error: 'oldPath must start with /' }, 400);
    }
    if (!newPath.startsWith('/')) {
      return c.json({ success: false, error: 'newPath must start with /' }, 400);
    }
    // Migrate validated the leading slash and nothing else, so a `newPath`
    // carrying an encoded `?` or `#` was stored under a key that its own listed
    // value can never resolve again. The old path names an existing route (the
    // rules it was stored under); the new one is introduced here, so it is
    // well-formed Unicode too.
    for (const parsed of [
      ExistingRoutePathSchema.safeParse(oldPath),
      NewRoutePathSchema.safeParse(newPath),
    ]) {
      if (!parsed.success) {
        return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
      }
    }

    const domainResult = getRequiredDomainFromRequest(c);
    if (!domainResult.valid) {
      return c.json(
        {
          success: false,
          error: domainResult.error,
          supportedDomains: SUPPORTED_DOMAINS,
        },
        400,
      );
    }

    const domain = domainResult.domain;

    // The same path once normalised: refused before anything is read
    if (normalizePath(oldPath) === normalizePath(newPath)) {
      return c.json({ success: false, error: 'Old path and new path cannot be the same' }, 400);
    }

    // An optional patch (v1.38.0): the other fields of an edit that also
    // changes the path, applied to the moved record in the SAME single write at
    // the new key. KV takes one write per key per second, so a move followed by
    // an update of the new key could lose the update. The patch is validated as
    // an update body; the credential guard and the size checks run on the
    // merged record, and a refusal moves nothing. No body, an empty one, `{}`,
    // or one with nothing to change (only `path`, or fields the Worker sets
    // itself) moves the record unedited, as before: no credential guard, no
    // patch in the audit row. An unknown field is refused.
    const rawBody = await c.req.text();
    let patch: RoutePatch | undefined;
    let acknowledged = false;
    // The client precondition (v1.40.0), as on PUT: checked against the source
    let expectedUpdatedAt: number | undefined;
    let sent: unknown;
    if (rawBody.trim() !== '') {
      // A body is optional here; one that is sent says it is JSON (the body
      // guard refused anything else before this handler ran)
      try {
        sent = JSON.parse(rawBody);
      } catch {
        return c.json({ success: false, error: 'Invalid JSON body' }, 400);
      }
      // The link as it was read names the old path, as it will be the new one
      const body = readLink(sent, { domain, paths: [oldPath, newPath] });
      refuseUnknownFields(body, UPDATE_FIELDS);
      // Parsed as an update body, whose `path` is the route's own: here the new
      // path, which the move sets itself
      const result = UpdateRouteSchema.safeParse(
        isRecord(body) ? { ...body, path: newPath } : body,
      );
      if (!result.success) {
        return c.json(validationRefusal(result.error.issues), 400);
      }
      const { path: _path, ...fields } = result.data;
      if (Object.values(fields).some(value => value !== undefined)) patch = fields;
      acknowledged = readCredentialAcknowledgement(body);
      const expected = readExpectedUpdatedAt(isRecord(body) ? body : {});
      if (!expected.valid) return c.json(EXPECTED_UPDATED_AT_REFUSAL, 400);
      expectedUpdatedAt = expected.value;
    }

    // The source, read ONCE here (v1.38.0): the credential guard, the merge and
    // the audit row use this record, and migrateRoute only confirms it is still
    // the same before writing. A source that has gone is 404, one replaced in
    // between 409 ROUTE_SOURCE_CHANGED, an unreadable one 409
    // ROUTE_RECORD_INVALID; nothing is re-read and moved in its place.
    const source = presentRoute(await getRoute(c.env.ROUTES, domain, oldPath));
    if (!source) {
      throw new HTTPException(404, { message: `Route not found: ${oldPath}` });
    }
    // Changed since the client loaded it: nothing moves (v1.40.0)
    if (expectedUpdatedAt !== undefined && source.updatedAt !== expectedUpdatedAt) {
      throw new RouteSourceChangedError();
    }

    // The link-preview rules (v1.48.0) on the EFFECTIVE moved record, before
    // anything moves: when the patch touches the preview or the type, as an
    // update checks them, and on every move to a wildcard path, where no
    // preview may be (a route with no preview passes)
    const moved = { ...applyRoutePatch(source, patch ?? {}), path: normalizePath(newPath) };
    // As an update: the stored target of a redirect moves along, whatever it is
    const targetError = redirectTargetError(moved, source);
    if (targetError) return c.json({ success: false, error: targetError }, 400);
    // A picture of the file the link brings along goes where it can have no card;
    // one that this patch names is judged below
    const effectiveRoute =
      moved.previewImageKey === source.previewImageKey ? withoutLostPicture(domain, moved) : moved;
    if ((patch && patchAppliesPreviewRules(patch)) || isWildcardRoutePath(effectiveRoute.path)) {
      const previewRefusal = previewRuleError(effectiveRoute);
      if (previewRefusal) return c.json({ success: false, error: previewRefusal }, 400);
    }
    if (patch && patchAppliesGalleryRules(patch, source, effectiveRoute)) {
      const refusal = galleryRefusal(c, domain, effectiveRoute.path, effectiveRoute, {
        known: source.showInGallery === true,
      });
      if (refusal) return c.json({ success: false, error: refusal }, 400);
    }
    // Not part of the patch: the move of an old copy without changes stays one
    const isMarkOld = await isMarkOfOldCopy(c, domain, oldPath, source, effectiveRoute, sent);
    const markOff = isMarkOld ? { showInGallery: false } : {};
    Object.assign(effectiveRoute, markOff);

    let credentialParams: string[] = [];
    if (patch) {
      // As an update guards it: the EFFECTIVE moved record, before anything moves
      credentialParams = credentialTargetParameters(
        mergeRoutePatch(source, patch, normalizePath(newPath)),
      );
      if (credentialParams.length > 0 && !acknowledged) {
        return c.json(
          credentialTargetRefusal(
            credentialParams,
            patch.target === undefined ? "This route's stored target" : 'This route target',
          ),
          400,
        );
      }
      // Changes that name the preview image have it measured (v1.48.0)
      const imageSize = await previewImageForWrite(
        c.env,
        domain,
        effectiveRoute,
        patchTouchesPreviewImage(patch),
        source,
      );
      if (isPreviewImageRefusal(imageSize)) {
        return c.json({ success: false, error: imageSize.error }, 400);
      }
      if (imageSize) patch = { ...patch, ...imageSize };
      const fullRefusal = await galleryFullRefusal(c, domain, source, effectiveRoute);
      if (fullRefusal) return c.json({ success: false, error: fullRefusal }, 400);
    }

    // The old address leaves the gallery page right before the move, so a
    // refused move leaves the page as it is
    const gallery: GalleryStep = { unlistLater: null };

    /** The audit row, also of a move that stopped half-way. */
    const recordMove = (route: KVRouteConfig, incomplete?: IncompleteRouteMove) => {
      try {
        const actor = getActorInfo(c);
        c.executionCtx.waitUntil(
          recordAuditLog(c.env.DB, {
            domain,
            action: 'migrate',
            actorLogin: actor.login,
            actorName: actor.name,
            path: newPath,
            details: JSON.stringify({
              oldPath,
              newPath,
              route,
              // It stopped half-way: what is where
              ...(incomplete && { incomplete }),
              // A move that also edited the route keeps the parsed edit and the
              // record before it (v1.38.0); so does one that took an old mark off
              ...(patch || isMarkOld ? { before: source, edited: { ...patch, ...markOff } } : {}),
              ...(credentialParams.length > 0
                ? { credentialTargetAcknowledged: credentialParams }
                : {}),
            }),
            ipAddress: c.req.header('CF-Connecting-IP') || null,
          }),
        );
      } catch {
        /* skip in tests */
      }
    };

    try {
      const route = await migrateRoute(c.env.ROUTES, domain, oldPath, newPath, {
        source,
        patch: isMarkOld ? { ...patch, ...markOff } : patch,
        beforeWrite: async written => {
          gallery.unlistLater = await beforeRouteWrite(
            c.env,
            domain,
            normalizePath(oldPath),
            source,
            null,
            written.updatedAt,
          );
        },
      });

      if (!route) {
        throw new HTTPException(404, { message: `Route not found: ${oldPath}` });
      }

      recordMove(route);

      schedulePictureCheck(c, source, route, [
        [domain, normalizePath(oldPath)],
        [domain, route.path],
      ]);

      // BOTH paths: the old URL now 404s but still serves cached bytes (when the
      // route served r2 before the move or after it), and the new URL may hold a
      // cached 404 or a previously-deleted route's body.
      purgeRouteUrlIfR2(c, route.type === 'r2' ? route : source, domain, oldPath);
      purgeRouteUrlIfR2(c, route, domain, newPath);
      const { unlistLater } = gallery;
      const noted = await settleGallery(c, domain, route, { unlistLater });

      return c.json({
        success: true,
        data: {
          ...route,
          ...noted,
          ...ignoredMarkNote(c, domain, patch),
          ...markOffNote(isMarkOld),
        },
        message: `Route migrated from ${oldPath} to ${newPath}`,
      });
    } catch (error) {
      if (error instanceof UnfinishedRouteMoveError) {
        recordMove(error.route, error.incomplete);
        purgeRouteUrlIfR2(c, source, domain, oldPath);
        purgeRouteUrlIfR2(c, error.route, domain, newPath);
        return unfinishedMoveAnswer(c, error);
      }
      // Only a refusal's own text is answered: any other error is not one, and
      // names a KV key
      if (!(error instanceof RouteMoveRefusedError)) throw error;
      return c.json({ success: false, error: error.message }, error.status);
    }
  },
);

/**
 * GET /api/changelog - The engineering changelog, for authenticated callers
 *
 * The dashboard used to `import '../../../CHANGELOG.md?raw'`, which compiled
 * the whole changelog into a JS chunk under `/assets` — served by nginx with no
 * credential check at all, so every release note was readable by anyone who
 * could reach the dashboard host.
 *
 * It is served from the admin chain, so the same `ADMIN_API_KEY` middleware
 * that guards route management applies and an unauthenticated caller gets 401.
 *
 * `private, max-age=300`: a per-browser cache only. It must never become
 * `public` — a shared cache in front of this route would hand the body to
 * unauthenticated callers again, by a different mechanism.
 *
 * The body comes from `src/generated/changelog-text.ts`, generated from
 * CHANGELOG.md by `pnpm run changelog:generate` and freshness-gated in
 * `pnpm run check`.
 */
adminRoutes.get('/changelog', c =>
  c.text(CHANGELOG_MARKDOWN, 200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Cache-Control': 'private, max-age=300',
  }),
);

/**
 * GET /api/backups/health - Check backup system health
 *
 * Returns health status of the R2 backup system including:
 * - Last backup timestamp and age
 * - Manifest validity
 * - File completeness
 * - Route count verification
 *
 * HTTP Status:
 * - 200: whatever R2 or the stored archive does (status conveyed via the JSON
 *   body: an R2 failure or a bad archive is a critical issue there)
 * - 503: BACKUP_BUCKET is not bound
 * - 500: only a programming error, which health rethrows rather than report
 *   as an R2 outage
 */
adminRoutes.get('/backups/health', async c => {
  const bucket = c.env.BACKUP_BUCKET;

  if (!bucket) {
    return c.json(
      {
        success: false,
        error: 'Backup bucket not configured',
      },
      503,
    );
  }

  const health = await checkBackupHealth(
    bucket,
    { dailyBackupScheduled: isDailyBackupScheduled(c.env.ENVIRONMENT) },
    { verified: kvVerifiedArchiveStore(c.env.ROUTES) },
  );

  // Always return 200 — status conveyed via JSON body field
  // This prevents HTTP error interceptors from hiding the actual health data
  return c.json(health, 200);
});

/**
 * GET /api/metadata/og - Fetch Open Graph metadata for a URL
 *
 * Query params:
 * - url: The URL to fetch OG metadata from
 *
 * Security:
 * - SSRF protection blocks private IPs, localhost, cloud metadata endpoints
 * - Response size limited to 1MB
 * - Request timeout of 5 seconds
 * - Errors answer a fixed message per failure class (describeOpenGraphFailure)
 */
adminRoutes.get('/metadata/og', async c => {
  const url = c.req.query('url');

  if (!url) {
    return c.json(
      {
        success: false,
        error: 'URL query parameter is required',
      },
      400,
    );
  }

  try {
    // A link on one of this Worker's own domains cannot be fetched through
    // the public edge, so those hops are resolved in process (v1.37.2)
    const ogData = await parseOpenGraph(url, { ownHost: ownHostResolver(c.env) });
    return c.json({
      success: true,
      data: ogData,
    });
  } catch (error) {
    // A fixed message per failure class, never the error's own text (v1.38.0)
    const failure = describeOpenGraphFailure(error);
    return c.json(
      { success: false, error: failure.error, details: failure.details },
      failure.status,
    );
  }
});

/**
 * POST /api/routes/transfer - Transfer a route to a different domain
 *
 * Moves a route from one domain to another while preserving:
 * - All route configuration (type, target, options)
 * - Original createdAt timestamp
 *
 * Body parameters:
 * - path: Route path (required)
 * - fromDomain: Source domain (required)
 * - toDomain: Destination domain (required)
 */
adminRoutes.post('/routes/transfer', knownRequest(), routeWriteBodyLimit, async c => {
  // The RAW body is kept: the request-only `acknowledgeCredentialTarget` flag
  // is read from it below and is never part of the parsed shape.
  const body: unknown = await c.req.json<unknown>().catch(() => {
    throw new HTTPException(400, { message: 'Invalid JSON body' });
  });

  refuseUnknownFields(body, TRANSFER_FIELDS);

  // Types first, before any lookup or mutation. The field checks below keep
  // their own messages for a present-but-unusable value.
  const result = TransferRouteRequestSchema.safeParse(body);
  if (!result.success) {
    return c.json(validationRefusal(result.error.issues), 400);
  }

  const { path, fromDomain, toDomain } = result.data;

  if (!path) {
    return c.json({ success: false, error: 'path is required' }, 400);
  }
  if (!fromDomain) {
    return c.json({ success: false, error: 'fromDomain is required' }, 400);
  }
  if (!toDomain) {
    return c.json({ success: false, error: 'toDomain is required' }, 400);
  }
  if (!path.startsWith('/')) {
    return c.json({ success: false, error: 'path must start with /' }, 400);
  }
  // Transfer checked only the leading slash, so a legacy path that create,
  // update and migrate refuse (`?`, `#`, a surviving `%`, a control character)
  // could still be re-published on a second domain under a key its own listed
  // value can never resolve. Same schema as every other write path. Well-formed
  // Unicode too: the path arrives in the JSON body, so the lookup would use the
  // raw key. The U+FFFD form of such a path passes and reaches the key a stored
  // one is held under, so that rule makes no route untransferable. A wildcard
  // deeper than MAX_WILDCARD_DEPTH answers nothing and is refused: move it to a
  // shorter path first.
  const transferPath = NewRoutePathSchema.safeParse(path);
  if (!transferPath.success) {
    return c.json({ success: false, error: transferPath.error.issues[0].message }, 400);
  }
  if (!isValidDomain(fromDomain)) {
    return c.json(
      {
        success: false,
        error: `Unsupported domain: ${fromDomain}. Supported: ${SUPPORTED_DOMAINS.join(', ')}`,
      },
      400,
    );
  }
  if (!isValidDomain(toDomain)) {
    return c.json(
      {
        success: false,
        error: `Unsupported domain: ${toDomain}. Supported: ${SUPPORTED_DOMAINS.join(', ')}`,
      },
      400,
    );
  }

  // Refused before anything is read
  if (fromDomain === toDomain) {
    return c.json(
      { success: false, error: 'Source and destination domains cannot be the same' },
      400,
    );
  }

  // The source, read ONCE here (v1.38.0): the credential guard uses this
  // record, and transferRoute only confirms it is still the same before
  // writing. A source that has gone is 404 (also one that appears only
  // after this read), one replaced in between 409 ROUTE_SOURCE_CHANGED, an
  // unreadable one 409 ROUTE_RECORD_INVALID (refused here already).
  const existingForTransfer = presentRoute(await getRoute(c.env.ROUTES, fromDomain, path));
  if (!existingForTransfer) {
    throw new HTTPException(404, { message: `Route not found: ${path} on ${fromDomain}` });
  }
  // A transfer cannot CHANGE a target, but it re-publishes it on a different
  // host with a different audience — a link acknowledged for one brand's domain
  // was never acknowledged for another's.
  const transferCredentialParams = credentialTargetParameters(existingForTransfer);
  if (transferCredentialParams.length > 0 && !readCredentialAcknowledgement(body)) {
    return c.json(
      credentialTargetRefusal(transferCredentialParams, "This route's stored target"),
      400,
    );
  }

  // The link leaves its old domain's gallery page right before the move, and
  // arrives without gallery fields (transferRoute), so the new domain's page
  // lists it only when somebody marks it there
  const gallery: GalleryStep = { unlistLater: null };

  /** The audit row, also of a transfer that stopped half-way: then with what is where. */
  const recordTransfer = (incomplete?: IncompleteRouteMove) => {
    try {
      const actor = getActorInfo(c);
      c.executionCtx.waitUntil(
        recordAuditLog(c.env.DB, {
          action: 'transfer',
          domain: toDomain,
          path,
          actorLogin: actor.login,
          actorName: actor.name,
          details: JSON.stringify({
            fromDomain,
            toDomain,
            path,
            ...(incomplete && { incomplete }),
            ...(transferCredentialParams.length > 0
              ? { credentialTargetAcknowledged: transferCredentialParams }
              : {}),
          }),
          ipAddress: c.req.header('CF-Connecting-IP') || null,
        }),
      );
    } catch {
      // executionCtx not available in tests
    }
  };

  try {
    const route = await transferRoute(
      c.env.ROUTES,
      fromDomain,
      toDomain,
      path,
      existingForTransfer,
      async () => {
        gallery.unlistLater = await beforeRouteWrite(
          c.env,
          fromDomain,
          normalizePath(path),
          existingForTransfer,
          null,
        );
      },
    );

    if (!route) {
      throw new HTTPException(404, { message: `Route not found: ${path} on ${fromDomain}` });
    }

    recordTransfer();

    schedulePictureCheck(c, existingForTransfer, route, [
      [fromDomain, normalizePath(path)],
      [toDomain, route.path],
    ]);

    // BOTH domains: the source URL now 404s but still serves cached bytes, and
    // the destination URL may hold a cached 404 from before the transfer.
    purgeRouteUrlIfR2(c, route, fromDomain, path);
    purgeRouteUrlIfR2(c, route, toDomain, path);
    // It arrives unmarked: nothing a link before it left there stays listed
    const { unlistLater } = gallery;
    const noted = await settleGallery(c, toDomain, route, { unlistLater });

    return c.json({ success: true, data: { ...route, ...noted } });
  } catch (error) {
    // As for a migrate
    if (error instanceof UnfinishedRouteMoveError) {
      recordTransfer(error.incomplete);
      purgeRouteUrlIfR2(c, existingForTransfer, fromDomain, path);
      purgeRouteUrlIfR2(c, error.route, toDomain, path);
      return unfinishedMoveAnswer(c, error);
    }
    if (!(error instanceof RouteMoveRefusedError)) throw error;
    return c.json({ success: false, error: error.message }, error.status);
  }
});

/**
 * What normalize-case reports for a route whose read or write failed. The
 * lower-case copy is written before the old record is deleted, so both may be
 * stored; a second run then reports the pair and changes neither.
 */
export const NORMALIZE_CASE_STORAGE_FAILURE =
  'storage failed while it was being moved, so it may exist under both paths: check both';

/** What normalize-case says of a wildcard it moved that is too deep to be found. */
export const NORMALIZE_CASE_TOO_DEEP = `moved, but no address below it finds it: move it to a path with at most ${MAX_WILDCARD_DEPTH} segments before /*`;

/**
 * POST /api/routes/normalize-case - Normalize all route paths to lowercase
 *
 * One-time migration endpoint. Scans all routes across all domains and
 * migrates any routes with non-lowercase paths to their lowercase equivalent.
 * Idempotent — safe to re-run.
 */
adminRoutes.post('/routes/normalize-case', knownRequest([], { noBody: true }), async c => {
  // The readable routes only: an unreadable record's path cannot be known to
  // need lower-casing from its value, and it is never re-keyed (its listing
  // row and the recovery delete are the way to deal with it)
  const { routes: allRoutes } = await listAllDomainRoutes(c.env.ROUTES);
  let migrated = 0;
  let skipped = 0;
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const route of allRoutes) {
    const lowerPath = route.path.toLowerCase();
    if (route.path === lowerPath) {
      skipped++;
      continue;
    }

    // A legacy path that fails the route-path schema must not be re-keyed here
    // either — that would mint a fresh, still-unmanageable key.
    if (!ExistingRoutePathSchema.safeParse(lowerPath).success) {
      errors.push(
        `${routeKey(route.domain, route.path)}: path fails the route-path schema, skipping`,
      );
      continue;
    }

    try {
      const oldKey = routeKey(route.domain, route.path);
      const newKey = routeKey(route.domain, lowerPath);

      // A lower-cased path can be longer in UTF-8 (v1.37.2)
      assertRouteKeyFits(newKey);
      // Present is `!== null`, as migrateRoute checks it: KV returns '' for an
      // empty stored value, which a truthiness check took as a free key, then
      // wrote over it and deleted the source
      const existingLower = await c.env.ROUTES.get(newKey);
      if (existingLower !== null) {
        errors.push(`${oldKey} → ${newKey}: lowercase route already exists, skipping`);
        continue;
      }

      // Strip the domain field (added by listAllDomainRoutes) — it's not part of the stored value
      const { domain: _domain, ...routeWithoutDomain } = route;

      // The exact key must still hold the record listed above (v1.39.0, the
      // migrate/transfer pattern): one deleted in between is not recreated
      // under the new key, and one replaced or made unreadable in between is
      // neither copied over (the new key would carry the stale listed copy)
      // nor deleted. Nothing is written for any of them. Best effort: KV has
      // no compare-and-set, and a change after this read is not seen.
      const current = await getRouteAtExactKey(c.env.ROUTES, route.domain, route.path);
      if (current.status === 'missing') {
        errors.push(`${oldKey}: ROUTE_NOT_FOUND: deleted while being moved, skipping`);
        continue;
      }
      if (
        current.status === 'invalid' ||
        // The listing replaced any stored `domain` field and stripped it, so
        // the fresh value is compared without one too (a legacy record that
        // stored its own `domain` would otherwise never match)
        canonicalJson(withoutDomainField(current.value)) !== canonicalJson(routeWithoutDomain)
      ) {
        errors.push(`${oldKey}: ROUTE_SOURCE_CHANGED: changed while being moved, skipping`);
        continue;
      }

      const migratedRoute = { ...routeWithoutDomain, path: lowerPath, updatedAt: Date.now() };
      // The exact record, checked immediately before it is written (v1.37.2)
      await c.env.ROUTES.put(newKey, serializeStoredRoute(newKey, migratedRoute));
      await c.env.ROUTES.delete(oldKey);
      migrated++;
      // Moved all the same: only under its lowercase key can it be edited, moved or
      // deleted. No address below a wildcard this deep finds it
      if (isStoredWildcardTooDeep(lowerPath))
        warnings.push(`${newKey}: ${NORMALIZE_CASE_TOO_DEEP}`);
    } catch (error) {
      // A refusal's own fixed text; for any other failure a fixed line, never
      // the platform's text, and the class in the log
      const refused = error instanceof HTTPException;
      if (!refused) {
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'normalize-case failed for a route',
            errorName: errorName(error),
          }),
        );
      }
      errors.push(
        `${route.domain}:${route.path}: ${refused ? error.message : NORMALIZE_CASE_STORAGE_FAILURE}`,
      );
    }
  }

  return c.json({ success: true, data: { migrated, skipped, errors, warnings } });
});

/** A stored record without its own `domain` field, which the key already names. */
function withoutDomainField(value: object): Record<string, unknown> {
  const { domain: _domain, ...rest } = value as Record<string, unknown>;
  return rest;
}

/**
 * GET /api/routes/by-target - Find routes by R2 target
 *
 * Returns all R2-type routes that use a specific object: serving it, or
 * showing it as their link-preview image (v1.48.0), labelled by `usage`, with
 * `previewImage: true` on every route that shows it as its link-preview
 * image (also one that serves it). Each route is named by the domain and
 * path of its KV key. `unreadable` counts the stored routes that could not be
 * read: any of them may use the object too.
 *
 * Query parameters:
 * - bucket: a storage bucket name (required; any other name is a 400)
 * - target: R2 object key (required)
 */
adminRoutes.get('/routes/by-target', async c => {
  const bucket = c.req.query('bucket');
  const target = c.req.query('target');

  if (!bucket) {
    return c.json({ success: false, error: 'bucket query parameter is required' }, 400);
  }
  if (!target) {
    return c.json({ success: false, error: 'target query parameter is required' }, 400);
  }
  // A storage bucket only (v1.48.0): no route can use an object elsewhere
  if (!Object.hasOwn(ALL_BUCKET_BINDINGS, bucket)) {
    return c.json({ success: false, error: 'bucket is not a storage bucket' }, 400);
  }

  return c.json({
    success: true,
    data: await lookUpR2Target(c.env.ROUTES, bucket, target),
  });
});

/**
 * Storage API routes
 * Mounted at /api/storage/*
 * Inherits domain restriction, CORS, and auth from parent middleware
 */
adminRoutes.route('/storage', storageRoutes);

/**
 * Analytics API routes
 * Mounted at /api/analytics/*
 * Inherits domain restriction, CORS, and auth from parent middleware
 */
adminRoutes.route('/analytics', analyticsRoutes);

/**
 * Feedback work-queue API routes (v1.26.0)
 * Mounted at /api/feedback/*
 * Inherits domain restriction, CORS, and ADMIN_API_KEY auth from parent middleware
 */
adminRoutes.route('/feedback', feedbackRoutes);

/**
 * QR code API routes (v1.30.0)
 * Mounted at /api/qr/*
 * Inherits domain restriction, CORS, and ADMIN_API_KEY auth from parent middleware
 */
adminRoutes.route('/qr', qrRoutes);

/**
 * Link galleries: each gallery domain's switches, list and preview
 * Mounted at /api/gallery/*
 * Inherits domain restriction, CORS, and ADMIN_API_KEY auth from parent middleware
 */
adminRoutes.route('/gallery', galleryRoutes);
