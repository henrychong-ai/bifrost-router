/**
 * EdgeRouterClient - HTTP client for Bifrost Admin API
 *
 * This client wraps the Admin API endpoints and is used by the
 * MCP server.
 */

import { type ErrorEnvelope, plainErrorText, readErrorEnvelope } from './error-envelope.js';
import { isRecord } from './guards.js';
import { objectKeySegments, pathSegments } from './path-segments.js';
import type { InvalidQRRow, QRCode } from './qr.js';
import { type AuditLogAttributionPage, AuditLogAttributionPageSchema } from './schemas.js';
import type { InvalidRouteRow } from './stored-route.js';
import type {
  AnalyticsQueryOptions,
  AnalyticsSummary,
  CreateRouteInput,
  LinkClick,
  PageView,
  PaginatedResponse,
  R2BucketsResponse,
  R2CommentUpdateResult,
  R2ListObjectsParams,
  R2ListResponse,
  R2ObjectInfo,
  R2UpdateMetadataParams,
  R2UploadResponse,
  Route,
  RouteByTarget,
  SlugStats,
  UpdateRouteInput,
} from './types.js';

/**
 * The Admin API's response envelope as the client reads it (v1.38.0): the
 * body is read as unknown and must be a JSON object; `success` counts only
 * when it is `true`, and `meta` only when it is an object. Anything else reads
 * as a parse failure. The error fields go through the one reader the
 * dashboard uses too ({@link readErrorEnvelope}): a code is an UPPER_SNAKE
 * value only. The `data` payload is the endpoint's own documented contract
 * and is passed on as the caller's declared type, as before.
 */
interface ResponseEnvelope {
  success: boolean;
  data: unknown;
  meta: Record<string, unknown> | undefined;
  error: ErrorEnvelope;
}

/** `body` as a {@link ResponseEnvelope}, or null when it is not a JSON object. */
function readEnvelope(body: unknown): ResponseEnvelope | null {
  const error = readErrorEnvelope(body);
  if (error === null || !isRecord(body)) return null;
  const field = (name: string): unknown => (Object.hasOwn(body, name) ? body[name] : undefined);
  const meta = field('meta');
  return {
    success: field('success') === true,
    data: field('data'),
    meta: isRecord(meta) ? Object.fromEntries(Object.entries(meta)) : undefined,
    error,
  };
}

/**
 * The error a failed answer's envelope describes (v1.38.0). The code
 * (`QR_NOT_FOUND`, `QR_RECORD_INVALID`, `ROUTE_RECORD_INVALID`,
 * `ROUTE_TARGET_CREDENTIAL`, …), decided by the shared reader, is kept on the
 * error (`EdgeRouterError.code`) and the text is `code: message`, or the
 * message alone when the two are the same, so a human or MCP caller reads the
 * sentence once. A label beside a message (`Not Found: …`) heads the text but
 * is never a code. A body without text falls back to the status text.
 */
function envelopeError(
  data: ResponseEnvelope | null,
  response: Response,
): { message: string; code: string | undefined } {
  const fallback = `Request failed: ${response.statusText}`;
  if (data === null) return { message: fallback, code: undefined };
  const { code, error, message } = data.error;
  // The head names what failed: the code, else a label beside a message (the
  // admin-host 404's `Not Found`), which is text and never a code
  const head = code ?? (message === undefined ? undefined : error);
  const text = message ?? error ?? code ?? fallback;
  return {
    message: head === undefined || head === text ? text : `${head}: ${text}`,
    code,
  };
}

/**
 * The most of one JSON answer this client reads: one generous limit for every
 * endpoint, far above a normal listing, so an answer that never ends cannot fill the
 * memory. It counts the decoded bytes. The text answers (QR images, the changelog)
 * and a file download are not JSON and not counted.
 */
export const MAX_JSON_ANSWER_BYTES = 32 * 1024 * 1024;

