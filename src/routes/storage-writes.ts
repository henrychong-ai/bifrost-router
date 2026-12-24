/**
 * What the storage writes share: which version a write is for, a note that stays
 * with its file, and what is said when a write did not finish.
 *
 * R2 has no transaction over two objects, no conditional delete, and no
 * condition on a version, and a note is stored apart from its file (D1). So
 * every write names what it read, looks again right before it changes
 * something, and says what is there when it cannot tell that it succeeded.
 * Whatever may have been done is recorded in the audit log and purged from the
 * cache before the caller is told.
 */
import {
  type AuditAction,
  OBJECT_HEADER_NAMES,
  type ObjectHeaderName,
  objectHeaderError,
  type R2ObjectInfo,
  STORE_OBJECT_CHANGED,
  STORE_WRITE_UNCONFIRMED,
} from '@bifrost/shared';
import type { Context } from 'hono';
import { recordAuditLog } from '../db/analytics';
import { type FileCommentRecord, restoreFileComment, setFileComment } from '../db/file-comments';
import type { AppEnv } from '../types';
import { purgeR2CacheForObject } from '../utils/cache';
import { errorName } from '../utils/error-name';

/** A coded refusal or failure of a storage write: `{ success, error, message }`. */
export const storageRefusal = (
  c: Context<AppEnv>,
  status: 409 | 500,
  code: string,
  message: string,
): Response => c.json({ success: false as const, error: code, message }, status);

export function toR2ObjectInfo(obj: R2Object): R2ObjectInfo {
  return {
    key: obj.key,
    size: obj.size,
    etag: obj.etag,
    version: obj.version,
    uploaded: obj.uploaded.toISOString(),
    httpMetadata: obj.httpMetadata
      ? {
          contentType: obj.httpMetadata.contentType,
          cacheControl: obj.httpMetadata.cacheControl,
          contentDisposition: obj.httpMetadata.contentDisposition,
          contentLanguage: obj.httpMetadata.contentLanguage,
          contentEncoding: obj.httpMetadata.contentEncoding,
        }
      : undefined,
    customMetadata: obj.customMetadata,
  };
}

export function getActorInfo(c: { req: { header: (name: string) => string | undefined } }): {
  login: string;
  name: string | null;
} {
  const login = c.req.header('Tailscale-User-Login') || 'api-key';
  const name = c.req.header('Tailscale-User-Name') || null;
  return { login, name };
}

/**
 * Fire-and-forget edge-cache purge for one object key.
 *
 * Deliberately NOT inside an audit-logging try block: cache invalidation is a
 * correctness concern (stale bytes keep serving from every PoP until max-age
 * expires) and must not be skipped because an unrelated audit write threw.
 *
 * The purge promise carries its own rejection handler. An unhandled rejection
 * inside `waitUntil` can abort the whole invocation, so a transient Cloudflare
 * API failure must never take the mutation's response down with it — it is
 * logged and swallowed.
 */
