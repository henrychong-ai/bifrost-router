import type { AllR2BucketName, R2ObjectInfo } from '@bifrost/shared';
import {
  ALL_R2_BUCKETS,
  CommentSchema,
  HIDDEN_KEY_CHARACTER_MESSAGE,
  hasHiddenKeyCharacter,
  mediaVideoType,
  normalizeR2Key,
  ownEntry,
  PREVIEW_SOURCE_MAX_BYTES,
  R2MoveRequestSchema,
  R2RenameRequestSchema,
  R2UpdateCommentRequestSchema,
  R2UpdateMetadataRequestSchema,
  READ_ONLY_BUCKETS,
  STORAGE_LIST_MATERIALISE_CAP,
  STORE_NOTE_CHANGED,
  STORE_OBJECT_EXISTS,
  STORE_WRITE_UNCONFIRMED,
  sanitizeComment,
} from '@bifrost/shared';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { recordAuditLog } from '../db/analytics';
import {
  deleteFileCommentAsRead,
  type FileCommentRecord,
  getFileComment,
  getFileCommentOrUnreadable,
  listFileComments,
  restoreFileComment,
  setFileComment,
} from '../db/file-comments';
import { ifRangeMatches } from '../handlers/r2';
import { refuseMediaAddress } from '../middleware/media-address';
import type { AppEnv, Bindings, MediaGrant } from '../types';
import { ALL_BUCKET_BINDINGS, isValidR2Bucket } from '../types';
import { type ByteRange, isR2InvalidRange, parseByteRange } from '../utils/byte-range';
import { checkPurgeKey, purgeR2CacheForObject } from '../utils/cache';
import { CodedHTTPException } from '../utils/coded-http-exception';
import { knownRequest, readKnownForm, refuseUnknownFields } from '../utils/known-fields';
import { issueMediaToken, MEDIA_TOKEN_PARAM } from '../utils/media-address';
import { MEDIA_ADDRESS_RESPONSE_HEADERS } from '../utils/media-response';
import { validateR2Key } from '../utils/path-validation';
import { writeBodyLimit } from '../utils/write-body-limit';
import {
  pictureFileChanged,
  pictureStands,
  picturesLeft,
  pictureUpload,
  refusePictureName,
  schedulePictureRemoval,
} from './automatic-pictures';
import { checkPreviewImageNotInUse } from './route-preview-image';
import {
  auditFile,
  createOnly,
  getActorInfo,
  newHeaderError,
  objectChanged,
  onlyOver,
  purgeObjectCache,
  relocateObject,
  type StaleObject,
  saveUploadNote,
  settingsToStore,
  stillThere,
  storageRefusal,
  toR2ObjectInfo,
  type UploadSettings,
  unsavedNote,
  writeUnconfirmed,
} from './storage-writes';

const DEFAULT_R2_COPY_SIZE_LIMIT_MB = 100;

export function getR2CopySizeLimit(env?: Record<string, unknown>): number {
  const envLimit = env?.['R2_COPY_SIZE_LIMIT_MB'];
  if (typeof envLimit === 'string') {
    const mb = Number(envLimit);
    if (!Number.isNaN(mb) && mb > 0) return mb * 1024 * 1024;
  }
  return DEFAULT_R2_COPY_SIZE_LIMIT_MB * 1024 * 1024;
}

function getBucket(env: Bindings, bucketName: string): R2Bucket | null {
  // Own entries only: the name is the URL's, and `constructor` names no bucket
  const bindingName = ownEntry(ALL_BUCKET_BINDINGS, bucketName);
  if (!bindingName) return null;
  return ((env as Record<string, unknown>)[bindingName] as R2Bucket | undefined) ?? null;
}

function isReadOnlyBucket(name: string): boolean {
  return (READ_ONLY_BUCKETS as readonly string[]).includes(name);
}

/**
 * Attach a file comment record (if any) onto an R2ObjectInfo, in place, or say
 * that it could not be read.
 * Centralises the field-copy so the list + meta handlers stay in sync.
 */
function attachComment(
  info: R2ObjectInfo,
  fc: FileCommentRecord | null | 'unreadable',
): R2ObjectInfo {
  if (fc === 'unreadable') {
    info.commentUnreadable = true;
  } else if (fc) {
    info.comment = fc.comment;
    info.commentUpdatedBy = fc.updatedBy;
    info.commentUpdatedAt = fc.updatedAt;
  }
  return info;
}

/**
 * Read a JSON request body and check it against its schema.
 *
 * Malformed JSON and a body of the wrong shape both answer 400, and both are
 * decided here — before the handler makes any R2 or D1 call. The handler's own
 * checks (empty values, `validateR2Key`, bucket lookups) still run afterwards.
 */
async function parseJsonBody<S extends z.ZodObject>(
  c: Context<AppEnv>,
  schema: S,
  what: string,
): Promise<z.output<S>> {
  const raw: unknown = await c.req.json<unknown>().catch(() => {
    throw new HTTPException(400, { message: 'Invalid JSON body' });
  });
  refuseUnknownFields(raw, schema.shape);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join('.');
    const reason = issue?.message ?? 'validation failed';
    throw new HTTPException(400, {
      message: `Invalid ${what}: ${field ? `${field}: ${reason}` : reason}`,
    });
  }
  return parsed.data;
}

/**
 * The most of a JSON body a storage write reads: two keys of at most 1,024
 * bytes, or a note of 1,000 characters, stay far below the first even with
 * every character escaped. The file settings hold three header values.
 */
const JSON_WRITE_MAX_BYTES = 16 * 1024;
const METADATA_WRITE_MAX_BYTES = 32 * 1024;
const jsonWriteLimit = writeBodyLimit(JSON_WRITE_MAX_BYTES, 'storage writes');

/** The purge after a write at one place, recorded there. */
const purgeStored = (c: Context<AppEnv>, object: StaleObject): void =>
  purgeObjectCache(c, `${object.bucket}/${object.key}`, [object]);

export const storageRoutes = new Hono<AppEnv>();

/**
 * The plain upload conflict (v1.48.0: with the code `STORE_OBJECT_EXISTS`
 * beside the unchanged text, so a client can tell it from the preview-image
 * refusal): the key holds an object and the upload does not overwrite, or
 * another writer created it while this upload ran.
 */
function objectExistsRefusal(key: string) {
  return { success: false, error: `Object already exists: ${key}`, code: STORE_OBJECT_EXISTS };
}

// GET /pictures-left - Pictures of files that could not be removed: the removal runs
// after the answer to the write, so the dashboard asks here
storageRoutes.get('/pictures-left', async c => {
  const pictures = await readOrUnavailable(picturesLeft(c.env));
  return c.json({ success: true, data: { pictures } });
});

// GET /purge-check - Whether Cloudflare takes the key of the automatic cache purges: they
// run after the answer to the write, so the dashboard asks here
storageRoutes.get('/purge-check', async c =>
  c.json({ success: true, data: await checkPurgeKey(c.env) }),
);

// GET /buckets - List all R2 buckets
storageRoutes.get('/buckets', async c => {
  return c.json({
    success: true,
    data: {
      buckets: ALL_R2_BUCKETS.map(name => ({
        name,
        access: isReadOnlyBucket(name) ? ('read-only' as const) : ('read-write' as const),
      })),
    },
  });
});

/**
 * Max direct entries (folders + files) materialised in one offset-mode list.
 * Storage lists with delimiter='/', so this bounds a single folder, not the
 * whole bucket. Set to the R2 per-call ceiling (1000) so offset mode is always a
 * SINGLE `bucket.list` call — no cursor loop. Folders larger than this surface
 * `capped:true` and `meta.totalIsExact:false`, and the dashboard says so. The
 * value is the shared `STORAGE_LIST_MATERIALISE_CAP`, which the User Guide reads.
 */