/** An entity tag's own value: without the quotes, or the weak mark a proxy may add. */
const tagValue = (tag: string): string => tag.replace(/^W\//, '').replace(/^"|"$/g, '');

/**
 * Hand each chunk of `body` to `take` as it arrives. False once more than `limit` bytes
 * came: reading stops there, and the rest is given up.
 */
async function readUpTo(
  body: ReadableStream<Uint8Array<ArrayBuffer>> | null,
  limit: number,
  take: (chunk: Uint8Array<ArrayBuffer>) => void,
): Promise<boolean> {
  if (body === null) return true;
  const reader = body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return true;
    received += value.byteLength;
    if (received > limit) {
      // Not awaited: a cancel that fails or hangs must not hide the verdict
      void reader.cancel().catch(() => {});
      return false;
    }
    take(value);
  }
}

/**
 * The text of a body, read as it arrives and given up with an
 * {@link AnswerTooLargeError} once it passes {@link MAX_JSON_ANSWER_BYTES}. One that
 * breaks off is empty text.
 */
async function readBodyText(response: Response): Promise<string> {
  if (!response.body) return response.text().catch(() => '');
  // As `text()` decodes: UTF-8, invalid bytes replaced, a byte-order mark dropped
  const decoder = new TextDecoder();
  let text = '';
  const isWhole = await readUpTo(response.body, MAX_JSON_ANSWER_BYTES, chunk => {
    text += decoder.decode(chunk, { stream: true });
  }).catch(() => null);
  if (isWhole === null) return '';
  if (!isWhole) throw new AnswerTooLargeError(response.status);
  return text + decoder.decode();
}

/**
 * A response body: parsed as unknown when it is JSON, else its text (v1.38.0).
 * The parser's message is dropped; a body that cannot be read at all is empty
 * text. Throws only for one that is too large ({@link readBodyText}).
 */
async function readBody(
  response: Response,
): Promise<{ json: true; value: unknown } | { json: false; text: string }> {
  const text = await readBodyText(response);
  try {
    const value: unknown = JSON.parse(text);
    return { json: true, value };
  } catch {
    return { json: false, text };
  }
}

/**
 * A failed answer whose body is not a JSON envelope (v1.38.0): its text, as
 * the dashboard shows it (a bare `HTTPException` message such as `Route not
 * found: /x`), else the status text. Never "Failed to parse response", which
 * is kept for a SUCCESSFUL answer that cannot be read.
 */
function plainError(response: Response, body: { json: false; text: string }): EdgeRouterError {
  return new EdgeRouterError(
    plainErrorText(body.text) ?? `Request failed: ${response.statusText}`,
    response.status,
  );
}

/** Pagination meta returned by the QR list endpoint (mirrors the routes meta). */
export interface QRListMeta {
  total: number;
  count: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

/**
 * Filters of an audit log search (v1.50.0). `list_audit_logs` always sends
 * `days`, `limit` and `offset`; an omitted filter is not sent.
 */
export interface AuditLogQueryOptions {
  domain?: string | undefined;
  action?: string | undefined;
  actor?: string | undefined;
  path?: string | undefined;
  source?: string | undefined;
  days?: number | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/**
 * Type for fetch function
 */
type FetchFunction = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Configuration for EdgeRouterClient
 */
export interface EdgeRouterClientConfig {
  /** Base URL for the Admin API (e.g., 'https://example.com') */
  baseUrl: string;

  /** Admin API key for authentication */
  apiKey: string;

  /** Custom fetch implementation (for testing or Workers) */
  fetch?: FetchFunction;
}

/**
 * Error thrown by EdgeRouterClient
 */
export class EdgeRouterError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
    /** The server's machine code, when it sent one (`QR_NOT_FOUND`, …). */
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'EdgeRouterError';
  }
}

/**
 * An answer over {@link MAX_JSON_ANSWER_BYTES}: a fixed text and the answer's status.
 * It was not read to its end, so whether a write was carried out is not known.
 */
export class AnswerTooLargeError extends EdgeRouterError {
  constructor(status: number) {
    super(
      `Response too large (HTTP ${status}): over ${MAX_JSON_ANSWER_BYTES / 1024 ** 2} MiB, so it was not read. For a listing, ask for less with a search, a filter or a smaller limit. A change may have been carried out: check before you repeat it`,
      status,
    );
    this.name = 'AnswerTooLargeError';
  }
}

