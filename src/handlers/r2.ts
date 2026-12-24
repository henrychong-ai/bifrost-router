import {
  AUTOMATIC_CARD_KINDS,
  appShowsFile,
  automaticCardsOn,
  automaticPreview,
  getContentTypeFromKey,
  isCardEligibleFile,
  linkCardPreview,
  mayHaveAutomaticCard,
  type ServablePreview,
} from '@bifrost/shared';
import type { Context } from 'hono';
import type { AppEnv, Bindings, KVRouteConfig } from '../types';
import { BUCKET_BINDINGS, isValidR2Bucket } from '../types';
import { isR2InvalidRange, parseByteRange } from '../utils/byte-range';
import { errorName } from '../utils/error-name';
import {
  buildLinkPreviewDocument,
  fittingPicture,
  routeServablePreview,
} from '../utils/link-preview';
import { renderLinkPreviewHtml } from '../utils/link-preview-html';
import { validateR2Key } from '../utils/path-validation';
import { detectPreviewFetcher } from '../utils/preview-fetcher';

/**
 * Cache status header name
 * Used to communicate cache hit/miss status to analytics
 */
export const CACHE_STATUS_HEADER = 'X-Cache-Status';

/**
 * The methods a file route answers, as sent in the `Allow` header of its 204
 * (OPTIONS) and 405 (everything else) answers.
 */
export const FILE_SERVING_ALLOWED_METHODS = 'GET, HEAD, OPTIONS';

/**
 * The fields every R2 serve line names (v1.47.0): the request's domain, the
 * matched route path (configuration) and the bucket. Never the object key or
 * any other stored target, the visitor's path, or a request header's text:
 * the object is found from the route (`GET /api/routes?path=`), not the log.
 */
function servingLogFields(
  domain: string,
  route: KVRouteConfig,
  bucket: string,
): { domain: string; routePath: string; bucket: string } {
  return { domain, routePath: route.path, bucket };
}

/** Whether `method` reads the file: GET and HEAD only. */
export function isFileServingMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD';
}

/**
 * The answer to any method that does not read the file: OPTIONS gets `204`
 * with `Allow` and nothing else, every other method `405` with the same
 * `Allow`. Both are `no-store`. Neither carries an `Access-Control-*` header:
 * no CORS policy exists for file routes, so a cross-origin preflight still
 * fails as it did before.
 */
export function fileMethodRefusal(method: string): Response {
  const headers = {
    Allow: FILE_SERVING_ALLOWED_METHODS,
    'Cache-Control': 'no-store',
  };
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }
  return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
    status: 405,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

/**
 * Request headers that make a request conditional. Their presence routes the
 * request past the edge cache, so it is judged against the stored object.
 *
 * `If-Range` is deliberately NOT in this list: this list drives the cache
 * bypass, and If-Range alone changes nothing (RFC 9110 §13.1.5 — an If-Range
 * without a Range is ignored), while If-Range WITH a Range already bypasses
 * the cache via `rangeRequested`. Adding it would bypass the cache for a
 * request that is served as a plain full 200.
 */
const PRECONDITION_HEADERS = [
  'if-none-match',
  'if-modified-since',
  'if-match',
  'if-unmodified-since',
] as const;