const LIST_MATERIALISE_CAP = STORAGE_LIST_MATERIALISE_CAP;

// GET /:bucket/objects - List objects
//
// Two pagination modes, selected by which query param is present:
//  - Offset mode (dashboard, default): `offset?` + `limit?`. The folder-scoped
//    listing (delimiter='/') is materialised in ONE capped R2 list call, a
//    `total` is synthesised (R2 has no count API), and the COMBINED folders-first
//    list is sliced [offset, offset+limit]. Returns `meta:{total,count,offset,
//    limit,hasMore,totalIsExact}` plus `capped:true` when the folder exceeds
//    the cap. When capped, `total` is a floor, `hasMore` turns false at the cap
//    and `meta.totalIsExact` is false: entries past the cap exist but cannot be
//    reached by paging (narrow the prefix instead). Powers the Storage tab's
//    prev/next + page-size pagination.
//  - Cursor mode (MCP / programmatic, back-compat): when no `offset` is supplied,
//    a single R2 list returns {objects, truncated, cursor, delimitedPrefixes}
//    exactly as before — no `meta`. Unchanged for MCP callers.
storageRoutes.get('/:bucket/objects', async c => {
  const bucketName = c.req.param('bucket');
  const bucket = getBucket(c.env, bucketName);
  if (!bucket) {
    throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
  }

  const prefix = c.req.query('prefix') || undefined;
  const cursor = c.req.query('cursor') || undefined;
  const delimiter = c.req.query('delimiter') ?? '/';
  const limitParam = c.req.query('limit');
  const offsetParam = c.req.query('offset');
  const limit = Math.min(Math.max(Number(limitParam) || 100, 1), 1000);

  // Attach D1 file comments (best-effort) for a page's objects.
  const withComments = async (objs: R2ObjectInfo[]): Promise<R2ObjectInfo[]> => {
    const commentMap = await listFileComments(
      c.env.DB,
      bucketName,
      objs.map(o => o.key),
    );
    for (const obj of objs) {
      attachComment(obj, commentMap ? (commentMap.get(obj.key) ?? null) : 'unreadable');
    }
    return objs;
  };

  // --- Legacy / cursor mode (default; MCP + programmatic callers) ---
  // Selected whenever no `offset` is supplied. Unchanged: a single R2 list
  // (optionally with a cursor) returning the legacy shape and no `meta`. MCP
  // forward-cursor pagination keeps working — its first call has no offset, so it
  // still gets a cursor.
  const offsetProvided = offsetParam !== undefined && offsetParam !== '';
  if (!offsetProvided) {
    const listed = await bucket.list({
      prefix,
      cursor,
      limit,
      delimiter: delimiter || undefined,
      include: ['httpMetadata', 'customMetadata'],
    } as R2ListOptions & { include: string[] });

    const objects = await withComments(listed.objects.map(toR2ObjectInfo));

    return c.json({
      success: true,
      data: {
        objects,
        truncated: listed.truncated,
        cursor: listed.truncated ? listed.cursor : undefined,
        delimitedPrefixes: listed.delimitedPrefixes,
      },
    });
  }

  // --- Offset mode (dashboard) ---
  // Materialise the folder-scoped listing in ONE capped call, synthesise a total,
  // and slice the COMBINED folders-first list [offset, offset+limit].
  // Coerce offset to a finite, non-negative integer (NaN/negative → 0; reject
  // Infinity which would serialise meta.offset as null).
  const offsetNum = Number(offsetParam);
  const offset = Number.isFinite(offsetNum) ? Math.max(Math.floor(offsetNum), 0) : 0;

  const listed = await bucket.list({
    prefix,
    limit: LIST_MATERIALISE_CAP,
    delimiter: delimiter || undefined,
    include: ['httpMetadata', 'customMetadata'],
  } as R2ListOptions & { include: string[] });

  const allFolders = listed.delimitedPrefixes;
  const allObjects: R2ObjectInfo[] = listed.objects.map(toR2ObjectInfo);
  const folderCount = allFolders.length;
  const total = folderCount + allObjects.length;
  // More direct entries than we materialised — total is a floor, not exact.
  const capped = listed.truncated;

  // Slice the combined [folders ++ objects] window so a page can straddle the
  // folder/file boundary while preserving folders-first order.
  const pageEnd = offset + limit;
  const pageFolders = allFolders.slice(
    Math.min(offset, folderCount),
    Math.min(pageEnd, folderCount),
  );
  const pageObjects = await withComments(
    allObjects.slice(Math.max(offset - folderCount, 0), Math.max(pageEnd - folderCount, 0)),
  );

  return c.json({
    success: true,
    data: {
      objects: pageObjects,
      delimitedPrefixes: pageFolders,
      // Keep `truncated` meaningful for any non-cursor reader: true iff capped.
      truncated: capped,
      capped,
      meta: {
        total,
        count: pageFolders.length + pageObjects.length,
        offset,
        limit,
        hasMore: pageEnd < total,
        // False when the folder holds more entries than were materialised:
        // `total` is then a floor and `hasMore` describes only those entries.
        totalIsExact: !capped,
      },
    },
  });
});

// GET /:bucket/meta/:key{.+} - Get object metadata
storageRoutes.get('/:bucket/meta/:key{[\\s\\S]+}', async c => {
  const bucketName = c.req.param('bucket');
  const key = c.req.param('key');
  const bucket = getBucket(c.env, bucketName);
  if (!bucket) {
    throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
  }

  const validation = validateR2Key(key);
  if (!validation.valid) {
    throw new HTTPException(400, { message: validation.error ?? 'Invalid R2 key' });
  }

  const obj = await bucket.head(validation.sanitizedKey);
  if (!obj) {
    throw new HTTPException(404, { message: `Object not found: ${validation.sanitizedKey}` });
  }

  // Attach the file comment (best-effort) for the detail panel.
  const info = attachComment(
    toR2ObjectInfo(obj),
    await getFileCommentOrUnreadable(c.env.DB, bucketName, validation.sanitizedKey),
  );

  return c.json({ success: true, data: info });
});

/**
 * The headers of a download answer (v1.49.0): the object's type, its quoted entity tag (`httpEtag`,
 * never the raw unquoted `etag`, which is an invalid entity-tag and makes R2
 * reject a client echoing it back; and the form `If-Range` compares against),
 * its upload date, `Accept-Ranges`, and never a cache. Every download is a
 * download, never a page (v1.39.0): `attachment` and `nosniff`, so a
 * stored HTML or script file fetched through the admin API cannot render on
 * the origin that serves it. The dashboard's proxy enforces the same.
 */
function downloadHeaders(obj: R2Object, length: number, contentType?: string): Headers {
  const headers = new Headers({
    'Content-Length': String(length),
    ETag: obj.httpEtag,
    'Last-Modified': obj.uploaded.toUTCString(),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'Content-Disposition': 'attachment',
    'X-Content-Type-Options': 'nosniff',
  });
  const type = contentType ?? obj.httpMetadata?.contentType;
  if (type) headers.set('Content-Type', type);
  return headers;
}

/**
 * The single byte range a GET asks for, judged against `head` (v1.49.0):
 * null for no usable range, or a stale `If-Range` (RFC 9110 §13.1.5: the
 * whole object is then sent, whatever the range said).
 */
function requestedRange(c: Context<AppEnv>, head: R2Object): ByteRange | null {
  const rangeHeader = c.req.header('Range');
  if (rangeHeader === undefined) return null;
  const ifRange = c.req.header('If-Range');
  if (ifRange !== undefined && !ifRangeMatches(ifRange, head)) return null;
  const range = parseByteRange(rangeHeader, head.size);
  return range.kind === 'none' ? null : range;
}

