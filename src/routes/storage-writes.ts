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
  isPreviewImageBucket,
  OBJECT_HEADER_NAMES,
  type ObjectHeaderName,
  objectHeaderError,
  type R2ObjectInfo,
  STORE_MOVE_INCOMPLETE,
  STORE_OBJECT_CHANGED,
  STORE_WRITE_UNCONFIRMED,
} from '@bifrost/shared';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { recordAuditLog } from '../db/analytics';
import {
  copyFileComment,
  deleteFileCommentAsRead,
  type FileCommentRecord,
  getFileComment,
  getFileCommentOrUnreadable,
  restoreFileComment,
  sameNote,
  setFileComment,
} from '../db/file-comments';
import type { AppEnv } from '../types';
import { purgeR2CacheForObject } from '../utils/cache';
import { errorName } from '../utils/error-name';
import { schedulePictureRemoval } from './automatic-pictures';
import { checkPreviewImageNotInUse } from './route-preview-image';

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

/** An object whose cached URLs a storage write makes stale. */
export interface StaleObject {
  bucket: string;
  key: string;
  /**
   * The routes serving the object, when the write has already listed them
   * (v1.48.0: the preview-image check's scan), so the purge does not scan
   * the route namespace a second time
   */
  serving?: ReadonlyArray<{ domain: string; path: string }> | undefined;
}

/**
 * The edge-cache purge after a storage write, in the background: every URL of
 * `objects`, then ONE audit row at the write's own `path` with what came of it: the
 * action of the manual purge, `r2_cache_purge`, with `automatic: true` and counts only.
 * `purged` and `failed` URLs were sent to Cloudflare, `skipped` ones were not (a domain
 * without a zone id). No row when nothing was due, nor on a deployment without
 * `CLOUDFLARE_API_TOKEN`, which purges nothing at all.
 *
 * Deliberately NOT inside an audit-logging try block: cache invalidation is a
 * correctness concern (stale bytes keep serving from every PoP until max-age
 * expires) and must not be skipped because an unrelated audit write threw.
 *
 * The purge promise carries its own rejection handler. An unhandled rejection
 * inside `waitUntil` can abort the whole invocation, so a transient Cloudflare
 * API failure must never take the mutation's response down with it.
 */