/** An entity-tag's opaque value: no surrounding whitespace, `W/` prefix or quotes. */
function normalizeEntityTag(raw: string): string {
  return raw.trim().replace(/^W\//, '').replace(/^"|"$/g, '');
}

/**
 * Split an entity-tag list on the commas OUTSIDE quotes. A quoted tag may hold
 * a comma (`"x,abc123"` is one tag): splitting on every comma read it as `"x`
 * and `abc123"` and could match a fragment. Unquoted legacy tokens still split
 * on every comma.
 */
function splitEntityTagList(headerValue: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  for (const ch of headerValue) {
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === ',' && !inQuotes) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

/** Compare one entity-tag against the tags of an If-Match / If-None-Match value. */
function etagListMatches(
  tags: readonly string[],
  etag: string,
  comparison: 'strong' | 'weak',
): boolean {
  const targetIsWeak = etag.trim().startsWith('W/');
  const target = normalizeEntityTag(etag);
  return tags.some(raw => {
    const candidate = raw.trim();
    if (candidate === '*') return true;
    // RFC 9110 §13.1.1: If-Match uses STRONG comparison — a weak tag on either
    // side never matches. If-None-Match (§13.1.2) uses the weak function.
    if (comparison === 'strong' && (candidate.startsWith('W/') || targetIsWeak)) return false;
    return normalizeEntityTag(candidate) === target;
  });
}

/**
 * The entity-tags of an If-None-Match value, or `null` for a value that cannot
 * be used. It reads as the Workers runtime's own parser does: reading stops at
 * `*` and at anything that cannot start a tag; a comma inside a tag's quotes
 * belongs to it (RFC 9110 §8.8.3); an unquoted value, an unclosed quote or two
 * tags with no comma between them cannot be used.
 */
function readEntityTags(headerValue: string): string[] | null {
  const element = /[ \t]*(?:(,)|(\*)|((?:W\/)?"[^"]*"))/y;
  const tags: string[] = [];
  let commaNeeded = false;
  let end = 0;
  for (let match = element.exec(headerValue); match; match = element.exec(headerValue)) {
    end = element.lastIndex;
    const [, comma, wildcard, tag] = match;
    if (comma) {
      commaNeeded = false;
      continue;
    }
    if (commaNeeded) return null;
    if (wildcard) return ['*'];
    if (tag) tags.push(tag);
    commaNeeded = true;
  }
  if (/^[ \t]*[W"]/.test(headerValue.slice(end))) return null;
  return tags.length > 0 ? tags : null;
}

/** An IMF-fixdate, the one HTTP-date form a server sends (RFC 9110 §5.6.7). */
const IMF_FIXDATE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** The two obsolete HTTP-date forms a recipient must still read (RFC 850, asctime). */
const OBSOLETE_DATE =
  /^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ \d]\d \d{2}:\d{2}:\d{2} \d{4})$/;

/**
 * The whole seconds of an HTTP-date, or NaN for a missing header or any other
 * text: `Date.parse` alone reads `foo 2099` as a date, and a recipient must
 * ignore a value that is not one (RFC 9110 §13.1.3, §13.1.4). An asctime date
 * names no zone and is UTC, as the Workers runtime's own zone is.
 */
function httpDateSeconds(value: string | null): number {
  if (value === null || !(IMF_FIXDATE.test(value) || OBSOLETE_DATE.test(value))) return Number.NaN;
  return Math.floor(Date.parse(value) / 1000);
}

/**
 * Evaluate `If-Range` against the stored object (RFC 9110 §13.1.5).
 *
 * R2's Headers-shaped `range` option parses only the `Range` header — If-Range
 * is not part of R2's conditional model, so the handler evaluates it itself. A
 * validator that does not match means the client's cached copy is stale and
 * its byte offsets are meaningless, so the `Range` MUST be ignored and the
 * full object served instead.
 *
 * Strict since v1.49.0: If-Range carries ONE validator, so only a single
 * strong entity-tag equal to the object's, or a strict IMF-fixdate exactly
 * equal to the `Last-Modified` this Worker sends (`toUTCString`, which is that
 * form), matches. Anything else (a weak tag on either side, a list, trailing
 * text, another date form or spelling, or a value that is neither) is a
 * mismatch and sends the whole object; before v1.49.0 an unreadable value was
 * ignored and the Range served. Shared with the Admin API storage download
 * (`src/routes/storage.ts`).
 */
export function ifRangeMatches(ifRange: string, object: R2Object): boolean {
  const value = ifRange.trim();
  // Entity-tag form starts with `"` or `W/`; anything else is an HTTP-date
  if (value.startsWith('"') || value.startsWith('W/')) {
    // Strong comparison on both sides (RFC 9110 §8.8.3.2): a weak stored tag
    // never matches either
    const stored = object.httpEtag.trim();
    return (
      /^"[^"]*"$/.test(value) &&
      !stored.startsWith('W/') &&
      normalizeEntityTag(value) === normalizeEntityTag(stored)
    );
  }
  return IMF_FIXDATE.test(value) && value === object.uploaded.toUTCString();
}

/** How a GET or HEAD of a stored file is answered. */
type FileAnswer =
  { status: 200 | 304 | 412 | 416 } | { status: 206; offset: number; length: number };

const WHOLE_FILE: FileAnswer = { status: 200 };

/**
 * The one reading of a request's preconditions and `Range` against the stored
 * object, for GET and HEAD alike, in the order of RFC 9110 §13.2.2:
 *
 *  1. If-Match (strong comparison), or If-Unmodified-Since only without it: 412.
 *  2. If-None-Match (weak), or If-Modified-Since only without it: 304.
 *  3. On a GET only (a Range is defined for no other method, §14.2), a
 *     `Range`, unless an If-Range no longer matches: 206 for the slice, 416
 *     when it selects no byte of the file (§15.5.17). One that is malformed,
 *     names several ranges or uses another unit is ignored (§14.2): 200.
 *
 * A value that is not an HTTP-date is ignored. An If-None-Match that cannot be
 * used (releases before v1.33.0 sent out the raw, unquoted tag, and clients
 * echo it) is ignored too, with its date counterpart and the Range: the
 * client's copy may be stale, so it gets the whole file. An If-Match is never
 * ignored: an unquoted tag is compared as it is, and one that names another
 * version is a 412, because its sender asked for that version or nothing.
 */
function fileAnswer(request: Request, object: R2Object): FileAnswer {
  const requestHeaders = request.headers;
  // Whole seconds: HTTP-dates carry no milliseconds. No comparison with the NaN
  // of a missing or malformed date holds
  const uploaded = Math.floor(object.uploaded.getTime() / 1000);
  const seconds = (name: string) => httpDateSeconds(requestHeaders.get(name));

  const ifMatch = requestHeaders.get('if-match');
  if (ifMatch !== null) {
    if (!etagListMatches(splitEntityTagList(ifMatch), object.httpEtag, 'strong')) {
      return { status: 412 };
    }
  } else if (uploaded > seconds('if-unmodified-since')) {
    return { status: 412 };
  }

  const ifNoneMatch = requestHeaders.get('if-none-match');
  if (ifNoneMatch !== null) {
    const tags = readEntityTags(ifNoneMatch);
    if (tags === null) return WHOLE_FILE;
    if (etagListMatches(tags, object.httpEtag, 'weak')) return { status: 304 };
  } else if (uploaded <= seconds('if-modified-since')) {
    return { status: 304 };
  }

  const rangeHeader = requestHeaders.get('range');
  if (rangeHeader === null || request.method !== 'GET') return WHOLE_FILE;
  const ifRange = requestHeaders.get('if-range');
  // An empty If-Range is there and matches nothing
  if (ifRange !== null && !ifRangeMatches(ifRange, object)) return WHOLE_FILE;
  const range = parseByteRange(rangeHeader, object.size);
  if (range.kind === 'unsatisfiable') return { status: 416 };
  if (range.kind === 'none') return WHOLE_FILE;
  return { status: 206, offset: range.offset, length: range.length };
}

/**
 * Resolve R2's satisfied range into an absolute offset + length.
 *
 * R2Range is a union — `{offset, length}`, `{offset}`, `{length}`, `{suffix}` —
 * and `size` is always the FULL object size, so a suffix range has to be
 * converted into an absolute offset before it can be compared.
 */
function resolveRange(range: R2Range, size: number): { offset: number; length: number } {
  const parts = range as { offset?: number; length?: number; suffix?: number };

  if (parts.suffix !== undefined) {
    const length = Math.min(parts.suffix, size);
    return { offset: size - length, length };
  }

  const offset = parts.offset ?? 0;
  // An over-long reported length is what remains of the file
  const remaining = Math.max(size - offset, 0);
  const length = Math.min(parts.length ?? remaining, remaining);
  return { offset, length };
}

/**
 * Whether the bytes R2 opened are the ones `answer` sends, by the range R2 says
 * it served (none: the whole file, as for a read with no `Range`).
 */
function opened(object: R2Object, answer: FileAnswer): boolean {
  const { size, range } = object;
  const served = range ? resolveRange(range, size) : { offset: 0, length: size };
  const wanted = answer.status === 206 ? answer : { offset: 0, length: size };
  return served.offset === wanted.offset && served.length === wanted.length;
}

/** A stored file, how it is answered, and its bytes when the answer has any. */
interface FileRead {
  object: R2Object;
  answer: FileAnswer;
  body?: ReadableStream | undefined;
}

const bodyOf = (object: R2Object) => (object as Partial<R2ObjectBody>).body;

/**
 * Read a file for a GET or HEAD and judge the request against what the read
 * returned (`fileAnswer`); null when there is no file. `firstRead` hands R2 the
 * request's headers, so an ordinary request, a range or a revalidation
 * included, is that ONE read.
 *
 * R2 reads those headers in its own way, so its verdict is never the answer: a
 * GET is read again when R2 opened no body, or other bytes, where the answer
 * needs them (a stale If-Range; an If-Unmodified-Since that R2 declines but
 * the RFC accepts). That read asks for exactly those bytes. If the object was
 * replaced in between (its version differs), the request is judged again on
 * one read of the new one, which is sent whole, never as a slice. So at most
 * three R2 calls (a refused first read, its metadata, the bytes), and four when
 * the object is replaced meanwhile.
 */
async function readFile(
  bucket: R2Bucket,
  key: string,
  request: Request,
  firstRead: () => Promise<R2Object | null>,
): Promise<FileRead | null> {
  const first = await firstRead();
  if (!first) return null;
  const answer = fileAnswer(request, first);
  if (request.method === 'HEAD') return { object: first, answer };
  const body = bodyOf(first);
  const sendsFile = answer.status === 200 || answer.status === 206;
  if (sendsFile && body && opened(first, answer)) return { object: first, answer, body };
  await body?.cancel().catch(() => {});
  if (!sendsFile) return { object: first, answer };

  const slice =
    answer.status === 206 ? { range: { offset: answer.offset, length: answer.length } } : undefined;
  const second = await bucket.get(key, slice).catch((error: unknown) => {
    // The slice fitted the object judged, so it was replaced by a shorter one
    if (isR2InvalidRange(error)) return 'replaced' as const;
    throw error;
  });
  if (!second) return null;
  if (second !== 'replaced') {
    if (second.version === first.version) return { object: second, answer, body: second.body };
    await second.body.cancel().catch(() => {});
  }

  const now = await bucket.get(key);
  if (!now) return null;
  const again = fileAnswer(request, now);
  if (again.status === 200 || again.status === 206) {
    return { object: now, answer: WHOLE_FILE, body: now.body };
  }
  await now.body.cancel().catch(() => {});
  return { object: now, answer: again };
}

/**
 * Handle R2 file serving routes with Cloudflare Cache
 *
 * Features:
 * - Stream files from R2 bucket
 * - Automatic content-type detection
 * - Configurable cache control
 * - Content-Disposition for downloads
 * - Path traversal protection
 * - Cloudflare Cache API integration for edge caching
 * - Range + conditional requests (206 / 304 / 412 / 416), judged by `fileAnswer`
 * - A HEAD answered from the object's metadata, with the headers of a GET
 *
 * `keyPath` is the path of the route's KV key (`lookupRoute`), where the route
 * is served: a link-preview card is judged and titled by it, never by the
 * record's own `path`.
 */
export async function handleR2(
  c: Context<AppEnv>,
  route: KVRouteConfig,
  keyPath: string = route.path,
): Promise<Response> {
  try {
    return await serveR2File(c, route, keyPath);
  } catch (error) {
    // Any read that throws, of R2 or of the edge cache, answers a fixed 500 in
    // every environment: the global onError adds the error's message on a
    // development deployment, and an R2 error's text can quote the object key,
    // which a visitor on any remainder of a wildcard route would then see. The
    // log line names the domain, the route path, the bucket and the error class
    // only.
    const bucketName = route.bucket ?? 'files';
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'R2 read failed',
        ...servingLogFields(
          new URL(c.req.url).hostname,
          route,
          isValidR2Bucket(bucketName) ? bucketName : 'invalid',
        ),
        errorName: errorName(error),
      }),
    );
    return c.json({ error: 'Internal Server Error' }, 500);
  }
}

