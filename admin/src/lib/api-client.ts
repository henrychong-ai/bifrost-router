import {
  type BackupFileStatus,
  type BackupHealthResponse,
  BackupHealthResponseSchema,
  capSearchParam,
  type FeedbackItem,
  type FeedbackListParams,
  GALLERY_GROUPS,
  GALLERY_KINDS,
  type GallerySettings,
  type HealthChecks,
  type HealthIssue,
  type InvalidQRRow,
  InvalidQRRowSchema,
  type InvalidRouteRow,
  isInvalidQRRow,
  isInvalidRouteRow,
  type LastBackupInfo,
  MAX_JSON_ANSWER_BYTES,
  type ManifestSummary,
  objectKeySegments,
  pathSegments,
  plainErrorText,
  readErrorEnvelope,
  readUpTo,
  StoredQRCodeSchema,
  type TriageFeedbackInput,
} from '@bifrost/shared';
import { z } from 'zod';
import { env } from '@/env';
import {
  AnswerTooLargeError,
  ApiError,
  DownloadStoppedError,
  MalformedAnswerError,
  OfflineWriteError,
  UNCONFIRMED_ANSWER_STATUS,
} from './api-error';

import {
  DASHBOARD_REQUEST_HEADER,
  DASHBOARD_REQUEST_VALUE,
  MEDIA_ADDRESS_TARGET,
} from './dashboard-request';
import { showGalleryNote } from './gallery-note';

import {
  type AnalyticsQueryParams,
  type AnalyticsSummary,
  AnalyticsSummaryResponseSchema,
  ApiResponseSchema,
  type AuditLog,
  AuditLogsListResponseSchema,
  type AuditQueryParams,
  ClicksListResponseSchema,
  type CreateRouteInput,
  type DownloadStats,
  DownloadStatsResponseSchema,
  DownloadsListResponseSchema,
  type FileDownload,
  type LinkClick,
  type PageView,
  type PaginationMeta,
  type PaginationQueryParams,
  type ProxyRequest,
  ProxyRequestsListResponseSchema,
  type ProxyStats,
  ProxyStatsResponseSchema,
  type QRCode,
  type Route,
  RouteResponseSchema,
  RoutesListResponseSchema,
  type RouteWithDomain,
  RouteWithDomainSchema,
  type SlugStats,
  SlugStatsResponseSchema,
  type UpdateRouteInput,
  ViewsListResponseSchema,
} from './schemas';

// =============================================================================
// API Client Configuration
// =============================================================================

// Every call goes to the dashboard's own origin; nginx (or the Vite dev
// server) adds the admin key there. The dashboard never holds it (v1.39.0).
const API_BASE = env.API_ORIGIN;

// =============================================================================
// Base Fetch Functions
// =============================================================================

/** This computer, as a URL spells it: its API answers without a network. */
const LOCAL_API_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Every API request the dashboard makes (v1.39.0): the caller's request with
 * the dashboard header set last, so no caller can drop it. The server in
 * front of the dashboard adds the admin key only to requests that carry it
 * (`./dashboard-request`), so a request without it is refused there with 403.
 *
 * A write (any method but GET) is refused while the browser is offline
 * (v1.51.7, `OfflineWriteError`): nothing is sent, now or later. `onLine` is
 * `false` only when the browser has no network at all; any other failure is
 * the request's own. A dashboard opened on this computer is reached without a
 * network, so its writes are always sent.
 */
async function apiFetch(url: URL, init: RequestInit = {}): Promise<Response> {
  const isWrite = (init.method ?? 'GET') !== 'GET';
  if (isWrite && navigator.onLine === false && !LOCAL_API_HOSTS.has(url.hostname)) {
    throw new OfflineWriteError();
  }
  const headers = new Headers(init.headers);
  headers.set(DASHBOARD_REQUEST_HEADER, DASHBOARD_REQUEST_VALUE);
  return fetch(url.toString(), { ...init, headers });
}

/**
 * A failed response's error, through the ONE envelope reader the shared
 * client uses too (`readErrorEnvelope`, v1.38.0), so both agree on the code:
 * an UPPER_SNAKE value only (`QR_NOT_FOUND`, `ROUTE_RECORD_INVALID`,
 * `QR_ALREADY_EXISTS`). The dashboard shows the sentence (the message, else
 * `error`) and keeps the code beside it. A body that is not JSON (a plain
 * HTTPException message such as `Route not found: /x`) is shown as its text,
 * cut to a length; an empty one leaves the status to the caller.
 *
 * At most `ERROR_BODY_MAX_BYTES` of it are read (v1.51.2, `readErrorText`).
 * Only a body read to its own end is taken as JSON: the start of a longer one
 * can parse too, and its code would be trusted. A cut body that starts as an
 * object is dropped; any other cut body is shown as its (cut) text.
 */
async function readErrorBody(
  response: Response,
): Promise<{ error?: string | undefined; code?: string | undefined; details?: unknown }> {
  const { text, complete } = await readErrorText(response);
  if (!complete) {
    if (text.trimStart().startsWith('{')) return {};
    const plain = plainErrorText(text);
    return plain === undefined ? {} : { error: plain };
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    const plain = plainErrorText(text);
    return plain === undefined ? {} : { error: plain };
  }
  const envelope = readErrorEnvelope(body);
  if (envelope === null) return {};
  return { error: envelope.text ?? envelope.code, code: envelope.code, details: envelope.details };
}

/** The most of an error body that is read (v1.51.2): an error envelope is far smaller. */
export const ERROR_BODY_MAX_BYTES = 64 * 1024;

/**
 * A failed response's body as text, counted as it streams (v1.51.2): reading
 * stops at `ERROR_BODY_MAX_BYTES` (without waiting to learn whether more would
 * come) and the rest is cancelled unread, so an error answer that never ends,
 * or a huge one, is never held whole. `complete` is true only for a body read
 * to its own end. A body that breaks off part-way gives what arrived, as cut;
 * the request's own signal ends the read through the fetch.
 */
async function readErrorText(response: Response): Promise<{ text: string; complete: boolean }> {
  // No body at all is an empty one
  if (!response.body) return { text: '', complete: true };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let received = 0;
  let complete = false;
  try {
    while (received < ERROR_BODY_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      const kept = value.subarray(0, ERROR_BODY_MAX_BYTES - received);
      received += kept.byteLength;
      text += decoder.decode(kept, { stream: true });
    }
    text += decoder.decode();
  } catch {
    // The body broke off: what arrived is judged as a cut body
  }
  // The rest is never read; not awaited, so a stalled body cannot hold the caller
  if (!complete) void reader.cancel().catch(() => {});
  return { text, complete };
}