export function purgeObjectCache(
  c: Context<AppEnv>,
  bucket: string,
  key: string,
  /**
   * The routes serving the object, when the write has already listed them
   * (v1.48.0: the preview-image check's scan), so the purge does not scan
   * the route namespace a second time
   */
  servingRoutes?: ReadonlyArray<{ domain: string; path: string }>,
): void {
  try {
    c.executionCtx.waitUntil(
      purgeR2CacheForObject(
        c.env.ROUTES,
        bucket,
        key,
        c.env.CLOUDFLARE_API_TOKEN,
        servingRoutes,
      ).catch(error => {
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'cache purge failed',
            // The bucket, never the object key (v1.47.0)
            bucket,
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
 * The R2 `put` condition "only if no object exists at the key" (v1.48.0): the
 * RFC 7232 `If-None-Match: *` header, which R2's `onlyIf` accepts (every
 * conditional header but `If-Range`). A failed condition makes `put` answer
 * `null` and store nothing. A fresh `Headers` each call: one is never shared
 * between writes.
 */
export function createOnly(): Headers {
  return new Headers({ 'If-None-Match': '*' });
}

/**
 * The R2 `put` condition "only over the object that was read": a put over a key whose
 * object was deleted or replaced since answers `null` and stores nothing. R2 compares
 * the ETag, a hash of the bytes; it has no condition on the version, so the same bytes
 * stored again with other metadata (a metadata update among them) pass, and those
 * settings are lost.
 */
export const onlyOver = (read: R2Object): R2Conditional => ({ etagMatches: read.etag });

/**
 * The 409 for a write or delete meant for another version, by
 * `expectedVersion` or refused by `onlyOver`. The answer names the key to the
 * caller that sent it; nothing is logged.
 */
export function objectChanged(
  c: Context<AppEnv>,
  key: string,
  unsaved: string,
  more = '',
): Response {
  return storageRefusal(
    c,
    409,
    STORE_OBJECT_CHANGED,
    `${key} was changed or deleted meanwhile, so ${unsaved}. Check what is there now, then try again.${more}`,
  );
}

/** The settings an upload may send, and a replacement otherwise keeps. */
const UPLOAD_SETTINGS = ['cacheControl', 'contentDisposition'] as const;
export type UploadSettings = Partial<Record<(typeof UPLOAD_SETTINGS)[number], string>>;

/**
 * Why a header sent for `stored` is refused, or null: the first one outside the
 * limits of `objectHeaderError`. One equal to what is stored is never refused,
 * whatever it is: sending it back changes nothing.
 */
export function newHeaderError(
  sent: Partial<Record<ObjectHeaderName, string | undefined>>,
  stored: R2Object | null,
): string | null {
  for (const name of OBJECT_HEADER_NAMES) {
    const value = sent[name];
    if (value === undefined || value === stored?.httpMetadata?.[name]) continue;
    const refused = objectHeaderError(name, value);
    if (refused) return refused;
  }
  return null;
}

/**
 * The Cache-Control and Content-Disposition an upload stores: each as the caller sent
 * it, else as the replaced object had it. An empty value sent stores none. Nothing
 * else is taken over: a Content-Encoding, a Content-Language, an expiry and the custom
 * metadata describe the old bytes.
 */
export function settingsToStore(sent: UploadSettings, replaced: R2Object | null): R2HTTPMetadata {
  const cacheControl = sent.cacheControl ?? replaced?.httpMetadata?.cacheControl;
  const contentDisposition = sent.contentDisposition ?? replaced?.httpMetadata?.contentDisposition;
  return {
    ...(cacheControl && { cacheControl }),
    ...(contentDisposition && { contentDisposition }),
  };
}

/**
 * The answer to a write that storage reported as failed: it may have been carried out
 * all the same, now or a moment later. The caller has recorded and purged it as if it
 * had. The answer names the key to the caller that sent it; the log line gets the
 * bucket and the error's class only.
 */
export function writeUnconfirmed(
  c: Context<AppEnv>,
  bucket: string,
  key: string,
  write: string,
  cause: unknown,
): Response {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'A storage write has no known outcome',
      code: STORE_WRITE_UNCONFIRMED,
      write,
      bucket,
      errorName: errorName(cause),
    }),
  );
  return storageRefusal(
    c,
    500,
    STORE_WRITE_UNCONFIRMED,
    `Storage reported a failure for the ${write} of ${key}, but it may have been carried out. Look at what is stored there before you repeat it.`,
  );
}

/** Record a storage write in the audit log, after the answer; never the write's failure. */
export function auditWrite(
  c: Context<AppEnv>,
  action: AuditAction,
  path: string,
  details: Record<string, unknown>,
): void {
  try {
    const actor = getActorInfo(c);
    c.executionCtx.waitUntil(
      recordAuditLog(c.env.DB, {
        domain: 'storage',
        action,
        actorLogin: actor.login,
        actorName: actor.name,
        path,
        details: JSON.stringify(details),
        ipAddress: c.req.header('CF-Connecting-IP') || null,
      }),
    );
  } catch {
    // executionCtx not available in tests - skip audit logging
  }
}

/** One stored object a rename or move works on: where it is, and which version. */
interface StoredVersion {
  bucket: string;
  binding: R2Bucket;
  key: string;
  version: string;
}

/** The end of every answer that a note is not on the file it was meant for: its text, so it is not lost. */
export const unsavedNote = (note: string) => `The note was: "${note}"`;

/**
 * Whether the object at a place is still the version a note was written for; a failed
 * read is `unknown`. A note counts as saved only after this look: it is stored apart
 * from its file, which may have been deleted, renamed or replaced while the note was
 * on its way.
 */
export async function stillThere(file: StoredVersion): Promise<'yes' | 'no' | 'unknown'> {
  try {
    return (await file.binding.head(file.key))?.version === file.version ? 'yes' : 'no';
  } catch {
    return 'unknown';
  }
}

/** Save the note an upload sent, for the version it stored. Never throws: the file is stored. */
export async function saveUploadNote(
  db: D1Database,
  file: StoredVersion,
  note: {
    comment: string;
    updatedBy: string;
    read: FileCommentRecord | null | 'unreadable';
  },
): Promise<{ stored: string | null; noteWarning?: string }> {
  const { bucket, key } = file;
  const { comment, updatedBy, read } = note;
  const notSaved = `The file was stored, but its note was not saved. ${unsavedNote(comment)}`;
  if (read === 'unreadable') return { stored: null, noteWarning: notSaved };
  try {
    const saved = await setFileComment(db, { bucket, key, comment, updatedBy, read });
    if (saved === 'changed') return { stored: null, noteWarning: notSaved };
    const stored = saved.stored?.comment ?? null;
    // Nothing was there and nothing was sent
    if (stored === null && read === null) return { stored };
    const there = await stillThere(file);
    if (there === 'yes') return { stored };
    if (there === 'no') {
      const undone = await restoreFileComment(db, { bucket, key }, saved.stored, read);
      if (undone === 'restored') return { stored: null, noteWarning: notSaved };
    }
    return {
      stored,
      noteWarning: `The file was stored, but it may have been changed, renamed or deleted since: look where its note is. ${unsavedNote(comment)}`,
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Failed to set file comment on upload',
        errorName: errorName(error),
        // The bucket only, never the object key: the upload's audit row holds the key
        bucket,
      }),
    );
    return {
      stored: null,
      noteWarning: `The file was stored, but whether its note was saved is not known: check it. ${unsavedNote(comment)}`,
    };
  }
}