async function serveR2File(
  c: Context<AppEnv>,
  route: KVRouteConfig,
  keyPath: string,
): Promise<Response> {
  // Only GET and HEAD read a file. The catch-all reaches this handler with
  // every method, and without this check a POST, PUT or OPTIONS was served the
  // object (from the edge cache on a HIT). Decided first, before the bucket
  // and key checks, the cache lookup and any R2 read, so the answer never
  // depends on whether the object exists or how the route is configured:
  // OPTIONS 204, every other method 405.
  if (!isFileServingMethod(c.req.method)) {
    return fileMethodRefusal(c.req.method);
  }

  // Get bucket name from route config, default to "files"
  // Stored config is not trusted to hold a known bucket until it is validated.
  const bucketName: string = route.bucket ?? 'files';
  const requestUrl = new URL(c.req.url);
  const domain = requestUrl.hostname;

  // Validate bucket name. The stored name is any string the record holds (the
  // stored-route guard checks only its type), so neither the log line nor the
  // answer repeats it (v1.47.0): a fixed label and a fixed text
  if (!isValidR2Bucket(bucketName)) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Invalid R2 bucket name',
        ...servingLogFields(domain, route, 'invalid'),
      }),
    );
    return c.json({ error: 'Invalid bucket' }, 400);
  }
  const logFields = servingLogFields(domain, route, bucketName);

  // Get the binding name and access the bucket
  const bindingName = BUCKET_BINDINGS[bucketName] as keyof Bindings;
  const bucket = c.env[bindingName] as R2Bucket | undefined;

  if (!bucket) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'R2 bucket not configured',
        ...logFields,
        binding: bindingName,
      }),
    );
    // The answer is fixed text: a visitor never learns which bucket the route
    // names (the log line above keeps the bucket for the operator)
    return c.json({ error: 'R2 bucket not configured' }, 500);
  }

  // Validate and sanitize R2 key for path traversal protection
  const validation = validateR2Key(route.target);
  if (!validation.valid) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Invalid R2 key',
        ...logFields,
        // A fixed reason from validateR2Key, never the stored target (v1.47.0)
        error: validation.error,
      }),
    );
    return c.json(
      {
        error: 'Invalid file path',
        message: 'The requested file path is not allowed.',
      },
      400,
    );
  }

  // Expose the served key so the analytics recorder logs the actual object
  // served instead of the route target. Set BEFORE the cache lookup: a cache
  // HIT returns early, and leaving this below it would make every HIT fall
  // back to `route.target`. `validateR2Key` strict-rejects any key whose
  // sanitized form differs, so today sanitizedKey ≡ route.target byte-for-byte
  // — the hoist keeps the attribution correct if a composed-key serve mode is
  // ever added.
  c.set('servedR2Key', validation.sanitizedKey);

  // LINK PREVIEW (v1.48.0): a recognised link-preview fetcher asking for a
  // file a card may be given for (`isCardEligibleFile`: an r2 route that
  // serves one file, not a wildcard route, and not an image) gets the preview
  // document instead of the file: the route's own (`routeServablePreview`:
  // today's rules, applied at serve time), or for a PDF or a film without one
  // the automatic card (`automaticPreview`: only on the domains the operator
  // named), unless the app shows the file itself. Never with the `previewMode`
  // `none`. After the
  // method check, BEFORE the cache lookup and any Range or conditional
  // handling, so a fetcher is never answered from the cached file and the
  // document is never cached. When the branch's `head` finds no object, or
  // fails, the request goes on as anyone's would, with the cache read and
  // write skipped (never a stale cached copy of a deleted file). Every other
  // request (a person, a browser navigation, a file without a card)
  // continues below unchanged. The fetcher test comes first: it
  // reads two headers, while the stored preview's validation re-sanitises its
  // text and checks the image key, so an ordinary visitor pays only for the
  // header read. All three tests are pure, so the order changes no answer.
  let skipCache = false;
  const mayHaveCard =
    route.previewMode !== 'none' && (!!route.previewTitle || automaticCardsOn(domain));
  const platform = mayHaveCard ? detectPreviewFetcher(c.req.raw.headers) : null;
  if (platform) {
    const link = { ...route, path: keyPath };
    const written = route.previewTitle ? routeServablePreview(route) : null;
    // Asked before the file is looked at; what the file is decides the rest
    const goesOn = written
      ? isCardEligibleFile(link, '')
      : mayHaveAutomaticCard(link, domain) &&
        !AUTOMATIC_CARD_KINDS.every(kind => appShowsFile(platform, kind, keyPath));
    if (goesOn) {
      const answer = await linkPreviewResponse(
        c,
        link,
        written,
        bucket,
        validation.sanitizedKey,
        platform,
        requestUrl,
        logFields,
      );
      if (answer instanceof Response) return answer;
      skipCache = answer === 'uncached';
    }
  }

  const requestHeaders = c.req.raw.headers;
  const isHead = c.req.method === 'HEAD';
  const rangeRequested = requestHeaders.has('range');
  const conditionalRequested = PRECONDITION_HEADERS.some(header => requestHeaders.has(header));

  // Try the shared edge cache.
  //
  // The key is built from the URL ALONE. Cloudflare's Cache API keys on URL,
  // so the request headers the previous key carried were inert — dropping them
  // removes a hazard (a future Cache API change, or a reader assuming they
  // fragmented the cache) rather than fixing a live miss rate. The corollary of
  // a URL-only key is that range and conditional requests must bypass the cache
  // entirely: a URL-keyed entry holds the full 200 body, so serving it would
  // ignore Range and never produce a 304.
  const cache = caches.default;
  let cacheKey: Request | null = null;
  if (!rangeRequested && !conditionalRequested && !skipCache) {
    cacheKey = new Request(c.req.url, { method: 'GET' });

    const cachedResponse = await cache.match(cacheKey);

    if (cachedResponse) {
      // Cache HIT - clone response and add cache status header
      const headers = new Headers(cachedResponse.headers);
      headers.set(CACHE_STATUS_HEADER, 'HIT');

      console.log(
        JSON.stringify({
          level: 'info',
          message: 'R2 cache HIT',
          ...logFields,
        }),
      );

      // The cache always answers with a body; a HEAD gives it back unread
      if (isHead) await cachedResponse.body?.cancel().catch(() => {});

      return new Response(isHead ? null : cachedResponse.body, {
        status: cachedResponse.status,
        headers,
      });
    }
  }

  // Cache MISS (or range/conditional bypass) - fetch from R2.
  // Use sanitized key to prevent path traversal. A GET hands R2 the request's
  // own headers, so that a slice or a 304 is one read; a HEAD never opens the
  // body. `readFile` judges what comes back, for both.
  const key = validation.sanitizedKey;
  const read = await readFile(bucket, key, c.req.raw, async () => {
    if (isHead) return bucket.head(key);
    try {
      return await bucket.get(key, { onlyIf: requestHeaders, range: requestHeaders });
    } catch (error) {
      // R2 throws on request options it cannot use: a Range outside the file,
      // or an entity-tag it cannot parse (releases before v1.33.0 served the
      // RAW unquoted etag, and clients echo it). Read again without them. After
      // a Range the metadata alone is read: a 416 needs only the size, and
      // `readFile` opens what any other answer needs. The error is not
      // inspected (R2 offers no stable discriminator), so a transient fault is
      // retried as a plainer read too; a genuine outage still surfaces, because
      // this read is deliberately left unwrapped.
      if (!rangeRequested && !conditionalRequested) throw error;
      console.warn(
        JSON.stringify({
          level: 'warn',
          message: 'R2 rejected request options — degrading to a plainer read',
          ...logFields,
          // Whether a Range was sent, never its text (v1.47.0): the header is
          // the caller's own. An R2 error message can quote a rejected header
          // back, so the error is logged by class only.
          rangeRequested,
          errorName: errorName(error),
        }),
      );
      return rangeRequested ? bucket.head(key) : bucket.get(key);
    }
  });

  if (!read) {
    // RFC 9110 §13.1.1: If-Match against a representation that does not exist
    // is a precondition FAILURE, not a miss — including `If-Match: *`. A 404
    // here would tell a conditional writer "no such object" when the honest
    // answer is "your precondition does not hold".
    if (requestHeaders.has('if-match')) {
      return new Response(null, { status: 412, headers: { 'Cache-Control': 'no-store' } });
    }
    // Never the stored object key: on a wildcard route it would be shown for
    // any remainder a visitor types
    return c.json({ error: 'File not found' }, 404);
  }

  const { object, answer, body: objectBody } = read;

  // A precondition that failed (412, 304) or a Range outside the file (416):
  // the validators and no body, so a client can revalidate without a full read
  if (answer.status !== 200 && answer.status !== 206) {
    const bodilessHeaders = new Headers({
      // httpEtag, NOT etag: R2's `etag` is the raw unquoted hash, which is an
      // invalid HTTP entity-tag, and a client echoes what it was sent.
      ETag: object.httpEtag,
      'Last-Modified': object.uploaded.toUTCString(),
      // A 412 or 416 is about this request's own headers only, so it is never
      // stored. A 304 renews the stored file
      'Cache-Control':
        answer.status === 304 ? route.cacheControl || 'public, max-age=3600' : 'no-store',
    });
    if (answer.status === 416) {
      bodilessHeaders.set('Accept-Ranges', 'bytes');
      bodilessHeaders.set('Content-Range', `bytes */${object.size}`);
    }
    return new Response(null, { status: answer.status, headers: bodilessHeaders });
  }

  // Determine content type
  const contentType =
    object.httpMetadata?.contentType ||
    getContentTypeFromKey(validation.sanitizedKey) ||
    'application/octet-stream';

  // A slice makes this a 206. `object.size` stays the FULL object size — only
  // the body and Content-Length shrink to the served slice.
  const servedRange = answer.status === 206 ? answer : null;

  // Build headers
  const headers = new Headers({
    'Content-Type': contentType,
    'Content-Length': String(servedRange ? servedRange.length : object.size),
    // httpEtag is the quoted, RFC-valid form; `object.etag` is the raw hash.
    ETag: object.httpEtag,
    // Enables date-based validators (If-Modified-Since / If-Range date form).
    'Last-Modified': object.uploaded.toUTCString(),
    'Cache-Control': route.cacheControl || 'public, max-age=3600',
    'Accept-Ranges': 'bytes',
    [CACHE_STATUS_HEADER]: 'MISS',
  });
  if (servedRange) {
    const last = servedRange.offset + servedRange.length - 1;
    headers.set('Content-Range', `bytes ${servedRange.offset}-${last}/${object.size}`);
  }

  // Add Content-Disposition for downloadable files
  // Use route.forceDownload if explicitly set, otherwise fall back to content-type based logic
  const shouldDownload = route.forceDownload ?? shouldForceDownload(contentType);
  if (shouldDownload) {
    const filename = validation.sanitizedKey.split('/').pop() || 'download';
    headers.set('Content-Disposition', `attachment; filename="${filename}"`);
  }

  // Sent straight to the client with no cache write: any partial response and
  // any HEAD. A 206 must never enter caches.default — the entry is keyed on URL
  // alone, so one client's byte range would be replayed to every subsequent
  // requester as if it were the whole object. A HEAD has no body here: stored,
  // it would answer later GETs with an empty file.
  if (!cacheKey || servedRange || !objectBody) {
    console.log(
      JSON.stringify({
        level: 'info',
        message: 'R2 uncached serve',
        ...logFields,
        status: servedRange ? 206 : 200,
      }),
    );
    return new Response(objectBody ?? null, { headers, status: servedRange ? 206 : 200 });
  }

  // Stream the body using tee() to avoid buffering entire file in memory
  const [clientStream, cacheStream] = objectBody.tee();
  const response = new Response(clientStream, { headers });

  // Store in cache (don't await - let it happen in background)
  // Create a new response for caching (without the cache status header)
  const cacheHeaders = new Headers(headers);
  cacheHeaders.delete(CACHE_STATUS_HEADER);
  const responseToCache = new Response(cacheStream, { headers: cacheHeaders });

  // Use waitUntil to cache in background
  try {
    c.executionCtx.waitUntil(cache.put(cacheKey, responseToCache));
  } catch {
    // executionCtx may not be available in tests
  }

  console.log(
    JSON.stringify({
      level: 'info',
      message: 'R2 cache MISS',
      ...logFields,
    }),
  );

  return response;
}