/**
 * A successful answer as JSON, read as it arrives and given up once it passes
 * `MAX_JSON_ANSWER_BYTES`. Such a request was answered, but not with anything that could
 * be read, so whether a write was carried out is unknown (`AnswerTooLargeError`).
 * Otherwise it throws as `response.json()` does, for a body that is not JSON or breaks off.
 */
async function readAnswer(response: Response): Promise<unknown> {
  if (!response.body) return response.json();
  const decoder = new TextDecoder();
  let text = '';
  const isWhole = await readUpTo(response.body, MAX_JSON_ANSWER_BYTES, chunk => {
    text += decoder.decode(chunk, { stream: true });
  });
  if (!isWhole) throw new AnswerTooLargeError();
  return JSON.parse(text + decoder.decode());
}

/** A response as JSON, validated, or the ApiError a failed one carries. */
async function fetchApi<T>(
  path: string,
  schema: z.ZodSchema<T>,
  options: RequestInit = {},
): Promise<T> {
  const url = new URL(path, API_BASE);

  const headers = new Headers({ 'Content-Type': 'application/json' });
  // Caller headers win, in any HeadersInit form (a spread would drop a Headers
  // instance or an entry list).
  new Headers(options.headers).forEach((value, name) => headers.set(name, value));
  const response = await apiFetch(url, { ...options, headers });

  if (!response.ok) {
    const error = await readErrorBody(response);
    throw new ApiError(response.status, error.error || `HTTP ${response.status}`, error.details, {
      code: error.code,
    });
  }

  const data: unknown = await readAnswer(response);
  return schema.parse(data);
}

/**
 * A route path or slug (`pathSegments`) or an object key (`objectKeySegments`)
 * as URL path segments (v1.39.0): the shared rules (`@bifrost/shared`), also
 * the API client's. Every key or path in a URL goes through one of them: a raw
 * key's `#`, `?`, backslash or `%2e` would address another object, and a whole
 * value through `encodeURIComponent` carries `%2F`, which the dashboard's /api
 * proxy refuses. An object key is sent exactly or not at all: one with a
 * leading slash, an empty segment or a segment of only dots throws
 * (`UNADDRESSABLE_OBJECT_KEY`), and the page reports that message.
 */
export { objectKeySegments, pathSegments };

/**
 * A stored object as the listing and the details describe it. Declared whole:
 * Zod drops a field that is not, and the dashboard would never see it.
 */
const R2ObjectInfoSchema = z.object({
  key: z.string(),
  size: z.number(),
  etag: z.string(),
  // Absent from an older Worker
  version: z.string().optional(),
  uploaded: z.string(),
  httpMetadata: z
    .object({
      contentType: z.string().optional(),
      cacheControl: z.string().optional(),
      contentDisposition: z.string().optional(),
      contentLanguage: z.string().optional(),
      contentEncoding: z.string().optional(),
    })
    .optional(),
  customMetadata: z.record(z.string(), z.string()).optional(),
  comment: z.string().optional(),
  commentUpdatedBy: z.string().nullable().optional(),
  commentUpdatedAt: z.number().optional(),
  // The note could not be read, which is not "none"
  commentUnreadable: z.literal(true).optional(),
  // Of an upload, rename or move: what went wrong with the note
  noteWarning: z.string().optional(),
});

/** What a write stored: its key for certain, and what else the answer says. */
const StoredObjectSchema = R2ObjectInfoSchema.partial().required({ key: true });
export type StoredObject = z.infer<typeof StoredObjectSchema>;

/**
 * The upload's 2xx answer, read as untrusted data (v1.49.0): only the stored
 * object's key is used. `success` must be `true`, and `data.key` a string.
 */
const UploadAnswerSchema = z.object({
  success: z.literal(true),
  data: StoredObjectSchema,
});

/** The media address's 2xx answer (v1.49.0), read as untrusted data: only `url` is used. */
const MediaAddressAnswerSchema = z.object({
  success: z.literal(true),
  data: z.object({ url: z.string() }),
});

/** The pictures of files that could not be removed, read as untrusted data. */
const PicturesLeftAnswerSchema = z.object({
  success: z.literal(true),
  data: z.object({
    pictures: z.array(
      z.object({ bucket: z.string(), key: z.string(), left: z.enum(['stored', 'cached-copy']) }),
    ),
  }),
});
const PurgeKeyCheckSchema = z.object({
  status: z.enum(['ok', 'refused', 'missing', 'unknown', 'off']),
  zones: z.array(z.string()).optional(),
});
export type PurgeKeyCheck = z.infer<typeof PurgeKeyCheckSchema>;

export type PictureLeft = z.infer<typeof PicturesLeftAnswerSchema>['data']['pictures'][number];

/** How a download is bounded (`storageApi.downloadObject`, v1.49.0). */
export interface DownloadOptions {
  signal?: AbortSignal | undefined;
  /**
   * Read before the body, with the answer's status (v1.51.2): false refuses
   * the answer, its body unread.
   */
  check?: ((headers: Headers, status: number) => boolean) | undefined;
  /** The most bytes read from the body, counted as they stream. */
  maxBytes?: number | undefined;
}

/**
 * The length an answer states for the bytes the page will read, or null: a
 * `Content-Length` of digits only, on an answer with no content coding (or
 * `identity`). Under a coding the stated length is the coded one, and the
 * browser hands the page the decoded bytes, so it says nothing about them.
 */
function statedBodyLength(headers: Headers): number | null {
  const coding = headers.get('Content-Encoding')?.trim().toLowerCase() ?? '';
  if (coding !== '' && coding !== 'identity') return null;
  const stated = headers.get('Content-Length')?.trim() ?? '';
  // A length too large to hold exactly is still larger than any limit
  return /^\d+$/.test(stated) ? Number(stated) : null;
}

/**
 * The body as a Blob, never more than `maxBytes`. Every body is read chunk by
 * chunk and counted as it streams (v1.51.2; before, a body that stated a
 * length within the limit was handed to the browser uncounted, so a missing
 * or lying `Content-Length` decided how much was read). An answer that states
 * a length past the limit is cancelled unread; any body is cancelled as soon
 * as it passes the limit (`DownloadStoppedError('too-large')`), or passes its
 * own stated length, and a body that ends short of that length is refused too
 * (`DownloadStoppedError('wrong-length')`). The request's signal ends the read.
 * A limit that is not a finite number of at least 0 (NaN, Infinity, a
 * negative number) bounds nothing, so the body is cancelled unread and
 * refused as too large: it fails closed.
 */