/**
 * The catch for a ranged read (v1.49.0): R2's own refusal of a range the
 * object it reads cannot satisfy (`isR2InvalidRange`) is the shorter-object
 * race, answered by the caller; any other read failure is storage being
 * unavailable, a retryable 503, never a refused address or a fallback.
 */
function rangeRejectedOrUnavailable(error: unknown): 'rejected' {
  if (isR2InvalidRange(error)) return 'rejected';
  return storageUnavailable();
}

/** The retryable answer for a storage read that failed (v1.49.0). */
function storageUnavailable(): never {
  throw new CodedHTTPException(503, 'STORE_OP_FAILED', 'Storage is unavailable. Please retry.');
}

/**
 * A download's other R2 reads (the metadata read, the recovery read, the
 * whole-object read): a read that rejects is storage being unavailable, the
 * same retryable 503 as a failed ranged read, never a generic 500. A missing
 * object is still `null`, answered by the caller.
 */
function readOrUnavailable<T>(read: Promise<T>): Promise<T> {
  return read.catch(() => storageUnavailable());
}

/**
 * The 416 answer for an unsatisfiable range: the download's own headers
 * (`downloadHeaders`: the quoted ETag, Last-Modified, Accept-Ranges, no-store,
 * attachment and nosniff; the media hardening too when `extra` is it), no
 * body and no type, and `Content-Range: bytes *` + `/size`.
 */
function unsatisfiable(obj: R2Object, extra: Readonly<Record<string, string>> = {}): Response {
  const headers = downloadHeaders(obj, 0);
  headers.delete('Content-Type');
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  headers.set('Content-Range', `bytes */${obj.size}`);
  return new Response(null, { status: 416, headers });
}

/** 206 for a slice, 200 for the whole object. */
function partialOrWhole(
  body: ReadableStream,
  headers: Headers,
  size: number,
  slice: ByteRange | null,
): Response {
  if (slice?.kind !== 'range') return new Response(body, { headers });
  headers.set('Content-Range', `bytes ${slice.offset}-${slice.offset + slice.length - 1}/${size}`);
  return new Response(body, { status: 206, headers });
}

/** The film type, or null when `obj` may not be served through an address. */
function servableFilmType(obj: R2Object, key: string): string | null {
  const type = mediaVideoType(obj.httpMetadata?.contentType, key);
  return type && obj.size <= PREVIEW_SOURCE_MAX_BYTES ? type : null;
}

/**
 * A download through a signed media address (v1.49.0): only the film the address was issued for
 * (bucket, key and R2 version), only while it is still a film within the size
 * limit, with the hardened headers (`MEDIA_ADDRESS_RESPONSE_HEADERS`). Every
 * failure, a missing object included, is the one fixed refusal: nothing here
 * names a key.
 */
async function serveMediaAddress(c: Context<AppEnv>, grant: MediaGrant): Promise<Response> {
  // The address was verified against the URL's own path; the router's
  // parameters must name the same object
  if (grant.bucket !== c.req.param('bucket') || grant.key !== c.req.param('key')) {
    return refuseMediaAddress('path');
  }
  const bucket = isValidR2Bucket(grant.bucket) ? getBucket(c.env, grant.bucket) : null;
  const validation = validateR2Key(grant.key);
  if (!bucket || !validation.valid) return refuseMediaAddress('path');
  const objectKey = validation.sanitizedKey;

  const head = await readOrUnavailable(bucket.head(objectKey));
  if (!head) return refuseMediaAddress('gone');
  if (head.version !== grant.version) return refuseMediaAddress('version');
  const type = servableFilmType(head, objectKey);
  if (!type) return refuseMediaAddress('type');

  const hardened = (length: number) => {
    const headers = downloadHeaders(head, length, type);
    for (const [name, value] of Object.entries(MEDIA_ADDRESS_RESPONSE_HEADERS)) {
      headers.set(name, value);
    }
    return headers;
  };
  // HEAD is answered from the metadata, whole, and opens no body
  if (c.req.method === 'HEAD') return new Response(null, { headers: hardened(head.size) });

  const range = requestedRange(c, head);
  if (range?.kind === 'unsatisfiable') {
    return unsatisfiable(head, MEDIA_ADDRESS_RESPONSE_HEADERS);
  }
  const slice = range?.kind === 'range' ? range : null;
  // R2 rejects a range the object read can no longer satisfy (replaced by a
  // shorter one since `head`): that object is not the address's version
  const read = await bucket
    .get(objectKey, slice ? { range: { offset: slice.offset, length: slice.length } } : undefined)
    .catch(rangeRejectedOrUnavailable);
  if (read === 'rejected') return refuseMediaAddress('version');
  if (!read) return refuseMediaAddress('gone');
  // The version is checked on the object actually read, not only on `head`
  if (read.version !== grant.version) {
    await read.body.cancel().catch(() => {});
    return refuseMediaAddress('version');
  }
  return partialOrWhole(read.body, hardened(slice ? slice.length : read.size), read.size, slice);
}

/**
 * Record who read a backup: an `r2_download` audit row for each answer that sends
 * bytes of a file in a read-only bucket, whole or a slice. A backup holds every route
 * and QR code. The files of the other buckets leave no row: the dashboard reads them by
 * itself, to show and to picture them, and most are served at a public address. A
 * script and an MCP tool read through this route too. A HEAD, a 416 and a refusal send
 * no bytes and leave no row. The row can neither fail nor delay the download.
 */
function recordBackupDownload(c: Context<AppEnv>, response: Response): void {
  const bucket = c.req.param('bucket') ?? '';
  if (!isReadOnlyBucket(bucket) || c.req.method === 'HEAD') return;
  if (response.status !== 200 && response.status !== 206) return;
  const key = validateR2Key(c.req.param('key') ?? '').sanitizedKey;
  // `bytes 0-3/10`, only on a slice, whose Content-Length is the slice's
  const [, range, whole] =
    response.headers.get('Content-Range')?.match(/^bytes (\d+-\d+)\/(\d+)$/) ?? [];
  auditFile(c, 'r2_download', `${bucket}/${key}`, {
    bucket,
    key,
    size: Number(whole ?? response.headers.get('Content-Length')),
    ...(range && { range }),
  });
}

/**
 * GET (and HEAD) /:bucket/objects/:key{.+} - Download an object
 *
 * Streams the object, whole or one byte range (v1.49.0): a single `Range: bytes=` gives 206 with
 * `Content-Range`, an unsatisfiable one 416, and an `If-Range` whose one
 * validator no longer matches gives the whole object. Anything else in
 * `Range` is ignored, and a HEAD is answered from the metadata, whole. A
 * request with a verified signed media address (`mediaGrant`, set by the
 * admin chain) is served by `serveMediaAddress` instead. A read of a backup is
 * recorded (`recordBackupDownload`).
 */
storageRoutes.get('/:bucket/objects/:key{[\\s\\S]+}', async c => {
  const grant = c.get('mediaGrant');
  // Awaited here, not handed back: a refusal before its first read is an
  // already-rejected promise, which workerd reports as unhandled while it is
  // only being adopted by this handler's promise
  const response = await (grant
    ? serveMediaAddress(c, grant)
    : serveDownload(c, c.req.param('bucket'), c.req.param('key')));
  recordBackupDownload(c, response);
  return response;
});