/**
 * A download that is not the whole file its details describe: not a 200, another ETag, or
 * more or fewer bytes. The file was replaced meanwhile, or the answer broke off. A read,
 * so nothing changed and it can be repeated.
 */
export class DownloadMismatchError extends EdgeRouterError {
  constructor(status: number) {
    super('The file changed while it was read, or did not arrive whole. Try again', status);
    this.name = 'DownloadMismatchError';
  }
}

/**
 * An audit log answer that is not a valid attribution page (v1.50.0): a
 * failed schema or bound, or more entries than the `limit` asked for. Its own
 * class, so `list_audit_logs` tells it apart from an HTTP failure by type,
 * never by message or status (a real 502 is not a malformed page).
 */
export class AuditLogPageError extends EdgeRouterError {
  constructor() {
    super('Invalid audit log response', 502);
    this.name = 'AuditLogPageError';
  }
}

/**
 * A failed audit log request (v1.50.0), sanitised at the client boundary: it
 * keeps only the HTTP status (0 when the failure was not an HTTP answer, such
 * as a network error) and a fixed message. The server's message, error,
 * `details` and status text, and the original error, are dropped here, so
 * nothing a server or a store chose travels further.
 */
export class AuditLogRequestError extends EdgeRouterError {
  constructor(status: number) {
    super('Audit log request failed', status);
    this.name = 'AuditLogRequestError';
  }
}

/**
 * The request-only acknowledgement that unlocks a credential-shaped route
 * target. It is NOT part of a stored route: it travels in the write request,
 * the Worker reads it off the raw body, and the stored-shape Zod schema strips
 * it before anything reaches KV.
 */
export interface CredentialTargetAcknowledgement {
  acknowledgeCredentialTarget?: boolean | undefined;
}

/** Attach the acknowledgement to a write body only when it was actually set. */
function withCredentialTargetAcknowledgement<T extends object>(
  input: T,
  options: CredentialTargetAcknowledgement,
): T | (T & { acknowledgeCredentialTarget: boolean }) {
  return options.acknowledgeCredentialTarget === undefined
    ? input
    : { ...input, acknowledgeCredentialTarget: options.acknowledgeCredentialTarget };
}

/**
 * HTTP client for Bifrost Admin API
 */