async function readBounded(response: Response, maxBytes: number): Promise<Blob> {
  const stated = statedBodyLength(response.headers);
  if (!(Number.isFinite(maxBytes) && maxBytes >= 0) || (stated !== null && stated > maxBytes)) {
    await response.body?.cancel().catch(() => {});
    throw new DownloadStoppedError('too-large');
  }
  const type = response.headers.get('Content-Type') ?? '';
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes || (stated !== null && received > stated)) {
        await reader.cancel().catch(() => {});
        throw new DownloadStoppedError(received > maxBytes ? 'too-large' : 'wrong-length');
      }
      chunks.push(value);
    }
  }
  if (stated !== null && received !== stated) throw new DownloadStoppedError('wrong-length');
  return new Blob(chunks, { type });
}

function buildQueryString(params: Record<string, string | number | boolean | undefined>): string {
  const filtered = Object.entries(params).filter(
    (entry): entry is [string, string | number | boolean] => entry[1] !== undefined,
  );
  if (filtered.length === 0) return '';
  return '?' + new URLSearchParams(filtered.map(([k, v]) => [k, String(v)])).toString();
}

/**
 * A route write answered 2xx without confirming it (`success: false`, or no
 * route where one is due; v1.41.2): the server did not refuse the request, so
 * whether the write landed is unknown. The error carries no HTTP status of
 * its own (`UNCONFIRMED_ANSWER_STATUS`), so the route hooks read it as
 * uncertain (`isUncertainAnswer`: they drop what they knew and refetch), and
 * the QR editor marks a route create's retry for the read-back, never as a
 * 4xx refusal that changed nothing.
 */
function unconfirmedRouteWrite(message: string): ApiError {
  return new ApiError(UNCONFIRMED_ANSWER_STATUS, message);
}

/**
 * The one check every route write's 2xx answer passes (v1.41.2): it must say
 * `success`, or the write is unconfirmed ({@link unconfirmedRouteWrite}). The
 * deletes (the ordinary one and the recovery) need nothing more.
 */
function confirmRouteWrite(
  answer: { success: boolean; error?: string | undefined },
  fallback: string,
): void {
  if (!answer.success) throw unconfirmedRouteWrite(answer.error || fallback);
}

/**
 * A route write that answers with the route (create, update, migrate,
 * transfer): {@link confirmRouteWrite}, and the route itself, or the write is
 * unconfirmed.
 */
function confirmedRoute<T>(
  answer: { success: boolean; data?: T | undefined; error?: string | undefined },
  fallback: string,
): T {
  confirmRouteWrite(answer, fallback);
  if (!answer.data) throw unconfirmedRouteWrite(answer.error || fallback);
  return answer.data;
}

// =============================================================================
// Routes API
// =============================================================================

/**
 * A route write: its answer read by `schema`, and the note it may carry about
 * the link's gallery entry shown, which no reader of a route keeps.
 */
async function writeRoute<T>(
  path: string,
  schema: z.ZodSchema<T>,
  options: RequestInit,
): Promise<T> {
  const answer = await fetchApi(path, z.unknown(), options);
  const parsed = schema.parse(answer);
  showGalleryNote(answer);
  return parsed;
}