/** A download with the admin key: the object, whole or one range. */
async function serveDownload(
  c: Context<AppEnv>,
  bucketName: string,
  key: string,
): Promise<Response> {
  const bucket = getBucket(c.env, bucketName);
  if (!bucket) {
    throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
  }

  const validation = validateR2Key(key);
  if (!validation.valid) {
    throw new HTTPException(400, { message: validation.error ?? 'Invalid R2 key' });
  }
  const objectKey = validation.sanitizedKey;
  const notFound = () => new HTTPException(404, { message: `Object not found: ${objectKey}` });
  const whole = async () => {
    const obj = await readOrUnavailable(bucket.get(objectKey));
    if (!obj) throw notFound();
    return new Response(obj.body, { headers: downloadHeaders(obj, obj.size) });
  };

  if (c.req.method === 'HEAD') {
    const head = await readOrUnavailable(bucket.head(objectKey));
    if (!head) throw notFound();
    return new Response(null, { headers: downloadHeaders(head, head.size) });
  }
  // A plain download is one read, as before
  if (c.req.header('Range') === undefined) return whole();

  // A range: the size is read first, then the slice. A slice of another
  // version than the one sized (replaced between the two reads) is dropped
  // and the new version is sent whole
  const head = await readOrUnavailable(bucket.head(objectKey));
  if (!head) throw notFound();
  const range = requestedRange(c, head);
  if (range?.kind === 'unsatisfiable') return unsatisfiable(head);
  if (range?.kind !== 'range') return whole();
  const read = await bucket
    .get(objectKey, { range: { offset: range.offset, length: range.length } })
    .catch(rangeRejectedOrUnavailable);
  if (read === 'rejected') {
    // R2 refused the range: the object was replaced by a shorter one since
    // `head`. Judge the range again against what is there now: 416 when it
    // still cannot be met, else the new version whole (never a retried slice)
    const now = await readOrUnavailable(bucket.head(objectKey));
    if (!now) throw notFound();
    if (requestedRange(c, now)?.kind === 'unsatisfiable') return unsatisfiable(now);
    return whole();
  }
  if (!read) throw notFound();
  if (read.version !== head.version) {
    await read.body.cancel().catch(() => {});
    return whole();
  }
  return partialOrWhole(read.body, downloadHeaders(read, range.length), read.size, range);
}

const MediaAddressBodySchema = z.looseObject({ key: z.string().min(1) });

/**
 * An object key as a URL path, encoded segment by segment: the dashboard
 * nginx refuses an encoded `/` (`%2F`) in an /api path, so a whole-key
 * `encodeURIComponent` would make every address of a film in a folder
 * unusable (as the dashboard's `objectKeySegments`).
 */
function keyPath(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}

/**
 * POST /:bucket/media-address - A signed address for ONE film (v1.49.0), for
 * a `<video>` element, which cannot send the dashboard's custom header.
 *
 * Body `{ key }`. A catalogue bucket only (400 for `bifrost-backups`); the
 * object must exist (404) and be a film (`mediaVideoType`, 400) within
 * `PREVIEW_SOURCE_MAX_BYTES` (413). The address is bound to the bucket, the
 * key, the object's current R2 version and an expiry, and lives
 * `MEDIA_ADDRESS_TTL_SECONDS`; the HMAC key is derived from `ADMIN_API_KEY`
 * (`src/utils/media-address.ts`). With one admin key, any keyed caller may
 * ask, and the
 * address works only through the dashboard nginx's media rule (or a direct
 * keyed request that sends the same fetch metadata). `url` is a path on the
 * dashboard origin: the download plus `?media=`.
 */