export class EdgeRouterClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetch: FetchFunction;

  constructor(config: EdgeRouterClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, ''); // Remove trailing slash
    this.apiKey = config.apiKey;
    this.fetch = config.fetch ?? globalThis.fetch;
  }

  /**
   * Make an authenticated request to the Admin API
   */
  private async request<T>(
    method: string,
    path: string,
    options: {
      body?: unknown;
      params?: Record<string, string | number | undefined>;
    } = {},
  ): Promise<T> {
    // Build URL with query params
    const url = new URL(`${this.baseUrl}${path}`);
    if (options.params) {
      for (const [key, value] of Object.entries(options.params)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    // Make request. The `body` key is present only when there is a body: fetch
    // reads an absent key and an explicit `undefined` as the same "no body".
    const response = await this.fetch(url.toString(), {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Key': this.apiKey,
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });

    // Parse response, as unknown; a failed answer that is not JSON keeps its text
    const read = await readBody(response);
    if (!response.ok && !read.json) throw plainError(response, read);
    const data = read.json ? readEnvelope(read.value) : null;
    if (data === null) {
      throw new EdgeRouterError(
        `Failed to parse response: ${response.statusText}`,
        response.status,
      );
    }

    // Handle errors: the code and the sentence (envelopeError)
    if (!response.ok || !data.success) {
      const error = envelopeError(data, response);
      throw new EdgeRouterError(error.message, response.status, data.error.details, error.code);
    }

    // Return data (handle both ApiResponse and PaginatedApiResponse); the
    // payload is the endpoint's documented contract
    if (data.meta) {
      return { items: data.data, meta: data.meta } as T;
    }
    return data.data as T;
  }

  /**
   * Make an authenticated multipart request (for file uploads)
   */
  private async requestMultipart<T>(path: string, formData: FormData): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    const response = await this.fetch(url.toString(), {
      method: 'POST',
      headers: {
        'X-Admin-Key': this.apiKey,
      },
      body: formData,
    });

    const read = await readBody(response);
    if (!response.ok && !read.json) throw plainError(response, read);
    const data = read.json ? readEnvelope(read.value) : null;
    if (data === null) {
      throw new EdgeRouterError(
        `Failed to parse response: ${response.statusText}`,
        response.status,
      );
    }

    if (!response.ok || !data.success) {
      const error = envelopeError(data, response);
      throw new EdgeRouterError(error.message, response.status, data.error.details, error.code);
    }

    return data.data as T;
  }

  /**
   * Make an authenticated request that returns the raw Response (for binary downloads)
   */
  private async requestRaw(
    method: string,
    path: string,
    params?: Record<string, string | number | undefined>,
  ): Promise<Response> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const response = await this.fetch(url.toString(), {
      method,
      headers: {
        'X-Admin-Key': this.apiKey,
      },
    });

    if (!response.ok) {
      // As request() (envelopeError): the markdown and SVG paths come through
      // here, a QR image of a deleted code included. A body that is not JSON
      // is reported by its text; one that is JSON but not an object keeps the
      // default text.
      const read = await readBody(response);
      if (!read.json) throw plainError(response, read);
      const data = readEnvelope(read.value);
      const error = envelopeError(data, response);
      throw new EdgeRouterError(error.message, response.status, data?.error.details, error.code);
    }

    return response;
  }

  // ===========================================================================
  // Route Management
  // ===========================================================================

  /**
   * List all routes for a domain
   * @param domain - Domain whose routes are listed (required; never defaulted)
   * @param search - Optional search term to filter routes (case-insensitive)
   */
  async listRoutes(domain: string, search?: string): Promise<Array<Route | InvalidRouteRow>> {
    const params: Record<string, string> = { domain };
    if (search) params['search'] = search;
    // A stored record that cannot be read is listed as an InvalidRouteRow
    // (v1.38.0): its domain and path, flagged `invalid`
    const response = await this.request<{
      routes: Array<Route | InvalidRouteRow>;
      total: number;
    }>('GET', '/api/routes', { params });
    return response.routes;
  }

  /**
   * Get a single route by path
   *
   * Uses query parameter for path to handle "/" and other special characters correctly.
   */
  async getRoute(path: string, domain: string): Promise<Route> {
    return this.request<Route>('GET', '/api/routes', {
      params: { path, domain },
    });
  }

  /**
   * Create a new route
   */
  async createRoute(
    input: CreateRouteInput,
    domain: string,
    options: CredentialTargetAcknowledgement = {},
  ): Promise<Route> {
    return this.request<Route>('POST', '/api/routes', {
      body: withCredentialTargetAcknowledgement(input, options),
      params: { domain },
    });
  }

  /**
   * Update an existing route
   *
   * Uses query parameter for path to handle "/" and other special characters correctly.
   */
  async updateRoute(
    path: string,
    input: UpdateRouteInput,
    domain: string,
    options: CredentialTargetAcknowledgement = {},
  ): Promise<Route> {
    return this.request<Route>('PUT', '/api/routes', {
      body: withCredentialTargetAcknowledgement(input, options),
      params: { path, domain },
    });
  }

  /**
   * Delete a route
   *
   * Uses query parameter for path to handle "/" and other special characters correctly.
   * `galleryNote` says that the link's gallery entry follows later.
   */
  async deleteRoute(
    path: string,
    domain: string,
    options: { recoverInvalid?: boolean } = {},
  ): Promise<{ galleryNote?: string }> {
    // `recoverInvalid` (v1.38.0): delete the record at EXACTLY this key, only
    // when it cannot be read — the recovery for a listed unreadable record,
    // whose path may not round-trip through the ordinary delete's normalising
    const data = await this.request<unknown>('DELETE', '/api/routes', {
      params: { path, domain, ...(options.recoverInvalid ? { recover: 'invalid' } : {}) },
    });
    const note = isRecord(data) ? data['galleryNote'] : undefined;
    return typeof note === 'string' ? { galleryNote: note } : {};
  }

  /**
   * Toggle a route's enabled status
   */
  async toggleRoute(
    path: string,
    enabled: boolean,
    domain: string,
    options: CredentialTargetAcknowledgement = {},
  ): Promise<Route> {
    return this.updateRoute(path, { enabled }, domain, options);
  }

  /**
   * Migrate a route to a new path
   */
  async migrateRoute(oldPath: string, newPath: string, domain: string): Promise<Route> {
    return this.request<Route>('POST', '/api/routes/migrate', {
      params: { oldPath, newPath, domain },
    });
  }

  /**
   * Transfer a route to a different domain
   */
  async transferRoute(
    path: string,
    fromDomain: string,
    toDomain: string,
    options: CredentialTargetAcknowledgement = {},
  ): Promise<Route> {
    return this.request<Route>('POST', '/api/routes/transfer', {
      body: withCredentialTargetAcknowledgement({ path, fromDomain, toDomain }, options),
    });
  }

  /**
   * Find the R2-type routes that use a specific R2 object: as the file they
   * serve (`usage: 'file'`) or as their link-preview image
   * (`usage: 'preview-image'`); `previewImage: true` marks every route that
   * shows it as its link-preview image, also one that serves it (v1.48.0).
   * `unreadable` counts the stored routes that could not be read, any of which
   * may use it too (absent from an older Worker)
   */
  async getRoutesByTarget(
    bucket: string,
    target: string,
  ): Promise<{ routes: RouteByTarget[]; unreadable?: number }> {
    return this.request<{ routes: RouteByTarget[]; unreadable?: number }>(
      'GET',
      '/api/routes/by-target',
      {
        params: { bucket, target },
      },
    );
  }

  // ===========================================================================
  // Analytics
  // ===========================================================================

  /**
   * Get analytics summary
   */
  async getAnalyticsSummary(options: AnalyticsQueryOptions = {}): Promise<AnalyticsSummary> {
    return this.request<AnalyticsSummary>('GET', '/api/analytics/summary', {
      params: {
        domain: options.domain,
        days: options.days,
        country: options.country,
        search: options.search,
        includeMonitoring: options.includeMonitoring ? 'true' : undefined,
      },
    });
  }

  /**
   * Get paginated list of clicks
   */
  async getClicks(options: AnalyticsQueryOptions = {}): Promise<PaginatedResponse<LinkClick>> {
    return this.request<PaginatedResponse<LinkClick>>('GET', '/api/analytics/clicks', {
      params: {
        domain: options.domain,
        days: options.days,
        limit: options.limit,
        offset: options.offset,
        slug: options.slug,
        country: options.country,
      },
    });
  }

  /**
   * Get paginated list of page views
   */
  async getViews(options: AnalyticsQueryOptions = {}): Promise<PaginatedResponse<PageView>> {
    return this.request<PaginatedResponse<PageView>>('GET', '/api/analytics/views', {
      params: {
        domain: options.domain,
        days: options.days,
        limit: options.limit,
        offset: options.offset,
        path: options.path,
        country: options.country,
      },
    });
  }

  /**
   * Get detailed statistics for a specific slug
   *
   * `domain` is REQUIRED: the same slug can exist on several domains and an
   * unscoped read silently merges their clicks.
   */
  async getSlugStats(
    slug: string,
    options: AnalyticsQueryOptions & { domain: string },
  ): Promise<SlugStats> {
    // The slug as path segments (v1.39.0), its leading slash dropped (the
    // Worker adds it back); the root slug `/` is the empty remainder
    return this.request<SlugStats>('GET', `/api/analytics/clicks/${pathSegments(slug)}`, {
      params: {
        domain: options.domain,
        days: options.days,
      },
    });
  }

  /**
   * Search the audit log (v1.50.0, MCP `list_audit_logs`): who changed what,
   * and when. Newest first, as the API orders it.
   *
   * The answer is read as unknown and parsed with the attribution-only
   * schema, which keeps only the keys it names: the IP address and the raw
   * `details` blob the API returns are dropped HERE and never reach a caller.
   * From `details` it reads one named value on a move entry only, as
   * `movedFrom` (v1.51.0, `auditMovedFrom`: a migrate's old path, a
   * transfer's source domain, a file's old place), failing soft to none. An answer that does not match, holds more entries than the `limit` asked
   * for, or echoes an `offset` or `limit` other than the ones sent, fails the
   * call with {@link AuditLogPageError} rather than being guessed at. A
   * failed request rejects with {@link AuditLogRequestError}, which holds the
   * status and a fixed message only.
   */
  async listAuditLogs(options: AuditLogQueryOptions): Promise<AuditLogAttributionPage> {
    let response: unknown;
    try {
      response = await this.request<unknown>('GET', '/api/analytics/audit', {
        params: {
          domain: options.domain,
          action: options.action,
          actor: options.actor,
          path: options.path,
          source: options.source,
          days: options.days,
          limit: options.limit,
          offset: options.offset,
        },
      });
    } catch (error) {
      // Only the status crosses the boundary
      throw new AuditLogRequestError(error instanceof EdgeRouterError ? error.status : 0);
    }
    const page = AuditLogAttributionPageSchema.safeParse(response);
    if (!page.success) throw new AuditLogPageError();
    if (options.limit !== undefined && page.data.items.length > options.limit) {
      throw new AuditLogPageError();
    }
    // The echoed paging must be the paging sent: an answer for another page
    // would print the wrong range. `total` is not checked against the rows:
    // the API counts and reads in parallel.
    if (
      (options.offset !== undefined && page.data.meta.offset !== options.offset) ||
      (options.limit !== undefined && page.data.meta.limit !== options.limit)
    ) {
      throw new AuditLogPageError();
    }
    return page.data;
  }

  // ===========================================================================
  // R2 Storage
  // ===========================================================================

  /**
   * List available R2 buckets
   */
  async listBuckets(): Promise<R2BucketsResponse> {
    return this.request<R2BucketsResponse>('GET', '/api/storage/buckets');
  }

  /**
   * List objects in an R2 bucket
   */
  async listObjects(bucket: string, params?: R2ListObjectsParams): Promise<R2ListResponse> {
    return this.request<R2ListResponse>(
      'GET',
      `/api/storage/${encodeURIComponent(bucket)}/objects`,
      {
        params: {
          prefix: params?.prefix,
          cursor: params?.cursor,
          offset: params?.offset,
          limit: params?.limit,
          delimiter: params?.delimiter,
        },
      },
    );
  }

  /**
   * Get metadata for an R2 object
   */
  async getObjectMeta(bucket: string, key: string): Promise<R2ObjectInfo> {
    return this.request<R2ObjectInfo>(
      'GET',
      `/api/storage/${encodeURIComponent(bucket)}/meta/${objectKeySegments(key)}`,
    );
  }

  /**
   * The bytes of the R2 object that `expected` describes, whole, or a
   * {@link DownloadMismatchError}. Never more than `expected.size` bytes are read, so
   * the caller limits a download by looking at the size first. They are counted as they
   * arrive, because the object can be replaced after its metadata was read.
   */
  async downloadObject(
    bucket: string,
    expected: Pick<R2ObjectInfo, 'key' | 'size' | 'etag'>,
  ): Promise<ArrayBuffer> {
    const response = await this.requestRaw(
      'GET',
      `/api/storage/${encodeURIComponent(bucket)}/objects/${objectKeySegments(expected.key)}`,
    );
    const etag = response.headers.get('etag');
    if (response.status !== 200 || (etag !== null && tagValue(etag) !== tagValue(expected.etag))) {
      void response.body?.cancel().catch(() => {});
      throw new DownloadMismatchError(response.status);
    }
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let received = 0;
    const isWhole = await readUpTo(response.body, expected.size, chunk => {
      received += chunk.byteLength;
      chunks.push(chunk);
    });
    if (!isWhole || received !== expected.size) throw new DownloadMismatchError(response.status);
    return new Blob(chunks).arrayBuffer();
  }

  /**
   * Upload a file to an R2 bucket
   */
  async uploadObject(
    bucket: string,
    key: string,
    content: Blob | Buffer,
    contentType: string,
    options?: { overwrite?: boolean | undefined },
  ): Promise<R2UploadResponse> {
    const formData = new FormData();
    const blob =
      content instanceof Blob
        ? content
        : new Blob([new Uint8Array(content)], { type: contentType });
    formData.append('file', blob, key.split('/').pop() ?? 'file');
    formData.append('key', key);
    if (options?.overwrite) {
      formData.append('overwrite', 'true');
    }
    return this.requestMultipart<R2UploadResponse>(
      `/api/storage/${encodeURIComponent(bucket)}/upload`,
      formData,
    );
  }

  /**
   * Delete an R2 object
   */
  async deleteObject(bucket: string, key: string): Promise<void> {
    await this.request<void>(
      'DELETE',
      `/api/storage/${encodeURIComponent(bucket)}/objects/${objectKeySegments(key)}`,
    );
  }

  /**
   * Rename/move an R2 object
   */
  async renameObject(bucket: string, oldKey: string, newKey: string): Promise<R2ObjectInfo> {
    return this.request<R2ObjectInfo>('POST', `/api/storage/${encodeURIComponent(bucket)}/rename`, {
      body: { oldKey, newKey },
    });
  }

  /**
   * Move an object to a different R2 bucket
   */
  async moveObject(
    bucket: string,
    key: string,
    destinationBucket: string,
    destinationKey?: string,
  ): Promise<R2ObjectInfo> {
    return this.request<R2ObjectInfo>('POST', `/api/storage/${encodeURIComponent(bucket)}/move`, {
      body: { key, destinationBucket, destinationKey },
    });
  }

  /**
   * Update HTTP metadata for an R2 object
   */
  async updateObjectMetadata(
    bucket: string,
    key: string,
    metadata: R2UpdateMetadataParams,
  ): Promise<R2ObjectInfo> {
    return this.request<R2ObjectInfo>(
      'PUT',
      `/api/storage/${encodeURIComponent(bucket)}/metadata/${objectKeySegments(key)}`,
      {
        body: metadata,
      },
    );
  }

  /**
   * Purge CDN cache for an R2 object across all associated routes and custom domains
   */
  async purgeCache(
    bucket: string,
    key: string,
  ): Promise<{ purged: number; failed: number; urls: string[] }> {
    return this.request<{ purged: number; failed: number; urls: string[] }>(
      'POST',
      `/api/storage/${encodeURIComponent(bucket)}/purge-cache/${objectKeySegments(key)}`,
    );
  }

  /**
   * Set or clear the free-text comment on an R2 object (v1.30.0). Writes the D1 `file_comments` sidecar — no object
   * copy, works at any file size. Pass `null` (or an empty string) to clear.
   */
  async updateObjectComment(
    bucket: string,
    key: string,
    comment: string | null,
  ): Promise<R2CommentUpdateResult> {
    return this.request<R2CommentUpdateResult>(
      'PUT',
      `/api/storage/${encodeURIComponent(bucket)}/comment/${objectKeySegments(key)}`,
      {
        body: { comment },
      },
    );
  }

  // ---------------------------------------------------------------------------
  // QR codes (v1.30.0)
  // ---------------------------------------------------------------------------

  /**
   * List QR codes for a domain with optional filters + pagination.
   * Returns { items, meta } (paginated envelope unwrap).
   */
  async listQrs(options: {
    domain: string;
    type?: string | undefined;
    tag?: string | undefined;
    search?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  }): Promise<{ items: Array<QRCode | InvalidQRRow>; meta: QRListMeta }> {
    // A stored record that cannot be read is listed as an InvalidQRRow
    // (v1.38.0): its domain and id, flagged `invalid`
    return this.request<{ items: Array<QRCode | InvalidQRRow>; meta: QRListMeta }>(
      'GET',
      '/api/qr',
      {
        params: {
          domain: options.domain,
          type: options.type,
          tag: options.tag,
          search: options.search,
          limit: options.limit,
          offset: options.offset,
        },
      },
    );
  }

  /** Get a single QR code record. */
  async getQr(id: string, domain: string): Promise<QRCode> {
    return this.request<QRCode>('GET', `/api/qr/${encodeURIComponent(id)}`, {
      params: { domain },
    });
  }

  /** Create a QR code. The API validates with the strict discriminated schemas. */
  async createQr(input: Record<string, unknown>, domain: string): Promise<QRCode> {
    return this.request<QRCode>('POST', '/api/qr', {
      params: { domain },
      body: input,
    });
  }

  /** Update a QR code (type is immutable server-side). */
  async updateQr(id: string, input: Record<string, unknown>, domain: string): Promise<QRCode> {
    return this.request<QRCode>('PUT', `/api/qr/${encodeURIComponent(id)}`, {
      params: { domain },
      body: input,
    });
  }

  /**
   * Delete a QR code (hard delete; the audit log preserves the record). The
   * answer names the deleted record's `createdAt` (v1.38.0; absent for a
   * record that could not be read).
   */
  async deleteQr(
    id: string,
    domain: string,
  ): Promise<{ deleted: true; id: string; createdAt?: number }> {
    return this.request<{ deleted: true; id: string; createdAt?: number }>(
      'DELETE',
      `/api/qr/${encodeURIComponent(id)}`,
      { params: { domain } },
    );
  }

  /**
   * Fetch the engineering changelog as Markdown.
   *
   * The dashboard used to compile CHANGELOG.md into its public JS bundle,
   * which published every release note to anonymous callers. The document is
   * now served only from this authenticated route.
   */
  async getChangelogMarkdown(): Promise<string> {
    const response = await this.requestRaw('GET', '/api/changelog');
    return response.text();
  }

  /** Fetch the rendered QR SVG source for a stored record. */
  async getQrImageSvg(id: string, domain: string): Promise<string> {
    const response = await this.requestRaw('GET', `/api/qr/${encodeURIComponent(id)}/image`, {
      domain,
    });
    return response.text();
  }

  /** Render an ephemeral QR SVG for an existing route (persists nothing). */
  async getRouteQrSvg(
    path: string,
    options: {
      domain: string;
      fg?: string | undefined;
      bg?: string | undefined;
      size?: number | undefined;
    },
  ): Promise<string> {
    const response = await this.requestRaw('GET', '/api/qr/from-route', {
      domain: options.domain,
      path,
      fg: options.fg,
      bg: options.bg,
      size: options.size,
    });
    return response.text();
  }
}

/**
 * Create an EdgeRouterClient from environment variables
 *
 * Expected environment variables:
 * - EDGE_ROUTER_API_KEY: Admin API key (required)
 * - EDGE_ROUTER_URL: Base URL (default: 'https://example.com')
 *
 * There is no default domain: every route, QR and slug-stats call names its
 * own domain. `EDGE_ROUTER_DOMAIN` was removed in v1.35.0 and is not read.
 */
export function createClientFromEnv(env?: Record<string, string | undefined>): EdgeRouterClient {
  // Use provided env or try to use process.env if available
  const resolvedEnv = env ?? (typeof process !== 'undefined' ? process.env : {});
  const apiKey = resolvedEnv['EDGE_ROUTER_API_KEY'];
  if (!apiKey) {
    throw new Error('EDGE_ROUTER_API_KEY environment variable is required');
  }

  return new EdgeRouterClient({
    baseUrl: resolvedEnv['EDGE_ROUTER_URL'] ?? 'https://example.com',
    apiKey,
  });
}