export const routesApi = {
  /**
   * List all routes for a domain with optional search and pagination
   * @param domain - Optional domain to filter routes (defaults to example.com)
   * @param options - Optional search, limit, and offset parameters
   */
  async list(
    domain?: string,
    options?: { search?: string; limit?: number; offset?: number },
  ): Promise<{
    routes: Route[];
    /**
     * The page's rows for stored records that cannot be read (v1.38.0): only
     * the Routes page shows them (flagged, Delete only); every other reader
     * of `routes` never sees one.
     */
    invalidRoutes: InvalidRouteRow[];
    total: number;
    offset: number;
    hasMore: boolean;
  }> {
    const query = buildQueryString({
      domain,
      // Cut to the API's 2,048-unit bound (v1.38.0), so a long paste still
      // returns results instead of a 400
      search: options?.search === undefined ? undefined : capSearchParam(options.search),
      limit: options?.limit,
      offset: options?.offset,
    });
    const response = await fetchApi(`/api/routes${query}`, RoutesListResponseSchema);
    if (!response.success || !response.data) {
      throw new ApiError(500, response.error || 'Failed to fetch routes');
    }
    const meta = (response.data as Record<string, unknown>)['meta'] as
      | { total?: number; offset?: number; hasMore?: boolean }
      | undefined;
    const routes: Route[] = [];
    const invalidRoutes: InvalidRouteRow[] = [];
    for (const row of response.data.routes) {
      if (isInvalidRouteRow(row)) invalidRoutes.push(row);
      else routes.push(row);
    }
    return {
      routes,
      invalidRoutes,
      total: meta?.total ?? response.data.routes.length,
      offset: meta?.offset ?? 0,
      hasMore: meta?.hasMore ?? false,
    };
  },

  /**
   * Get a single route by path
   * @param path - Route path to get
   * @param domain - Target domain for the route
   */
  async get(path: string, domain?: string): Promise<Route> {
    const query = buildQueryString({ path, domain });
    const response = await fetchApi(`/api/routes${query}`, RouteResponseSchema);
    if (!response.success || !response.data) {
      throw new ApiError(404, response.error || 'Route not found');
    }
    return response.data;
  },

  /**
   * Create a new route
   * @param data - Route configuration
   * @param domain - Target domain for the route. Required: the API refuses a
   *   write that names no domain.
   */
  async create(
    data: CreateRouteInput,
    domain: string,
    acknowledgeCredentialTarget?: boolean,
  ): Promise<Route> {
    const query = buildQueryString({ domain });
    // Request-only override, never part of the stored route — the Worker reads
    // it off the raw body and Zod strips it before KV.
    const response = await writeRoute(`/api/routes${query}`, RouteResponseSchema, {
      method: 'POST',
      body: JSON.stringify(
        acknowledgeCredentialTarget ? { ...data, acknowledgeCredentialTarget } : data,
      ),
    });
    return confirmedRoute(response, 'Failed to create route');
  },

  /**
   * Update an existing route
   * @param path - Route path to update
   * @param data - Update data
   * @param domain - Target domain (required; the route's own in the all-domains view)
   * @param expectedUpdatedAt - The `updatedAt` of the route as loaded (v1.40.0): the
   *   Worker refuses the edit with 409 `ROUTE_SOURCE_CHANGED` if the route has changed since
   */
  async update(
    path: string,
    data: UpdateRouteInput,
    domain: string,
    acknowledgeCredentialTarget?: boolean,
    expectedUpdatedAt?: number,
  ): Promise<Route> {
    const query = buildQueryString({ path, domain });
    const response = await writeRoute(`/api/routes${query}`, RouteResponseSchema, {
      method: 'PUT',
      body: JSON.stringify({
        ...data,
        ...(acknowledgeCredentialTarget && { acknowledgeCredentialTarget }),
        ...(expectedUpdatedAt !== undefined && { expectedUpdatedAt }),
      }),
    });
    return confirmedRoute(response, 'Failed to update route');
  },

  /**
   * Delete a route
   * @param path - Route path to delete (the stored key's own path for a recovery)
   * @param domain - Target domain (required; the route's own in the all-domains view)
   */
  async delete(
    path: string,
    domain: string,
    options: { recoverInvalid?: boolean } = {},
  ): Promise<void> {
    // `recoverInvalid` (v1.38.0): delete the record at EXACTLY this key, only
    // when it cannot be read — the recovery for a listed unreadable record,
    // whose path may not round-trip through the ordinary delete's normalising
    const query = buildQueryString({
      path,
      domain,
      ...(options.recoverInvalid ? { recover: 'invalid' } : {}),
    });
    const response = await writeRoute(
      `/api/routes${query}`,
      z.object({ success: z.boolean(), error: z.string().optional() }),
      { method: 'DELETE' },
    );
    // A 2xx saying `success: false` confirms nothing (v1.41.2): it was taken
    // as a delete before
    confirmRouteWrite(
      response,
      options.recoverInvalid ? 'Failed to delete the unreadable record' : 'Failed to delete route',
    );
  },

  /**
   * Migrate a route to a new path, with the rest of an edit in the same write
   * @param oldPath - Current route path
   * @param newPath - New route path
   * @param domain - Target domain
   * @param updates - Other changed fields, applied to the moved record
   * @param acknowledgeCredentialTarget - Set only after the credential confirmation
   */
  async migrate(
    oldPath: string,
    newPath: string,
    domain: string,
    updates: UpdateRouteInput = {},
    acknowledgeCredentialTarget?: boolean,
    expectedUpdatedAt?: number,
  ): Promise<Route> {
    const query = buildQueryString({ oldPath, newPath, domain });
    // The rest of the edit goes in the same request (v1.38.0): the Worker
    // writes the moved record once, with the updates merged, so a second
    // write to the new key can never be lost to KV's one-write-per-second
    // limit. No updates: no body, the record moves unedited.
    const body = {
      ...updates,
      ...(acknowledgeCredentialTarget ? { acknowledgeCredentialTarget } : {}),
      // The source's updatedAt as loaded (v1.40.0): a route changed since is
      // refused (409 ROUTE_SOURCE_CHANGED) and nothing moves
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
    };
    const response = await writeRoute(`/api/routes/migrate${query}`, RouteResponseSchema, {
      method: 'POST',
      ...(Object.keys(body).length > 0 ? { body: JSON.stringify(body) } : {}),
    });
    return confirmedRoute(response, 'Failed to migrate route');
  },

  /**
   * Transfer a route to a different domain
   * @param path - Route path
   * @param fromDomain - Current domain
   * @param toDomain - Target domain
   */
  async transfer(
    path: string,
    fromDomain: string,
    toDomain: string,
    acknowledgeCredentialTarget?: boolean,
  ): Promise<Route> {
    const response = await writeRoute(`/api/routes/transfer`, RouteResponseSchema, {
      method: 'POST',
      // A transfer re-publishes the target to a new audience, so it needs its
      // own acknowledgement.
      body: JSON.stringify({
        path,
        fromDomain,
        toDomain,
        ...(acknowledgeCredentialTarget ? { acknowledgeCredentialTarget } : {}),
      }),
    });
    return confirmedRoute(response, 'Failed to transfer route');
  },

  /**
   * Find routes by R2 target (bucket + key). `unreadable` counts the stored
   * routes that could not be read, any of which may use the object too (0 from
   * an older Worker, which does not say).
   * @param bucket - R2 bucket name
   * @param target - R2 object key
   */
  async byTarget(
    bucket: string,
    target: string,
  ): Promise<{ routes: RouteWithDomain[]; unreadable: number }> {
    const query = buildQueryString({ bucket, target });
    const response = await fetchApi(
      `/api/routes/by-target${query}`,
      ApiResponseSchema(
        z.object({ routes: z.array(RouteWithDomainSchema), unreadable: z.number().default(0) }),
      ),
    );
    if (!response.success || !response.data) {
      throw new ApiError(500, response.error || 'Failed to fetch routes by target');
    }
    return response.data;
  },
};

// =============================================================================
// Analytics API
// =============================================================================

export const analyticsApi = {
  /**
   * Get analytics summary for dashboard
   */
  async summary(params: AnalyticsQueryParams = {}): Promise<AnalyticsSummary> {
    const query = buildQueryString(params as Record<string, string | number | boolean | undefined>);
    const response = await fetchApi(
      `/api/analytics/summary${query}`,
      AnalyticsSummaryResponseSchema,
    );
    if (!response.success || !response.data) {
      throw new ApiError(500, response.error || 'Failed to fetch analytics summary');
    }
    return response.data;
  },

  /**
   * Get paginated list of link clicks
   */
  async clicks(params: PaginationQueryParams = {}): Promise<{
    items: LinkClick[];
    meta: PaginationMeta;
  }> {
    const query = buildQueryString(params as Record<string, string | number | undefined>);
    const response = await fetchApi(`/api/analytics/clicks${query}`, ClicksListResponseSchema);
    if (!response.success) {
      throw new ApiError(500, response.error || 'Failed to fetch clicks');
    }
    return {
      items: response.data,
      meta: response.meta,
    };
  },

  /**
   * Get paginated list of page views
   */
  async views(params: PaginationQueryParams = {}): Promise<{
    items: PageView[];
    meta: PaginationMeta;
  }> {
    const query = buildQueryString(params as Record<string, string | number | undefined>);
    const response = await fetchApi(`/api/analytics/views${query}`, ViewsListResponseSchema);
    if (!response.success) {
      throw new ApiError(500, response.error || 'Failed to fetch views');
    }
    return {
      items: response.data,
      meta: response.meta,
    };
  },

  /**
   * Get statistics for a specific slug
   */
  async slugStats(slug: string, params: AnalyticsQueryParams = {}): Promise<SlugStats> {
    const query = buildQueryString(params as Record<string, string | number | undefined>);
    const response = await fetchApi(
      `/api/analytics/clicks/${pathSegments(slug)}${query}`,
      SlugStatsResponseSchema,
    );
    if (!response.success || !response.data) {
      throw new ApiError(404, response.error || 'Slug not found');
    }
    return response.data;
  },

  /**
   * Get paginated list of file downloads
   */
  async downloads(params: PaginationQueryParams = {}): Promise<{
    items: FileDownload[];
    meta: PaginationMeta;
  }> {
    const query = buildQueryString(params as Record<string, string | number | undefined>);
    const response = await fetchApi(
      `/api/analytics/downloads${query}`,
      DownloadsListResponseSchema,
    );
    if (!response.success) {
      throw new ApiError(500, response.error || 'Failed to fetch downloads');
    }
    return {
      items: response.data,
      meta: response.meta,
    };
  },

  /**
   * Get statistics for a specific download path
   */
  async downloadStats(path: string, params: AnalyticsQueryParams = {}): Promise<DownloadStats> {
    const query = buildQueryString(params as Record<string, string | number | undefined>);
    const response = await fetchApi(
      `/api/analytics/downloads/${pathSegments(path)}${query}`,
      DownloadStatsResponseSchema,
    );
    if (!response.success || !response.data) {
      throw new ApiError(404, response.error || 'Download path not found');
    }
    return response.data;
  },

  /**
   * Get paginated list of proxy requests
   */
  async proxyRequests(params: PaginationQueryParams = {}): Promise<{
    items: ProxyRequest[];
    meta: PaginationMeta;
  }> {
    const query = buildQueryString(params as Record<string, string | number | undefined>);
    const response = await fetchApi(
      `/api/analytics/proxy${query}`,
      ProxyRequestsListResponseSchema,
    );
    if (!response.success) {
      throw new ApiError(500, response.error || 'Failed to fetch proxy requests');
    }
    return {
      items: response.data,
      meta: response.meta,
    };
  },

  /**
   * Get statistics for a specific proxy path
   */
  async proxyStats(path: string, params: AnalyticsQueryParams = {}): Promise<ProxyStats> {
    const query = buildQueryString(params as Record<string, string | number | undefined>);
    const response = await fetchApi(
      `/api/analytics/proxy/${pathSegments(path)}${query}`,
      ProxyStatsResponseSchema,
    );
    if (!response.success || !response.data) {
      throw new ApiError(404, response.error || 'Proxy path not found');
    }
    return response.data;
  },

  /**
   * Get paginated list of audit logs
   */
  async auditLogs(params: AuditQueryParams = {}): Promise<{
    items: AuditLog[];
    meta: PaginationMeta;
  }> {
    const query = buildQueryString(params as Record<string, string | number | undefined>);
    const response = await fetchApi(`/api/analytics/audit${query}`, AuditLogsListResponseSchema);
    if (!response.success) {
      throw new ApiError(500, response.error || 'Failed to fetch audit logs');
    }
    return {
      items: response.data,
      meta: response.meta,
    };
  },
};