storageRoutes.post('/:bucket/media-address', knownRequest(), jsonWriteLimit, async c => {
  const bucketName = c.req.param('bucket');
  const bucket = getBucket(c.env, bucketName);
  if (!bucket) {
    throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
  }
  if (!isValidR2Bucket(bucketName)) {
    throw new HTTPException(400, {
      message: 'Media addresses are issued for catalogue buckets only.',
    });
  }
  const body = await parseJsonBody(c, MediaAddressBodySchema, 'media address request');
  const validation = validateR2Key(body.key);
  if (!validation.valid) {
    throw new HTTPException(400, { message: validation.error ?? 'Invalid R2 key' });
  }

  const objectKey = validation.sanitizedKey;
  // A storage outage is the retryable 503, as on the download
  const head = await readOrUnavailable(bucket.head(objectKey));
  if (!head) {
    // A fixed text: the answer names no object key
    throw new HTTPException(404, { message: 'Object not found' });
  }
  if (!mediaVideoType(head.httpMetadata?.contentType, objectKey)) {
    throw new HTTPException(400, { message: 'Media addresses are issued for films only.' });
  }
  if (head.size > PREVIEW_SOURCE_MAX_BYTES) {
    throw new HTTPException(413, { message: 'This file is too large to open in the browser.' });
  }

  // The admin key check ran before this handler, so the key is set
  const { token, expiresAt } = await issueMediaToken(
    c.env.ADMIN_API_KEY ?? '',
    { bucket: bucketName, key: objectKey, version: head.version },
    Date.now(),
  );
  const url = `/api/storage/${encodeURIComponent(bucketName)}/objects/${keyPath(objectKey)}?${MEDIA_TOKEN_PARAM}=${token}`;
  return c.json(
    { success: true, data: { url, expiresAt: new Date(expiresAt).toISOString() } },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

// POST /:bucket/upload - Upload file
storageRoutes.post('/:bucket/upload', knownRequest(), async c => {
  const bucketName = c.req.param('bucket');
  if (isReadOnlyBucket(bucketName)) {
    return c.json({ success: false, error: `Bucket is read-only: ${bucketName}` }, 403);
  }

  const bucket = getBucket(c.env, bucketName);
  if (!bucket) {
    throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
  }

  const body = await readKnownForm(c, {
    known: [
      'file',
      'key',
      'overwrite',
      'comments',
      'expectedVersion',
      'cacheControl',
      'contentDisposition',
      'pictureOf',
    ],
    files: ['file'],
    flags: ['overwrite'],
  });
  const file = body['file'];
  const key = body['key'];
  const overwrite = body['overwrite'] === 'true';
  // With `overwrite`: the `version` of the object to replace. The
  // upload is refused unless that very version is there
  const expectedVersion = body['expectedVersion'];
  // Optional free-text comment. Only touch the comment store when the field is
  // present, so an overwrite that omits it preserves the existing note.
  const commentsRaw = body['comments'];
  const commentProvided = typeof commentsRaw === 'string';

  if (!file || !(file instanceof File)) {
    throw new HTTPException(400, { message: 'File is required' });
  }
  if (!key || typeof key !== 'string') {
    throw new HTTPException(400, { message: 'Key is required' });
  }
  if (expectedVersion !== undefined && !overwrite) {
    throw new HTTPException(400, { message: 'expectedVersion needs overwrite=true' });
  }
  const { cacheControl, contentDisposition } = body;
  const sentSettings: UploadSettings = {
    ...(typeof cacheControl === 'string' && { cacheControl }),
    ...(typeof contentDisposition === 'string' && { contentDisposition }),
  };

  // Key normalization (v1.27.0, flag-gated) — a NEW-key site. Normalize to
  // lowercase-kebab when R2_KEY_NORMALIZE === 'sanitize'. Replace-keeps-existing-key:
  // when OVERWRITING and the normalized key would differ from an EXISTING object stored
  // at the raw key, keep the raw key so the overwrite hits that object instead of
  // orphaning it under a new key. That read is also the existence read below: a second
  // one could find it deleted, and the upload would then create a key it should not. A
  // caller that names the version it replaces names its exact key too
  let normalizeKey = expectedVersion === undefined && c.env.R2_KEY_NORMALIZE === 'sanitize'; // gitleaks:allow
  let existingAtRaw: R2Object | null = null;
  if (normalizeKey && overwrite) {
    const raw = validateR2Key(key);
    if (raw.valid && normalizeR2Key(raw.sanitizedKey) !== raw.sanitizedKey) {
      existingAtRaw = await bucket.head(raw.sanitizedKey);
      if (existingAtRaw) normalizeKey = false;
    }
  }

  const validation = validateR2Key(key, { normalize: normalizeKey });
  if (!validation.valid) {
    throw new HTTPException(400, { message: validation.error ?? 'Invalid R2 key' });
  }

  // Validate an over-length comment before any side effect (parity with the
  // dedicated comment endpoint — reject rather than silently truncate).
  if (commentProvided) {
    const parsedUploadComment = CommentSchema.safeParse(commentsRaw);
    if (!parsedUploadComment.success) {
      throw new HTTPException(400, {
        message: `Invalid comment: ${
          parsedUploadComment.error.issues[0]?.message ?? 'validation failed'
        }`,
      });
    }
  }

  // The picture the dashboard made of a file: only so can a key under
  // `previews/auto/` be written, with no other field, and only while that file is
  // there unchanged
  const picture = await pictureUpload(bucket, bucketName, validation.sanitizedKey, {
    pictureOf: body['pictureOf'],
    file,
    plain: Object.keys(body).every(name => ['file', 'key', 'pictureOf'].includes(name)),
  });
  if (picture === 'changed') return pictureFileChanged(c);

  const existing = existingAtRaw ?? (await bucket.head(validation.sanitizedKey));
  if (expectedVersion !== undefined && existing?.version !== expectedVersion) {
    return objectChanged(c, validation.sanitizedKey, 'your file was not stored');
  }
  if (existing && !overwrite) {
    // The plain conflict carries a code, so a client can tell it from the in-use refusal
    // below
    return c.json(objectExistsRefusal(validation.sanitizedKey), 409);
  }

  // The version the last read below finds is this one, or the upload is
  // refused, so these are the values a sent one is compared with
  const refusedHeader = newHeaderError({ contentType: file.type, ...sentSettings }, existing);
  if (refusedHeader) throw new HTTPException(400, { message: refusedHeader });

  // No new object under a key with hidden characters, judged on the key as sent (the
  // normaliser would drop them silently). Replacing an object already stored under that
  // very key is not a new key
  if (hasHiddenKeyCharacter(key) && existing?.key !== key) {
    throw new HTTPException(400, { message: HIDDEN_KEY_CHARACTER_MESSAGE });
  }

  // An object a route shows as its link-preview image is never replaced: the route
  // stores the size measured when it named the image, and nothing measures a
  // replacement. Publish it under a new key and repoint the route. Checked only when the
  // upload would replace an object, after the key checks and the existence read every
  // overwrite makes. The one scan also gives the cache purge below the routes serving
  // the object; a scan that fails writes nothing (`checkPreviewImageNotInUse`)
  let servingRoutes: ReadonlyArray<{ domain: string; path: string }> | undefined;
  if (existing) {
    const check = await checkPreviewImageNotInUse(
      c.env,
      'replace',
      bucketName,
      validation.sanitizedKey,
    );
    if (check.refusal) return c.json(check.refusal, 409);
    servingRoutes = check.serving;
  }

  // Read again after the route scan, which can take long. The settings kept are those of
  // this read, and one saved since the first read (the same bytes, so the condition of
  // the put would not see it) is not undone
  const replaced = existing && (await bucket.head(validation.sanitizedKey));
  if (existing && replaced?.version !== existing.version) {
    return objectChanged(c, validation.sanitizedKey, 'your file was not stored');
  }

  // A key the `head` found empty is written create-only: another writer may have created
  // it meanwhile, and an unconditional put would replace its object. A replacement is
  // written only over the object the last `head` found, so one deleted meanwhile does
  // not come back and a newer one is not lost. R2 answers `null`, storing nothing, when
  // the condition fails, and nothing below runs. A file part without a type says nothing
  // about the new bytes: a replacement then keeps the stored type
  const contentType = file.type || (replaced?.httpMetadata?.contentType ?? '');
  const recordUpload = (outcome: Record<string, unknown>) =>
    auditFile(
      c,
      existing ? 'r2_replace' : 'r2_upload',
      `${bucketName}/${validation.sanitizedKey}`,
      {
        bucket: bucketName,
        key: validation.sanitizedKey,
        contentType,
        overwrite,
        ...(existing && { replaced: { size: existing.size, etag: existing.etag } }),
        ...outcome,
      },
    );
  const purge = () =>
    purgeStored(c, { bucket: bucketName, key: validation.sanitizedKey, serving: servingRoutes });
  // The note at the key before the file is stored: the replaced file's
  // own, or one an earlier file left there. Only that one is written over or
  // cleared below. An upload that touches no note does not read it
  const noteBefore =
    commentProvided || !existing
      ? await getFileCommentOrUnreadable(c.env.DB, bucketName, validation.sanitizedKey)
      : null;
  const storing = bucket.put(validation.sanitizedKey, file.stream(), {
    httpMetadata: { contentType, ...settingsToStore(sentSettings, replaced) },
    onlyIf: replaced ? onlyOver(replaced) : createOnly(),
  });
  // A picture is looked at again once it is stored, also when storage reported a
  // failure, and when the dialog that sent it was closed meanwhile; one that was
  // there already is not this request's
  const look = () => picture && pictureStands(c, bucket, validation.sanitizedKey, picture);
  const looking = picture && storing.then(answer => answer && look(), look);
  if (looking) {
    try {
      c.executionCtx.waitUntil(looking);
    } catch {
      // executionCtx not available (e.g., in tests)
    }
  }
  const replacedFile = existing && {
    bucket: bucketName,
    key: existing.key,
    etag: existing.etag,
  };
  let uploaded: R2Object | null;
  try {
    uploaded = await storing;
  } catch (cause) {
    recordUpload({ size: file.size, unconfirmed: true });
    purge();
    if (replacedFile) schedulePictureRemoval(c, replacedFile, { inDoubt: true });
    const about = [
      commentProvided &&
        commentsRaw.trim() &&
        `Its note was not saved. ${unsavedNote(commentsRaw)}`,
      !existing &&
        noteBefore !== null &&
        'If the file is there, it may show the note of an earlier file: check it.',
    ].filter(Boolean);
    return writeUnconfirmed(
      c,
      bucketName,
      validation.sanitizedKey,
      'upload',
      cause,
      about.map(sentence => ` ${sentence}`).join(''),
    );
  }
  if (!uploaded) {
    if (existing) return objectChanged(c, validation.sanitizedKey, 'your file was not stored');
    return c.json(objectExistsRefusal(validation.sanitizedKey), 409);
  }

  // The file is stored; what cannot be done for its note is said in the answer.
  // A new file starts without a note: one an earlier file left at its key, by a
  // delete or move outside Bifrost or a half-finished move, is not its own
  let noteWarning: string | undefined;
  let savedNote: string | null = null;
  if (commentProvided) {
    const saved = await saveUploadNote(
      c.env.DB,
      {
        bucket: bucketName,
        binding: bucket,
        key: validation.sanitizedKey,
        version: uploaded.version,
      },
      { comment: commentsRaw, updatedBy: getActorInfo(c).login, read: noteBefore },
    );
    savedNote = saved.stored;
    noteWarning = saved.noteWarning;
  } else if (!existing) {
    const cleared =
      noteBefore === 'unreadable'
        ? 'failed'
        : await deleteFileCommentAsRead(c.env.DB, bucketName, validation.sanitizedKey, noteBefore);
    if (cleared === 'failed') {
      noteWarning =
        'The file was stored. It may show the note of an earlier file at this key: check it.';
    }
  }

  recordUpload({
    size: uploaded.size,
    ...(commentProvided && { comment: savedNote }),
    ...(noteWarning !== undefined && { noteNotSaved: true }),
  });

  // Replacing an object leaves the OLD bytes cached at every edge PoP under the
  // same URLs. A first upload has nothing cached to invalidate.
  if (existing) purge();
  // The same bytes again keep their picture
  if (replacedFile && replacedFile.etag !== uploaded.etag) schedulePictureRemoval(c, replacedFile);

  const stands = await looking;
  if (stands === 'taken-back') return pictureFileChanged(c);
  if (stands === 'unknown') {
    throw new HTTPException(503, {
      message: 'It could not be confirmed that the picture still fits its file. Try again.',
    });
  }

  return c.json(
    {
      success: true,
      data: { ...toR2ObjectInfo(uploaded), ...(noteWarning !== undefined && { noteWarning }) },
    },
    201,
  );
});

// DELETE /:bucket/objects/:key{.+} - Delete object
//
// Query: expectedVersion? - the `version` of the object to delete. Refused with
// 409 STORE_OBJECT_CHANGED unless that very version is there.
storageRoutes.delete(
  '/:bucket/objects/:key{[\\s\\S]+}',
  knownRequest(['expectedVersion'], { noBody: true }),
  async c => {
    const bucketName = c.req.param('bucket');
    if (isReadOnlyBucket(bucketName)) {
      return c.json({ success: false, error: `Bucket is read-only: ${bucketName}` }, 403);
    }

    const key = c.req.param('key');
    const bucket = getBucket(c.env, bucketName);
    if (!bucket) {
      throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
    }

    const validation = validateR2Key(key);
    if (!validation.valid) {
      throw new HTTPException(400, { message: validation.error ?? 'Invalid R2 key' });
    }

    const expectedVersion = c.req.query('expectedVersion');
    const refuseChanged = () =>
      objectChanged(c, validation.sanitizedKey, 'this delete was not carried out');

    const existing = await bucket.head(validation.sanitizedKey);
    if (expectedVersion !== undefined && existing?.version !== expectedVersion) {
      return refuseChanged();
    }
    if (!existing) {
      throw new HTTPException(404, { message: `Object not found: ${validation.sanitizedKey}` });
    }

    // v1.48.0: an object a route (or a domain default) shows as its
    // link-preview image is never deleted (the card would show a missing
    // image); the same check as an overwrite, after the key check and the
    // existence read. Its scan also gives the purge below the routes serving
    // the object
    const check = await checkPreviewImageNotInUse(
      c.env,
      'delete',
      bucketName,
      validation.sanitizedKey,
    );
    if (check.refusal) return c.json(check.refusal, 409);

    // The note that goes with the file, as it is now. One that cannot
    // be read stays behind, and the file is deleted all the same: the next file
    // stored at the key clears it
    const note = await getFileCommentOrUnreadable(c.env.DB, bucketName, validation.sanitizedKey);

    // R2 has no conditional delete, so the version is read again here, after the
    // route scan above, which can take long, whether or not the caller
    // named one: what goes is the file this call found first. A replacement stored
    // between this read and the delete is still lost: that window is very small,
    // and it cannot be closed here
    const now = await bucket.head(validation.sanitizedKey);
    if (now?.version !== existing.version) return refuseChanged();

    // A delete that storage reports as failed may have been applied: it
    // is one when nothing is there any more
    let failure: { cause: unknown } | null = null;
    try {
      await bucket.delete(validation.sanitizedKey);
    } catch (cause) {
      const gone = await bucket.head(validation.sanitizedKey).then(
        left => left === null,
        () => false,
      );
      if (!gone) failure = { cause };
    }

    // Remove that note so it does not appear on a later file at the key; never the
    // note of a new file there, also when a rename carried it
    if (!failure && note !== 'unreadable') {
      await deleteFileCommentAsRead(c.env.DB, bucketName, validation.sanitizedKey, note);
    }

    auditFile(c, 'r2_delete', `${bucketName}/${validation.sanitizedKey}`, {
      bucket: bucketName,
      key: validation.sanitizedKey,
      size: existing.size,
      ...(failure && { unconfirmed: true }),
    });

    // The bytes are gone but every edge PoP still holds them. Purge the URLs that
    // served this key, or the object stays readable until max-age expires.
    purgeStored(c, { bucket: bucketName, key: validation.sanitizedKey, serving: check.serving });
    schedulePictureRemoval(
      c,
      { bucket: bucketName, key: existing.key, etag: existing.etag },
      { inDoubt: failure !== null },
    );

    if (failure) {
      return writeUnconfirmed(c, bucketName, validation.sanitizedKey, 'delete', failure.cause);
    }
    return c.json({ success: true, message: `Deleted: ${validation.sanitizedKey}` });
  },
);

// POST /:bucket/rename - Rename/move object
storageRoutes.post('/:bucket/rename', knownRequest(), jsonWriteLimit, async c => {
  const bucketName = c.req.param('bucket');
  if (isReadOnlyBucket(bucketName)) {
    return c.json({ success: false, error: `Bucket is read-only: ${bucketName}` }, 403);
  }

  const bucket = getBucket(c.env, bucketName);
  if (!bucket) {
    throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
  }

  const { oldKey, newKey } = await parseJsonBody(c, R2RenameRequestSchema, 'rename request');

  if (!oldKey || !newKey) {
    throw new HTTPException(400, { message: 'Both oldKey and newKey are required' });
  }

  const oldValidation = validateR2Key(oldKey);
  if (!oldValidation.valid) {
    throw new HTTPException(400, { message: `Invalid oldKey: ${oldValidation.error}` });
  }

  // NEW-key site → normalize the destination (v1.27.0, flag-gated). The source
  // (oldKey) references an existing object and is NOT normalized.
  const newValidation = validateR2Key(newKey, {
    normalize: c.env.R2_KEY_NORMALIZE === 'sanitize',
  });
  if (!newValidation.valid) {
    throw new HTTPException(400, { message: `Invalid newKey: ${newValidation.error}` });
  }
  if (hasHiddenKeyCharacter(newKey)) {
    throw new HTTPException(400, { message: `Invalid newKey: ${HIDDEN_KEY_CHARACTER_MESSAGE}` });
  }
  refusePictureName(bucketName, newValidation.sanitizedKey);

  const copySizeLimit = getR2CopySizeLimit(c.env);
  const headResult = await bucket.head(oldValidation.sanitizedKey);
  if (!headResult) {
    throw new HTTPException(404, {
      message: `Object not found: ${oldValidation.sanitizedKey}`,
    });
  }
  if (headResult.size > copySizeLimit) {
    const sizeMB = (headResult.size / (1024 * 1024)).toFixed(1);
    const limitMB = (copySizeLimit / (1024 * 1024)).toFixed(0);
    throw new HTTPException(413, {
      message: `Object too large for rename (${sizeMB} MB). Copy operations are limited to ${limitMB} MB to avoid Worker CPU timeout.`,
    });
  }

  // The destination first (before the source is opened, so no answer here
  // leaves its body unread)
  const existing = await bucket.head(newValidation.sanitizedKey);
  if (existing) {
    return c.json(
      { success: false, error: `Destination already exists: ${newValidation.sanitizedKey}` },
      409,
    );
  }

  return relocateObject(
    c,
    'rename',
    { bucket: bucketName, binding: bucket, key: oldValidation.sanitizedKey },
    { bucket: bucketName, binding: bucket, key: newValidation.sanitizedKey },
    headResult,
  );
});

// POST /:bucket/move - Move object to a different bucket
storageRoutes.post('/:bucket/move', knownRequest(), jsonWriteLimit, async c => {
  const sourceBucketName = c.req.param('bucket');
  if (isReadOnlyBucket(sourceBucketName)) {
    return c.json(
      { success: false, error: `Source bucket is read-only: ${sourceBucketName}` },
      403,
    );
  }

  const sourceBucket = getBucket(c.env, sourceBucketName);
  if (!sourceBucket) {
    throw new HTTPException(404, { message: `Source bucket not found: ${sourceBucketName}` });
  }

  const {
    key,
    destinationBucket: destBucketName,
    destinationKey,
  } = await parseJsonBody(c, R2MoveRequestSchema, 'move request');

  if (!key) {
    throw new HTTPException(400, { message: 'key is required' });
  }
  if (!destBucketName) {
    throw new HTTPException(400, { message: 'destinationBucket is required' });
  }

  if (isReadOnlyBucket(destBucketName)) {
    return c.json(
      { success: false, error: `Destination bucket is read-only: ${destBucketName}` },
      403,
    );
  }

  const destBucket = getBucket(c.env, destBucketName);
  if (!destBucket) {
    throw new HTTPException(404, { message: `Destination bucket not found: ${destBucketName}` });
  }

  const keyValidation = validateR2Key(key);
  if (!keyValidation.valid) {
    throw new HTTPException(400, { message: `Invalid key: ${keyValidation.error}` });
  }

  // Absent means `null` or omitted, and only that. An EMPTY destinationKey is a
  // key like any other and goes through the validator, which refuses it — it
  // used to skip validation and write the object to the empty key.
  const hasDestinationKey = destinationKey !== undefined && destinationKey !== null;
  const finalDestKey = destinationKey ?? keyValidation.sanitizedKey;
  // NEW-key site → normalize the destination (v1.27.0, flag-gated). The source
  // key references an existing object and is NOT normalized; an absent
  // destinationKey keeps the existing key (move to another bucket, same key).
  const destKeyValidation = hasDestinationKey
    ? validateR2Key(destinationKey, { normalize: c.env.R2_KEY_NORMALIZE === 'sanitize' })
    : { valid: true as const, sanitizedKey: finalDestKey };
  if (!destKeyValidation.valid) {
    throw new HTTPException(400, { message: `Invalid destinationKey: ${destKeyValidation.error}` });
  }
  // The key the destination gets, also when it is the source's own
  if (hasHiddenKeyCharacter(finalDestKey)) {
    throw new HTTPException(400, {
      message: `Invalid destinationKey: ${HIDDEN_KEY_CHARACTER_MESSAGE}`,
    });
  }
  refusePictureName(destBucketName, destKeyValidation.sanitizedKey);

  const copySizeLimit = getR2CopySizeLimit(c.env);
  const headResult = await sourceBucket.head(keyValidation.sanitizedKey);
  if (!headResult) {
    throw new HTTPException(404, {
      message: `Object not found: ${keyValidation.sanitizedKey}`,
    });
  }
  if (headResult.size > copySizeLimit) {
    const sizeMB = (headResult.size / (1024 * 1024)).toFixed(1);
    const limitMB = (copySizeLimit / (1024 * 1024)).toFixed(0);
    throw new HTTPException(413, {
      message: `Object too large for move (${sizeMB} MB). Copy operations are limited to ${limitMB} MB to avoid Worker CPU timeout.`,
    });
  }

  const destExisting = await destBucket.head(destKeyValidation.sanitizedKey);
  if (destExisting) {
    return c.json(
      {
        success: false,
        error: `Destination already exists: ${destBucketName}/${destKeyValidation.sanitizedKey}`,
      },
      409,
    );
  }

  return relocateObject(
    c,
    'move',
    { bucket: sourceBucketName, binding: sourceBucket, key: keyValidation.sanitizedKey },
    { bucket: destBucketName, binding: destBucket, key: destKeyValidation.sanitizedKey },
    headResult,
  );
});

// PUT /:bucket/metadata/:key{.+} - Update metadata
//
// JSON body: { contentType?, cacheControl?, contentDisposition?, expectedVersion? }
// With `expectedVersion` only that version of the object is changed.
storageRoutes.put(
  '/:bucket/metadata/:key{[\\s\\S]+}',
  knownRequest(),
  writeBodyLimit(METADATA_WRITE_MAX_BYTES, 'file settings'),
  async c => {
    const bucketName = c.req.param('bucket');
    if (isReadOnlyBucket(bucketName)) {
      return c.json({ success: false, error: `Bucket is read-only: ${bucketName}` }, 403);
    }

    const key = c.req.param('key');
    const bucket = getBucket(c.env, bucketName);
    if (!bucket) {
      throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
    }

    const validation = validateR2Key(key);
    if (!validation.valid) {
      throw new HTTPException(400, { message: validation.error ?? 'Invalid R2 key' });
    }

    refusePictureName(bucketName, validation.sanitizedKey);

    const { contentType, cacheControl, contentDisposition, expectedVersion } = await parseJsonBody(
      c,
      R2UpdateMetadataRequestSchema,
      'metadata update',
    );

    // One read gives the size, the version and the bytes, so each is checked on the very
    // object that is written back. Every refusal lets go of its body
    const original = await bucket.get(validation.sanitizedKey);
    const release = async () => original?.body.cancel().catch(() => {});
    if (expectedVersion !== undefined && original?.version !== expectedVersion) {
      await release();
      return objectChanged(c, validation.sanitizedKey, 'its details were not saved');
    }
    if (!original) {
      throw new HTTPException(404, { message: `Object not found: ${validation.sanitizedKey}` });
    }
    // Nothing to change, so nothing is written, recorded or purged
    if (
      contentType === undefined &&
      cacheControl === undefined &&
      contentDisposition === undefined
    ) {
      await release();
      return c.json({ success: true, data: toR2ObjectInfo(original) });
    }
    const refused = newHeaderError({ contentType, cacheControl, contentDisposition }, original);
    if (refused) {
      await release();
      throw new HTTPException(400, { message: refused });
    }
    const copySizeLimit = getR2CopySizeLimit(c.env);
    if (original.size > copySizeLimit) {
      await release();
      const sizeMB = (original.size / (1024 * 1024)).toFixed(1);
      const limitMB = (copySizeLimit / (1024 * 1024)).toFixed(0);
      throw new HTTPException(413, {
        message: `Object too large for metadata update (${sizeMB} MB). Copy operations are limited to ${limitMB} MB to avoid Worker CPU timeout.`,
      });
    }

    const updatedMetadata: R2HTTPMetadata = {
      ...original.httpMetadata,
      ...(contentType !== undefined && { contentType }),
      ...(cacheControl !== undefined && { cacheControl }),
      ...(contentDisposition !== undefined && { contentDisposition }),
    };

    // Only over the object just read: one deleted meanwhile does not come back,
    // and newer content is not replaced by the older bytes
    /** Record the change, and purge the served URLs: their headers changed. */
    const recordUpdate = (outcome: Record<string, unknown>) => {
      auditFile(c, 'r2_metadata_update', `${bucketName}/${validation.sanitizedKey}`, {
        bucket: bucketName,
        key: validation.sanitizedKey,
        contentType,
        cacheControl,
        contentDisposition,
        ...outcome,
      });
      purgeStored(c, { bucket: bucketName, key: validation.sanitizedKey });
    };
    const written = { bucket: bucketName, key: original.key, etag: original.etag };
    let updated: R2Object | null;
    try {
      updated = await bucket.put(validation.sanitizedKey, original.body, {
        httpMetadata: updatedMetadata,
        ...(original.customMetadata !== undefined && { customMetadata: original.customMetadata }),
        onlyIf: onlyOver(original),
      });
    } catch (cause) {
      await release();
      recordUpdate({ unconfirmed: true });
      schedulePictureRemoval(c, written, { inDoubt: true });
      return writeUnconfirmed(c, bucketName, validation.sanitizedKey, 'details update', cause);
    }
    if (!updated) {
      // A stream the put already locked cannot be cancelled, which is harmless
      await release();
      return objectChanged(c, validation.sanitizedKey, 'its details were not saved');
    }

    recordUpdate({});
    // As after a rename: written again, a file uploaded in parts has another ETag
    if (updated.etag !== written.etag) schedulePictureRemoval(c, written);

    return c.json({
      success: true,
      data: toR2ObjectInfo(updated),
    });
  },
);

// PUT /:bucket/comment/:key{.+} - Set or clear a file's free-text comment
//
// JSON body: { comment: string | null, expectedComment?: string | null }
//
// The note is stored in the D1 `file_comments` sidecar — NOT in R2 metadata —
// so the edit copies no object. Unlike the metadata endpoint, this works
// regardless of file size (no copy-size guard) and an empty/null comment clears
// the note. With `expectedComment` (null: no note) only that note is
// changed; without it, only the one this call read first. Refused with 409
// STORE_NOTE_CHANGED otherwise.
storageRoutes.put('/:bucket/comment/:key{[\\s\\S]+}', knownRequest(), jsonWriteLimit, async c => {
  const bucketName = c.req.param('bucket');
  if (isReadOnlyBucket(bucketName)) {
    return c.json({ success: false, error: `Bucket is read-only: ${bucketName}` }, 403);
  }

  const key = c.req.param('key');
  const bucket = getBucket(c.env, bucketName);
  if (!bucket) {
    throw new HTTPException(404, { message: `Bucket not found: ${bucketName}` });
  }

  const validation = validateR2Key(key);
  if (!validation.valid) {
    throw new HTTPException(400, { message: validation.error ?? 'Invalid R2 key' });
  }

  // The `comment` field is required (send null or '' to clear). A missing field
  // is rejected rather than silently clearing the note — that keeps this
  // explicit-set endpoint from contradicting the "absent = preserve" semantics
  // the upload path uses.
  const { comment, expectedComment } = await parseJsonBody(
    c,
    R2UpdateCommentRequestSchema,
    "comment update (send a string, or null/'' to clear)",
  );

  // The object must exist — don't create comment rows for non-existent keys.
  const head = await bucket.head(validation.sanitizedKey);
  if (!head) {
    throw new HTTPException(404, { message: `Object not found: ${validation.sanitizedKey}` });
  }

  const before = await getFileComment(c.env.DB, bucketName, validation.sanitizedKey);
  const noteChanged = () =>
    storageRefusal(
      c,
      409,
      STORE_NOTE_CHANGED,
      `The note of ${validation.sanitizedKey} was changed meanwhile, so yours was not saved. Look at the current note, then try again.`,
    );
  const wanted = sanitizeComment(comment);
  const answerNote = (note: FileCommentRecord | null) =>
    c.json({
      success: true,
      data: {
        bucket: bucketName,
        key: validation.sanitizedKey,
        comment: note?.comment ?? null,
        commentUpdatedBy: note?.updatedBy ?? null,
        commentUpdatedAt: note?.updatedAt ?? null,
      },
    });
  if (expectedComment !== undefined && (before?.comment ?? null) !== expectedComment) {
    // It says what was asked for already: the first try was applied, and only its
    // answer was lost
    return (before?.comment ?? null) === wanted ? answerNote(before) : noteChanged();
  }
  const updatedBy = getActorInfo(c).login;
  const recordNote = (after: string | null, outcome: Record<string, unknown> = {}) =>
    auditFile(c, 'r2_comment_update', `${bucketName}/${validation.sanitizedKey}`, {
      bucket: bucketName,
      key: validation.sanitizedKey,
      comment: { before: before?.comment ?? null, after },
      ...outcome,
    });
  const unsaved = wanted === null ? '' : ` ${unsavedNote(wanted)}`;
  const saved = await setFileComment(c.env.DB, {
    bucket: bucketName,
    key: validation.sanitizedKey,
    comment,
    updatedBy,
    read: before,
  }).catch((cause: unknown) => ({ cause }));
  if (saved !== 'changed' && 'cause' in saved) {
    // The database gave no answer: the note can have been written all the same
    recordNote(wanted, { unconfirmed: true });
    return writeUnconfirmed(c, bucketName, validation.sanitizedKey, 'note', saved.cause, unsaved);
  }
  if (saved === 'changed') return noteChanged();

  // The note was written for the file seen above. One that was renamed, replaced
  // or deleted since does not have it: the place gets back what it had
  const there = await stillThere({
    bucket: bucketName,
    binding: bucket,
    key: validation.sanitizedKey,
    version: head.version,
  });
  if (there !== 'yes') {
    const undone =
      there !== 'unknown' &&
      (await restoreFileComment(
        c.env.DB,
        { bucket: bucketName, key: validation.sanitizedKey },
        saved.stored,
        before,
      ));
    if (undone === 'restored' && there === 'replaced') {
      return objectChanged(c, validation.sanitizedKey, 'the note was not saved', unsaved);
    }
    // Gone: a rename may have read the note, and given it to the file's new place,
    // before it was taken back here. Otherwise it may still be here
    recordNote(saved.stored?.comment ?? null, { unconfirmed: true });
    return storageRefusal(
      c,
      500,
      STORE_WRITE_UNCONFIRMED,
      `${validation.sanitizedKey} may have been changed, renamed or deleted while its note was saved. Look where the note is before you save it again.${unsaved}`,
    );
  }

  recordNote(saved.stored?.comment ?? null);
  return answerNote(saved.stored);
});

/**
 * POST /:bucket/purge-cache/:key - Purge CDN cache for an R2 object
 *
 * Uses the Cloudflare Zone Cache Purge API to globally invalidate cache
 * across all edge PoPs for all routes serving this R2 object.
 *
 * Requires CLOUDFLARE_API_TOKEN with Zone > Cache Purge permission.
 * Gracefully degrades without it (returns URLs but purged=0).
 * No address serves a read-only bucket, so there is nothing to purge: 403.
 */
storageRoutes.post(
  '/:bucket/purge-cache/:key{[\\s\\S]+}',
  knownRequest([], { noBody: true }),
  async c => {
    const bucketName = c.req.param('bucket') as AllR2BucketName;
    const key = c.req.param('key');

    if (isReadOnlyBucket(bucketName)) {
      return c.json({ success: false, error: `Bucket is read-only: ${bucketName}` }, 403);
    }
    if (!ALL_R2_BUCKETS.includes(bucketName)) {
      return c.json({ success: false, error: `Unknown bucket: ${bucketName}` }, 400);
    }

    const result = await purgeR2CacheForObject(
      c.env.ROUTES,
      bucketName,
      key,
      c.env.CLOUDFLARE_API_TOKEN,
    );

    // Record audit log
    try {
      const actor = getActorInfo(c);
      c.executionCtx.waitUntil(
        recordAuditLog(c.env.DB, {
          action: 'r2_cache_purge',
          domain: 'bifrost.example.com',
          path: `/${bucketName}/${key}`,
          actorLogin: actor.login,
          actorName: actor.name,
          details: JSON.stringify({
            bucket: bucketName,
            key,
            purged: result.purged,
            failed: result.failed,
            urls: result.urls,
            // false when the route listing failed: route URLs may be missing
            routeDiscoveryComplete: result.routeDiscoveryComplete,
          }),
          ipAddress: c.req.header('CF-Connecting-IP') || null,
        }),
      );
    } catch {
      // executionCtx not available in tests
    }

    return c.json({ success: true, data: result });
  },
);