export function purgeObjectCache(
  c: Context<AppEnv>,
  path: string,
  objects: readonly StaleObject[],
): void {
  try {
    // Read now, not after the purge: the request is over by then
    const actor = getActorInfo(c);
    const ipAddress = c.req.header('CF-Connecting-IP') || null;
    const token = c.env.CLOUDFLARE_API_TOKEN;
    const purgeAndRecord = async () => {
      const results = await Promise.all(
        objects.map(({ bucket, key, serving }) =>
          purgeR2CacheForObject(c.env.ROUTES, bucket, key, token, serving),
        ),
      );
      const sum = (count: (result: (typeof results)[number]) => number) =>
        results.reduce((total, result) => total + count(result), 0);
      const [due, purged, failed] = [
        sum(({ urls }) => urls.length),
        sum(result => result.purged),
        sum(result => result.failed),
      ];
      const isComplete = results.every(result => result.routeDiscoveryComplete);
      if (!token || (due === 0 && isComplete)) return;
      await recordAuditLog(c.env.DB, {
        domain: 'storage',
        action: 'r2_cache_purge',
        actorLogin: actor.login,
        actorName: actor.name,
        path,
        details: JSON.stringify({
          automatic: true,
          purged,
          failed,
          skipped: due - purged - failed,
          // The routes could not be listed, so a link's own URL may be missing
          ...(!isComplete && { routeDiscoveryComplete: false }),
        }),
        ipAddress,
      });
    };
    c.executionCtx.waitUntil(
      purgeAndRecord().catch(error => {
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'cache purge failed',
            // The bucket, never the object key (v1.47.0)
            bucket: objects[0]?.bucket,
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
  more = '',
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
    `Storage reported a failure for the ${write} of ${key}, but it may have been carried out. Look at what is stored there before you repeat it.${more}`,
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

/**
 * Why a rename or move did not finish:
 * - `copy-unconfirmed`: storage reported the copy as failed, but may have made
 *   it; the original was not touched;
 * - `copy-changed`: the copy was changed or deleted before the original was to
 *   go, so the original was kept;
 * - `source-present`: the delete of the original failed; the copy and the
 *   original as it was copied are both there;
 * - `source-changed`: the original is there, but it is not what was copied,
 *   seen before the delete (then none was tried) or after one that failed;
 * - `unconfirmed`: what is at the two places could not be established.
 */
type IncompleteMove =
  'copy-unconfirmed' | 'copy-changed' | 'source-present' | 'source-changed' | 'unconfirmed';

/** What became of the original: deleted by this call, gone without it, or still there. */
type OriginalOutcome =
  | { state: 'deleted' | 'already-gone' }
  | { state: Exclude<IncompleteMove, 'copy-unconfirmed'>; cause?: unknown };

/**
 * Delete the original of a rename or move once its copy is stored: `deleted`
 * also when the delete reported a failure but had been applied. Otherwise what
 * is there now. The copy is never deleted to undo the move: a delete that failed
 * may still be applied, and the copy would then be the only object.
 *
 * The original is deleted only while the copy is there and the original is still
 * the version that was copied. R2 has no conditional delete, so both are read
 * again just before: a change between those reads and the delete is not seen.
 * That window is very small, and it cannot be closed here.
 */
async function deleteCopiedSource(
  source: StoredVersion,
  copy: StoredVersion,
): Promise<OriginalOutcome> {
  let tried = false;
  try {
    const kept = await copy.binding.head(copy.key);
    if (kept?.version !== copy.version) return { state: 'copy-changed' };
    const now = await source.binding.head(source.key);
    if (!now) return { state: 'already-gone' };
    if (now.version !== source.version) return { state: 'source-changed' };
    tried = true;
    await source.binding.delete(source.key);
    return { state: 'deleted' };
  } catch (cause) {
    try {
      const kept = await copy.binding.head(copy.key);
      const left = await source.binding.head(source.key);
      if (kept?.version !== copy.version) return { state: 'unconfirmed', cause };
      if (!left) return { state: tried ? 'deleted' : 'already-gone' };
      return {
        state: left.version === source.version ? 'source-present' : 'source-changed',
        cause,
      };
    } catch {
      return { state: 'unconfirmed', cause };
    }
  }
}

/**
 * The answer to a half-finished rename or move: what is there and what to do.
 * The log line gets the state, the buckets and the error's class only.
 */
function moveIncomplete(
  c: Context<AppEnv>,
  move: {
    write: 'rename' | 'move';
    incomplete: IncompleteMove;
    cause?: unknown;
    /** The two places, as the caller names them. */
    from: string;
    to: string;
    buckets: { bucket: string; destinationBucket: string };
    /** What is known to be at the new place after a copy without an answer. */
    seen?: string;
    noteWarning?: string | undefined;
  },
): Response {
  const { write, from, to } = move;
  const text: Record<IncompleteMove, string> = {
    'copy-unconfirmed': `Storage reported a failure while the file was copied to ${to}, and ${move.seen}. The original ${from} was not touched. Look at ${to} before you repeat the ${write}.`,
    'copy-changed': `The file was copied to ${to}, but that copy was changed or deleted meanwhile, so the original ${from} was kept. Look at both places before you repeat the ${write}.`,
    'source-present': `The file was copied to ${to}, but the original ${from} could not be deleted, so both exist. Do not repeat the ${write}: look at both files, then decide which to keep.`,
    'source-changed': `The file was copied to ${to}, but the original ${from} has changed since it was copied and was not deleted. Do not repeat the ${write} and do not delete anything: keep what is at both places, and look at it.`,
    unconfirmed: `The file was copied to ${to}, but what is there and at the original ${from} now could not be confirmed. Do not repeat the ${write}: look at both places first, and keep the original until you have seen that the new file is right.`,
  };
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'A rename or move did not finish',
      code: STORE_MOVE_INCOMPLETE,
      write,
      incomplete: move.incomplete,
      ...move.buckets,
      ...(move.cause !== undefined && { errorName: errorName(move.cause) }),
    }),
  );
  return storageRefusal(
    c,
    500,
    STORE_MOVE_INCOMPLETE,
    [text[move.incomplete], move.noteWarning].filter(Boolean).join(' '),
  );
}

/** The end of every answer that a note is not on the file it was meant for: its text, so it is not lost. */
export const unsavedNote = (note: string) => `The note was: "${note}"`;

/** The notes read before a copy: the file's own, and one an earlier file left at the new place. */
interface MoveNotes {
  note: FileCommentRecord | null;
  leftover: FileCommentRecord | null;
}

/**
 * The end of a rename or move whose copy is stored. The copy gets the note first,
 * while the original is still there: no new file can be at the old place then, so the
 * note read there is this file's. Then the original goes, and its note with it, as far
 * as that is still the one the copy got.
 */
async function finishMove(
  db: D1Database,
  source: StoredVersion,
  copy: StoredVersion,
  { note, leftover }: MoveNotes,
): Promise<{ outcome: OriginalOutcome; noteWarning?: string }> {
  const versionAt = ({ binding, key }: StoredVersion) =>
    binding.head(key).then(
      there => there?.version,
      () => undefined,
    );
  // An edit made since the first read belongs to the copy too, but only if the
  // original was still there after it was read: else it can be another file's
  const now = await getFileCommentOrUnreadable(db, source.bucket, source.key);
  const unchanged = (await versionAt(source)) === source.version;
  const carried = unchanged && now !== 'unreadable' ? now : note;
  const copyThere = (await versionAt(copy)) === copy.version;
  const given = copyThere && (await copyFileComment(db, copy, carried, leftover));

  const outcome = await deleteCopiedSource(source, copy);
  if (outcome.state === 'copy-changed') {
    // What is at the new place is not this copy, so the note is taken back
    const back = given && (await deleteFileCommentAsRead(db, copy.bucket, copy.key, carried));
    return back === 'failed'
      ? {
          outcome,
          noteWarning: `The new place may still show the note of the original: check it. ${unsavedNote(carried?.comment ?? '')}`,
        }
      : { outcome };
  }
  if (!given) {
    return {
      outcome,
      noteWarning: carried
        ? `Its note was not carried to the new file; save it there again. ${unsavedNote(carried.comment)}`
        : 'Whether the new file shows the right note could not be ensured: check it.',
    };
  }
  // Neither place is certain, so the note is given back as well
  if (outcome.state === 'unconfirmed' && carried) {
    return {
      outcome,
      noteWarning: `The new place may show the note of the original, also on another file: check it. ${unsavedNote(carried.comment)}`,
    };
  }
  if (outcome.state !== 'deleted') return { outcome };

  const last = await getFileCommentOrUnreadable(db, source.bucket, source.key);
  if (last === 'unreadable') {
    return {
      outcome,
      noteWarning:
        'Whether the note was changed at the old place in the last moment could not be read: check the note of the new file.',
    };
  }
  if (!sameNote(last, carried)) {
    // Changed since the copy got it: by an edit in the last moment, or by a new
    // file at the old place. Which one cannot be told, so nothing is moved
    return {
      outcome,
      noteWarning: `The note was changed or removed at the old place in the last moment, and the new file has it as it was before: check it.${last ? ` ${unsavedNote(last.comment)}` : ''}`,
    };
  }
  await deleteFileCommentAsRead(db, source.bucket, source.key, last);
  return { outcome };
}

/**
 * Whether the object at a place is still the version a note was written for; a failed
 * read is `unknown`. A note counts as saved only after this look: it is stored apart
 * from its file, which may have been deleted, renamed or replaced while the note was
 * on its way.
 */
export async function stillThere(
  file: StoredVersion,
): Promise<'yes' | 'replaced' | 'gone' | 'unknown'> {
  try {
    const now = await file.binding.head(file.key);
    if (!now) return 'gone';
    return now.version === file.version ? 'yes' : 'replaced';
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
    const undone =
      there !== 'unknown' &&
      (await restoreFileComment(db, { bucket, key }, saved.stored, read)) === 'restored';
    if (undone && there === 'replaced') return { stored: null, noteWarning: notSaved };
    // Gone: a rename may have read the note, and given it to the file's new place,
    // before it was taken back here
    return {
      stored: undone ? null : stored,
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

/** One side of a rename or move. */
interface MoveSide {
  bucket: string;
  binding: R2Bucket;
  key: string;
}

/**
 * The part a rename and a move share, once the request has been checked: `head`
 * is the original as it was then, and there was nothing at the destination.
 * Copies the file and its note, then deletes the original. Whatever happens
 * after the copy was sent to storage is recorded and purged before the caller is
 * told.
 */
export async function relocateObject(...args: Parameters<typeof relocate>): Promise<Response> {
  const work = relocate(...args);
  try {
    // Not only for the answer: when the caller goes away, the runtime may stop what
    // no `waitUntil` holds, between the copy and the audit row
    args[0].executionCtx.waitUntil(work.catch(() => {}));
  } catch {
    // executionCtx not available (e.g., in tests)
  }
  return work;
}

async function relocate(
  c: Context<AppEnv>,
  write: 'rename' | 'move',
  source: MoveSide,
  destination: MoveSide,
  head: R2Object,
): Promise<Response> {
  const nameOf = ({ bucket, key }: MoveSide) => (write === 'move' ? `${bucket}/${key}` : key);
  const [from, to] = [nameOf(source), nameOf(destination)];
  const moved = write === 'move' ? 'moved' : 'renamed';

  // The SOURCE is deleted, so an object a route (or a domain default) shows as
  // its link-preview image is never renamed or moved (v1.48.0)
  const check = await checkPreviewImageNotInUse(c.env, write, source.bucket, source.key);
  if (check.refusal) return c.json(check.refusal, 409);

  // Both notes before the bytes: the file's own, and one an earlier file left at the
  // destination. One that cannot be read stops the write, with nothing changed
  const note = await getFileComment(c.env.DB, source.bucket, source.key);
  const leftover = await getFileComment(c.env.DB, destination.bucket, destination.key);
  const original = await source.binding.get(source.key);
  if (!original) throw new HTTPException(404, { message: `Object not found: ${source.key}` });
  // The object that was checked, or nothing is copied
  if (original.version !== head.version) {
    await original.body.cancel().catch(() => {});
    return objectChanged(c, from, `it was not ${moved}`);
  }

  /** Record and purge what was done: both places, whatever became of them. */
  const recordMove = (outcome: Record<string, unknown>) => {
    const details =
      write === 'move'
        ? {
            sourceBucket: source.bucket,
            destinationBucket: destination.bucket,
            key: source.key,
            destinationKey: destination.key,
            size: head.size,
          }
        : { bucket: source.bucket, oldKey: source.key, newKey: destination.key };
    auditWrite(
      c,
      write === 'move' ? 'r2_move' : 'r2_rename',
      `${destination.bucket}/${destination.key}`,
      { ...details, ...outcome },
    );
    // The old URLs may serve deleted bytes, and the new place may hold a cached
    // 404 or a previous object
    purgeObjectCache(c, `${destination.bucket}/${destination.key}`, [
      { bucket: source.bucket, key: source.key, serving: check.serving },
      { bucket: destination.bucket, key: destination.key },
    ]);
  };
  const answer = { write, from, to };
  const buckets = { bucket: source.bucket, destinationBucket: destination.bucket };

  // Create-only: a destination created since the check is never replaced, and the source
  // is then left in place
  let copied: R2Object | null;
  try {
    copied = await destination.binding.put(destination.key, original.body, {
      ...(original.httpMetadata !== undefined && { httpMetadata: original.httpMetadata }),
      ...(original.customMetadata !== undefined && { customMetadata: original.customMetadata }),
      onlyIf: createOnly(),
    });
  } catch (cause) {
    await original.body.cancel().catch(() => {});
    // What is there now does not say who stored it, so nothing is concluded
    const seen = await destination.binding.head(destination.key).then(
      now => (now ? 'there is a file at that place now' : 'nothing is there at the moment'),
      () => 'what is there now could not be read',
    );
    const noteWarning = [
      note && `Its note is still at the old place only. ${unsavedNote(note.comment)}`,
      leftover && 'The new place may show the note of an earlier file: check it.',
    ]
      .filter(Boolean)
      .join(' ');
    recordMove({ incomplete: 'copy-unconfirmed', ...(note && { noteNotCarried: true }) });
    return moveIncomplete(c, {
      ...answer,
      buckets,
      incomplete: 'copy-unconfirmed',
      cause,
      seen,
      noteWarning,
    });
  }
  if (!copied) {
    // The source's read is released; a stream the put already locked cannot be
    // cancelled, which is harmless
    await original.body.cancel().catch(() => {});
    return c.json({ success: false, error: `Destination already exists: ${to}` }, 409);
  }

  const { outcome, noteWarning } = await finishMove(
    c.env.DB,
    { ...source, version: original.version },
    { ...destination, version: copied.version },
    { note, leftover },
  );
  const done = outcome.state === 'deleted' || outcome.state === 'already-gone';

  recordMove({
    // The original was not deleted, or may not have been
    ...(!done && { incomplete: outcome.state }),
    // Somebody else had deleted it: this row explains no delete of it
    ...(outcome.state === 'already-gone' && { originalAlreadyGone: true }),
    ...(noteWarning !== undefined && { noteNotCarried: true }),
  });
  // The pictures of the original go with it, unless the copy is in the same bucket and
  // they fit it too (a file uploaded in parts gets another ETag when it is written
  // again). The original was kept on purpose when the copy was changed
  const pictureFitsCopy = write === 'rename' && copied.etag === original.etag;
  if (!pictureFitsCopy && outcome.state !== 'copy-changed') {
    schedulePictureRemoval(
      c,
      { bucket: source.bucket, key: original.key, etag: original.etag },
      { mustGo: !isPreviewImageBucket(destination.bucket), inDoubt: !done },
    );
  }

  if (outcome.state !== 'deleted' && outcome.state !== 'already-gone') {
    return moveIncomplete(c, {
      ...answer,
      buckets,
      incomplete: outcome.state,
      cause: 'cause' in outcome ? outcome.cause : undefined,
      noteWarning,
    });
  }
  return c.json({
    success: true,
    data: { ...toR2ObjectInfo(copied), ...(noteWarning !== undefined && { noteWarning }) },
  });
}