// =============================================================================
// Backup API
// =============================================================================

export const backupApi = {
  /**
   * Get backup health status
   * Backend always returns 200 — health status conveyed via JSON body field
   */
  async health(): Promise<BackupHealthResponse> {
    const url = new URL('/api/backups/health', API_BASE);

    const response = await apiFetch(url, {
      headers: { 'Content-Type': 'application/json' },
    });

    if (!response.ok) {
      const error = await readErrorBody(response);
      throw new ApiError(response.status, error.error || `HTTP ${response.status}`);
    }

    const data: unknown = await readAnswer(response);
    return BackupHealthResponseSchema.parse(data);
  },
};

// =============================================================================
// Backup Health Types: one definition in `@bifrost/shared` (v1.38.0), the
// schemas the Worker builds the answer with
// =============================================================================

export type {
  BackupFileStatus,
  BackupHealthResponse,
  HealthChecks,
  HealthIssue,
  LastBackupInfo,
  ManifestSummary,
};

// =============================================================================
// Metadata API
// =============================================================================

export interface OpenGraphData {
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
  url: string | null;
}

const OpenGraphResponseSchema = z.object({
  success: z.boolean(),
  data: z
    .object({
      title: z.string().nullable(),
      description: z.string().nullable(),
      image: z.string().nullable(),
      siteName: z.string().nullable(),
      url: z.string().nullable(),
    })
    .optional(),
  error: z.string().optional(),
});

export const metadataApi = {
  /**
   * Fetch Open Graph metadata for a URL
   * @param url - URL to fetch metadata from
   */
  async getOpenGraph(url: string): Promise<OpenGraphData> {
    const query = buildQueryString({ url });
    const response = await fetchApi(`/api/metadata/og${query}`, OpenGraphResponseSchema);
    if (!response.success || !response.data) {
      throw new ApiError(400, response.error || 'Failed to fetch metadata');
    }
    return response.data;
  },
};

// =============================================================================
// Storage API Types
// =============================================================================

export type R2ObjectInfo = z.infer<typeof R2ObjectInfoSchema>;

export interface R2ListResponse {
  objects: R2ObjectInfo[];
  truncated: boolean;
  cursor?: string;
  delimitedPrefixes: string[];
  /** Offset-mode pagination metadata (v1.29.0) — present when offset is sent. */
  meta?: {
    total: number;
    count: number;
    offset: number;
    limit: number;
    hasMore: boolean;
    /** False when the folder exceeds the materialise cap; absent from older servers. */
    totalIsExact?: boolean;
  };
  /** Offset mode: folder exceeds the materialise cap; total is a floor (first N). */
  capped?: boolean;
}

export interface StorageListParams {
  prefix?: string;
  cursor?: string;
  /** Offset-mode pagination (v1.29.0); mutually exclusive with cursor. */
  offset?: number;
  limit?: number;
  delimiter?: string;
}

export interface R2MetadataUpdate {
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  /** The version the update is for */
  expectedVersion?: string | undefined;
}

export interface R2BucketInfo {
  name: string;
  access: 'read-write' | 'read-only';
}

// =============================================================================
// Storage API
// =============================================================================