// getContentTypeFromKey imported from @bifrost/shared

/**
 * Determine if content should trigger download
 */
function shouldForceDownload(contentType: string): boolean {
  const downloadTypes = [
    'application/zip',
    'application/x-tar',
    'application/x-gzip',
    'application/pdf',
    'application/octet-stream',
  ];

  return downloadTypes.includes(contentType);
}

// =============================================================================
// Link preview (v1.48.0)
// =============================================================================

/**
 * The preview document for a fetcher, or how the file path continues:
 * `'uncached'` when the `head` finds no object or fails (the ordinary path
 * answers, its 404 for a missing object, without the cache), `'file'` when
 * the file has no card (an image: it previews as itself; without a `written`
 * preview, anything the automatic card leaves out). GET and
 * HEAD get the same status and headers; `Range` and the conditional headers
 * are ignored (fetchers need a 200 `text/html`). `no-store` and no
 * `cache.put`: the edge cache keys on the URL alone, so a cached document
 * would reach people. `Vary: User-Agent` tells other caches the answer
 * depends on the agent. No `Content-Disposition`. The log lines name the
 * domain, the route path, the bucket and the platform (`servingLogFields`),
 * never the key.
 */
async function linkPreviewResponse(
  c: Context<AppEnv>,
  route: KVRouteConfig,
  written: ServablePreview | null,
  bucket: R2Bucket,
  key: string,
  platform: string,
  requestUrl: URL,
  logFields: ReturnType<typeof servingLogFields>,
): Promise<Response | 'uncached' | 'file'> {
  let object: R2Object | null;
  try {
    object = await bucket.head(key);
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'R2 link preview head failed — serving the file path',
        ...logFields,
        errorName: errorName(error),
      }),
    );
    return 'uncached';
  }
  if (!object) return 'uncached';
  const contentType =
    object.httpMetadata?.contentType || getContentTypeFromKey(key) || 'application/octet-stream';
  if (!isCardEligibleFile(route, contentType)) return 'file';
  const host = requestUrl.hostname;
  const kind = written ? null : automaticPreview(route, host, contentType)?.kind;
  if (!written && (!kind || appShowsFile(platform, kind, route.path))) return 'file';
  // The picture of the file, only while it is one of these very bytes
  const picture = await fittingPicture(c.env, route, host, object.etag);
  const shown = linkCardPreview(route, written, host, contentType, picture);
  if (!shown) return 'file';
  const preview = buildLinkPreviewDocument(
    shown.preview,
    shown.automatic ? null : (route.bucket ?? 'files'),
    requestUrl,
    key,
    contentType,
  );

  const body = new TextEncoder().encode(renderLinkPreviewHtml(preview));
  // The catch-all records no file download for this response
  c.set('linkPreviewPlatform', platform);
  console.log(
    JSON.stringify({
      level: 'info',
      message: 'R2 link preview',
      ...logFields,
      platform,
      ...(shown.automatic && { automatic: true }),
      ...(picture && { picture: true }),
    }),
  );
  // A HEAD gets the same headers; the runtime sends no body for it
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      Vary: 'User-Agent',
    },
  });
}