export const storageApi = {
  /**
   * List all available R2 buckets
   */
  async listBuckets(): Promise<R2BucketInfo[]> {
    const response = await fetchApi(
      '/api/storage/buckets',
      z.object({
        success: z.boolean(),
        data: z.object({
          buckets: z.array(
            z.object({
              name: z.string(),
              access: z.enum(['read-write', 'read-only']),
            }),
          ),
        }),
      }),
    );
    return response.data.buckets;
  },

  /**
   * List objects in a bucket with optional prefix filtering
   */
  async listObjects(bucket: string, params?: StorageListParams): Promise<R2ListResponse> {
    const query = buildQueryString({
      prefix: params?.prefix,
      cursor: params?.cursor,
      offset: params?.offset,
      limit: params?.limit,
      delimiter: params?.delimiter,
    });
    const response = await fetchApi(
      `/api/storage/${encodeURIComponent(bucket)}/objects${query}`,
      z.object({
        success: z.boolean(),
        data: z.object({
          objects: z.array(R2ObjectInfoSchema),
          truncated: z.boolean(),
          cursor: z.string().optional(),
          delimitedPrefixes: z.array(z.string()),
          // Offset-mode pagination metadata (v1.29.0). Must be declared or Zod
          // strips it from the parsed result, leaving the dashboard with no meta.
          meta: z
            .object({
              total: z.number(),
              count: z.number(),
              offset: z.number(),
              limit: z.number(),
              hasMore: z.boolean(),
              // False when the folder exceeds the materialise cap. Declared
              // here too, or Zod strips it before the page reads it.
              totalIsExact: z.boolean().optional(),
            })
            .optional(),
          capped: z.boolean().optional(),
        }),
      }),
    );
    return response.data;
  },

  /**
   * Get metadata for a specific object. `signal` aborts the request (the
   * preview image maker closing, v1.49.0).
   */
  async getObjectMeta(bucket: string, key: string, signal?: AbortSignal): Promise<R2ObjectInfo> {
    const response = await fetchApi(
      `/api/storage/${encodeURIComponent(bucket)}/meta/${objectKeySegments(key)}`,
      z.object({
        success: z.literal(true),
        data: R2ObjectInfoSchema,
      }),
      signal ? { signal } : {},
    );
    return response.data;
  },

  /** Whether Cloudflare takes the key of the automatic cache purges. */
  async purgeCheck(): Promise<PurgeKeyCheck> {
    const response = await fetchApi(
      '/api/storage/purge-check',
      z.object({ success: z.literal(true), data: PurgeKeyCheckSchema }),
    );
    return response.data;
  },

  /**
   * The pictures of files that are gone which the Worker could not remove: their
   * removal runs after the answer to the write, so no write can say it.
   */
  async picturesLeft(): Promise<PictureLeft[]> {
    const response = await fetchApi('/api/storage/pictures-left', PicturesLeftAnswerSchema);
    return response.data.pictures;
  },

  /**
   * Download an object as a blob. `signal` aborts the request and the reading
   * of its body (v1.47.0: the QR logo download's time limit). For the preview
   * image maker (v1.49.0): `check` reads the answer's headers and status
   * before the body and refuses it with `DownloadStoppedError('refused')`,
   * cancelling the body unread; `maxBytes` bounds the body (`readBounded`:
   * one that states a length past it is cancelled unread, and every body is
   * counted as it streams, against the limit and its own stated length) with
   * `DownloadStoppedError('too-large')` or `('wrong-length')`. A refusal
   * carries its code; its body is read only up to `ERROR_BODY_MAX_BYTES`.
   */
  async downloadObject(bucket: string, key: string, options: DownloadOptions = {}): Promise<Blob> {
    const url = new URL(
      `/api/storage/${encodeURIComponent(bucket)}/objects/${objectKeySegments(key)}`,
      API_BASE,
    );

    const response = await apiFetch(url, options.signal ? { signal: options.signal } : {});

    if (!response.ok) {
      const error = await readErrorBody(response);
      throw new ApiError(response.status, error.error || `HTTP ${response.status}`, undefined, {
        code: error.code,
      });
    }

    if (options.check && !options.check(response.headers, response.status)) {
      await response.body?.cancel().catch(() => {});
      throw new DownloadStoppedError('refused');
    }
    if (options.maxBytes === undefined) return response.blob();
    return readBounded(response, options.maxBytes);
  },

  /**
   * A signed address of one film, for the preview image maker's `<video>`
   * (v1.49.0): a same-origin path of the storage download plus `?media=`,
   * valid 120 seconds. The 2xx answer must carry a `url` of exactly the shape
   * the dashboard gate admits (`MEDIA_ADDRESS_TARGET`), else
   * `MalformedAnswerError`: nothing else is ever given to a media element. A
   * refusal carries its code. The address is never logged.
   */
  async mediaAddress(bucket: string, key: string, signal?: AbortSignal): Promise<string> {
    const url = new URL(`/api/storage/${encodeURIComponent(bucket)}/media-address`, API_BASE);
    const response = await apiFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
      ...(signal && { signal }),
    });
    if (!response.ok) {
      const error = await readErrorBody(response);
      throw new ApiError(response.status, error.error || `HTTP ${response.status}`, undefined, {
        code: error.code,
      });
    }
    let data: unknown;
    try {
      data = await readAnswer(response);
    } catch {
      throw new MalformedAnswerError();
    }
    const parsed = MediaAddressAnswerSchema.safeParse(data);
    if (!parsed.success || !MEDIA_ADDRESS_TARGET.test(parsed.data.data.url)) {
      throw new MalformedAnswerError();
    }
    return parsed.data.data.url;
  },

  /**
   * Upload a file to a bucket. The 2xx answer must name the stored object
   * (`{ success: true, data: { key } }`), else `MalformedAnswerError`
   * (v1.49.0): an answer of another shape is an error, never a success.
   * `signal` aborts the request (the preview image maker closing). A refusal
   * carries its code (`STORE_OBJECT_EXISTS`, `STORE_PREVIEW_IMAGE_IN_USE`).
   */
  async uploadObject(
    bucket: string,
    file: File,
    key: string,
    options?: {
      overwrite?: boolean;
      /** The key of the file in this bucket the upload is the picture of. */
      pictureOf?: string;
      expectedVersion?: string | undefined;
      signal?: AbortSignal | undefined;
    },
  ): Promise<StoredObject> {
    const url = new URL(`/api/storage/${encodeURIComponent(bucket)}/upload`, API_BASE);

    const formData = new FormData();
    formData.append('file', file);
    formData.append('key', key);
    if (options?.overwrite) {
      formData.append('overwrite', 'true');
    }
    // The version this upload replaces: another one there is refused
    if (options?.expectedVersion !== undefined) {
      formData.append('expectedVersion', options.expectedVersion);
    }
    if (options?.pictureOf !== undefined) formData.append('pictureOf', options.pictureOf);

    const response = await apiFetch(url, {
      method: 'POST',
      body: formData,
      ...(options?.signal && { signal: options.signal }),
    });

    if (!response.ok) {
      const error = await readErrorBody(response);
      throw new ApiError(response.status, error.error || `HTTP ${response.status}`, undefined, {
        code: error.code,
      });
    }

    let data: unknown;
    try {
      data = await readAnswer(response);
    } catch {
      throw new MalformedAnswerError();
    }
    const parsed = UploadAnswerSchema.safeParse(data);
    if (!parsed.success) throw new MalformedAnswerError();
    return parsed.data.data;
  },

  /**
   * Delete an object from a bucket; with `expectedVersion` only that version of
   * it
   */
  async deleteObject(bucket: string, key: string, expectedVersion?: string): Promise<void> {
    const query = buildQueryString({ expectedVersion });
    await fetchApi(
      `/api/storage/${encodeURIComponent(bucket)}/objects/${objectKeySegments(key)}${query}`,
      z.object({
        success: z.literal(true),
      }),
      { method: 'DELETE' },
    );
  },

  /**
   * Rename/move an object within a bucket
   */
  async renameObject(bucket: string, oldKey: string, newKey: string): Promise<StoredObject> {
    const response = await fetchApi(
      `/api/storage/${encodeURIComponent(bucket)}/rename`,
      z.object({
        success: z.literal(true),
        data: StoredObjectSchema,
      }),
      {
        method: 'POST',
        body: JSON.stringify({ oldKey, newKey }),
      },
    );
    return response.data;
  },

  /**
   * Move an object to a different bucket
   */
  async moveObject(
    bucket: string,
    key: string,
    destinationBucket: string,
    destinationKey?: string,
  ): Promise<StoredObject> {
    const response = await fetchApi(
      `/api/storage/${encodeURIComponent(bucket)}/move`,
      z.object({
        success: z.literal(true),
        data: StoredObjectSchema,
      }),
      {
        method: 'POST',
        body: JSON.stringify({ key, destinationBucket, destinationKey }),
      },
    );
    return response.data;
  },

  /**
   * Update object HTTP metadata
   */
  async updateObjectMetadata(
    bucket: string,
    key: string,
    metadata: R2MetadataUpdate,
  ): Promise<StoredObject> {
    const response = await fetchApi(
      `/api/storage/${encodeURIComponent(bucket)}/metadata/${objectKeySegments(key)}`,
      z.object({
        success: z.literal(true),
        data: StoredObjectSchema,
      }),
      {
        method: 'PUT',
        body: JSON.stringify(metadata),
      },
    );
    return response.data;
  },

  /**
   * Set or clear an object's free-text comment / note. Pass null (or '') to clear.
   * `expectedComment` is the note the person saw, null for none: another one
   * there is not replaced.
   */
  async setComment(
    bucket: string,
    key: string,
    comment: string | null,
    expectedComment: string | null,
  ): Promise<{
    bucket: string;
    key: string;
    comment: string | null;
    commentUpdatedBy: string | null;
    commentUpdatedAt: number | null;
  }> {
    const response = await fetchApi(
      `/api/storage/${encodeURIComponent(bucket)}/comment/${objectKeySegments(key)}`,
      z.object({
        success: z.literal(true),
        data: z.object({
          bucket: z.string(),
          key: z.string(),
          comment: z.string().nullable(),
          commentUpdatedBy: z.string().nullable(),
          commentUpdatedAt: z.number().nullable(),
        }),
      }),
      {
        method: 'PUT',
        body: JSON.stringify({ comment, expectedComment }),
      },
    );
    return response.data;
  },

  /**
   * Purge CDN cache for an R2 object
   */
  async purgeCache(bucket: string, key: string): Promise<PurgeCacheResult> {
    const response = await fetchApi(
      `/api/storage/${encodeURIComponent(bucket)}/purge-cache/${objectKeySegments(key)}`,
      z.object({
        success: z.boolean(),
        data: z
          .object({
            purged: z.number(),
            failed: z.number(),
            urls: z.array(z.string()),
            // Absent from an older Worker: read as complete
            routeDiscoveryComplete: z.boolean().optional(),
          })
          .optional(),
        error: z.string().optional(),
      }),
      { method: 'POST' },
    );
    if (!response.data) throw new ApiError(500, response.error || 'Failed to purge cache');
    return {
      purged: response.data.purged,
      failed: response.data.failed,
      urls: response.data.urls,
      routeDiscoveryComplete: response.data.routeDiscoveryComplete ?? true,
    };
  },
};

/**
 * The answer of a manual cache purge. `routeDiscoveryComplete` is false when
 * the Worker could not list the routes serving the object (v1.38.0): the URLs
 * it knew without them were still purged, but a route URL may still serve the
 * old bytes until its max-age.
 */
export interface PurgeCacheResult {
  purged: number;
  failed: number;
  urls: string[];
  routeDiscoveryComplete: boolean;
}

// =============================================================================
// Feedback API
// =============================================================================

// FeedbackItem is a plain TS interface in @bifrost/shared (not a zod schema), so
// the response is validated structurally (success/error) and the data passed
// through — the same pattern storageApi uses for its R2 payloads.
const FeedbackEnvelopeSchema = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().optional(),
});

export const feedbackApi = {
  /** List feedback (the single admin sees all). */
  async list(params?: FeedbackListParams): Promise<{ feedback: FeedbackItem[]; total: number }> {
    const query = buildQueryString((params ?? {}) as Record<string, string | number | undefined>);
    const response = await fetchApi(`/api/feedback${query}`, FeedbackEnvelopeSchema);
    if (!response.success || !response.data) {
      throw new ApiError(500, response.error || 'Failed to fetch feedback');
    }
    return response.data as { feedback: FeedbackItem[]; total: number };
  },

  /** Fetch a single feedback item. */
  async get(id: string): Promise<FeedbackItem> {
    const response = await fetchApi(
      `/api/feedback/${encodeURIComponent(id)}`,
      FeedbackEnvelopeSchema,
    );
    if (!response.success || !response.data) {
      throw new ApiError(404, response.error || 'Feedback not found');
    }
    return response.data as FeedbackItem;
  },

  /** Submit feedback (multipart — screenshots + capture bundle + fields). */
  async submit(formData: FormData): Promise<FeedbackItem> {
    const url = new URL('/api/feedback', API_BASE);
    const response = await apiFetch(url, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      const error = await readErrorBody(response);
      throw new ApiError(response.status, error.error || `HTTP ${response.status}`);
    }
    const data: unknown = await readAnswer(response);
    return (data as { data: FeedbackItem }).data;
  },

  /** Apply a triage patch. */
  async triage(id: string, patch: TriageFeedbackInput): Promise<FeedbackItem> {
    const response = await fetchApi(
      `/api/feedback/${encodeURIComponent(id)}`,
      FeedbackEnvelopeSchema,
      { method: 'PATCH', body: JSON.stringify(patch) },
    );
    if (!response.success || !response.data) {
      throw new ApiError(400, response.error || 'Failed to update feedback');
    }
    return response.data as FeedbackItem;
  },

  /** Delete a feedback item (cascades its R2 artifacts). */
  async remove(id: string): Promise<void> {
    await fetchApi(
      `/api/feedback/${encodeURIComponent(id)}`,
      z.object({ success: z.boolean(), error: z.string().optional() }),
      { method: 'DELETE' },
    );
  },

  /** Download an item-owned attachment (screenshot or capture bundle) as a blob. */
  async attachment(id: string, key: string): Promise<Blob> {
    const url = new URL(
      `/api/feedback/${encodeURIComponent(id)}/attachment/${objectKeySegments(key)}`,
      API_BASE,
    );
    const response = await apiFetch(url);
    if (!response.ok) {
      const error = await readErrorBody(response);
      throw new ApiError(response.status, error.error || `HTTP ${response.status}`);
    }
    return response.blob();
  },
};

// =============================================================================
// QR codes API (v1.30.0)
// =============================================================================
// Response schemas live here (not lib/schemas.ts) because they are thin
// envelope wrappers around the shared record shape, single-sourced in
// @bifrost/shared. QR responses are checked with the TOLERANT stored shape the Worker reads
// records with (`StoredQRCodeSchema`, v1.38.0), not the write schema: a code
// saved under earlier limits (a longer description, more tags) lists, renders
// and opens. Today's limits stay on what a write sends.
export const QRItemResponseSchema = z.object({
  success: z.boolean(),
  data: StoredQRCodeSchema.optional(),
  error: z.string().optional(),
});

export const QRListResponseSchema = z.object({
  success: z.boolean(),
  // A record that cannot be read is listed as a minimal row (v1.38.0)
  data: z.array(z.union([InvalidQRRowSchema, StoredQRCodeSchema])).optional(),
  error: z.string().optional(),
  meta: z
    .object({
      total: z.number(),
      count: z.number(),
      offset: z.number(),
      limit: z.number(),
      hasMore: z.boolean(),
    })
    .optional(),
});

export interface QrQueryParams {
  domain?: string;
  type?: string;
  tag?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface QRListMeta {
  total: number;
  count: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

export const qrApi = {
  /**
   * One list page: the readable codes, the rows for stored records that
   * cannot be read (v1.38.0: shown flagged, Delete only), and the meta.
   */
  async list(
    params: QrQueryParams = {},
  ): Promise<{ items: QRCode[]; invalid?: InvalidQRRow[]; meta: QRListMeta }> {
    const query = {
      ...params,
      search: params.search === undefined ? undefined : capSearchParam(params.search),
    };
    const response = await fetchApi(`/api/qr${buildQueryString(query)}`, QRListResponseSchema);
    if (!response.success || !response.data || !response.meta) {
      throw new ApiError(500, response.error || 'Failed to fetch QR codes');
    }
    const items: QRCode[] = [];
    const invalid: InvalidQRRow[] = [];
    for (const row of response.data) {
      if (isInvalidQRRow(row)) invalid.push(row);
      else items.push(row);
    }
    return { items, invalid, meta: response.meta };
  },

  async get(id: string, domain?: string): Promise<QRCode> {
    const response = await fetchApi(
      `/api/qr/${encodeURIComponent(id)}${buildQueryString({ domain })}`,
      QRItemResponseSchema,
    );
    if (!response.success || !response.data) {
      throw new ApiError(404, response.error || 'QR code not found');
    }
    return response.data;
  },

  async create(input: Record<string, unknown>, domain: string): Promise<QRCode> {
    const response = await fetchApi(
      `/api/qr${buildQueryString({ domain })}`,
      QRItemResponseSchema,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    if (!response.success || !response.data) {
      throw new ApiError(400, response.error || 'Failed to create QR code');
    }
    return response.data;
  },

  async update(id: string, input: Record<string, unknown>, domain: string): Promise<QRCode> {
    const response = await fetchApi(
      `/api/qr/${encodeURIComponent(id)}${buildQueryString({ domain })}`,
      QRItemResponseSchema,
      {
        method: 'PUT',
        body: JSON.stringify(input),
      },
    );
    if (!response.success || !response.data) {
      throw new ApiError(400, response.error || 'Failed to update QR code');
    }
    return response.data;
  },

  /**
   * Delete a code. Resolves with the deleted record's `createdAt` (v1.38.0),
   * naming the incarnation removed, for the dashboard's tombstone; absent
   * when the record could not be read.
   */
  async delete(id: string, domain: string): Promise<{ createdAt?: number | undefined }> {
    const response = await fetchApi(
      `/api/qr/${encodeURIComponent(id)}${buildQueryString({ domain })}`,
      z.object({
        success: z.boolean(),
        data: z
          .object({ deleted: z.literal(true), id: z.string(), createdAt: z.number().optional() })
          .optional(),
      }),
      { method: 'DELETE' },
    );
    return { createdAt: response.data?.createdAt };
  },
};

// =============================================================================
// Combined API Export
// =============================================================================

/**
 * The engineering changelog, fetched from the AUTHENTICATED `GET /api/changelog`
 * route.
 *
 * It used to be `import '../../../CHANGELOG.md?raw'` in the page, which
 * compiled the whole document into a JS chunk under `/assets` — served with no
 * credential check, so every release note was readable by anyone who could
 * reach the dashboard host. ⚠️ Never re-import the markdown into this bundle;
 * `pnpm run check` fails the build if a release heading reappears under
 * `admin/dist`.
 *
 * Deliberately not routed through `fetchApi`, which parses JSON: the body is
 * `text/markdown`.
 */
export const changelogApi = {
  async get(): Promise<string> {
    const url = new URL('/api/changelog', API_BASE);
    const response = await apiFetch(url);
    if (!response.ok) {
      const error = await readErrorBody(response);
      throw new ApiError(response.status, error.error || `HTTP ${response.status}`);
    }
    return response.text();
  },
};

// =============================================================================
// Link galleries
// =============================================================================

const GallerySettingsSchema = z.object({ enabled: z.boolean(), indexable: z.boolean() });
const GallerySchema = z.object({
  domain: z.string(),
  settings: GallerySettingsSchema,
  rootLinkEnabled: z.boolean(),
  links: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      description: z.string().nullable(),
      group: z.enum(GALLERY_GROUPS),
      kind: z.enum(GALLERY_KINDS),
      featured: z.boolean(),
    }),
  ),
  omitted: z.number(),
  pending: z.number(),
});
export type Gallery = z.infer<typeof GallerySchema>;

const answerOf = <T>(data: z.ZodSchema<T>) => z.object({ success: z.literal(true), data });

export const galleryApi = {
  async list(): Promise<Gallery[]> {
    const schema = answerOf(z.object({ galleries: z.array(GallerySchema) }));
    return (await fetchApi('/api/gallery', schema)).data.galleries;
  },

  /** The page a visitor of `domain` would get; `sample` when its links are made up. */
  async preview(domain: string): Promise<{ domain: string; html: string; sample: boolean }> {
    const schema = answerOf(
      z.object({ domain: z.string(), html: z.string(), sample: z.boolean() }),
    );
    const query = buildQueryString({ domain });
    return (await fetchApi(`/api/gallery/preview${query}`, schema)).data;
  },

  async updateSettings(
    domain: string,
    changes: Partial<GallerySettings>,
  ): Promise<GallerySettings> {
    const query = buildQueryString({ domain });
    const response = await fetchApi(
      `/api/gallery/settings${query}`,
      answerOf(GallerySettingsSchema),
      { method: 'PUT', body: JSON.stringify(changes) },
    );
    return response.data;
  },
};

export const api = {
  routes: routesApi,
  analytics: analyticsApi,
  backup: backupApi,
  changelog: changelogApi,
  metadata: metadataApi,
  storage: storageApi,
  feedback: feedbackApi,
  qr: qrApi,
  gallery: galleryApi,
};

export { ApiError };
