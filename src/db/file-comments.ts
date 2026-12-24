/**
 * File comment persistence.
 *
 * A free-text note per R2 file, stored in the D1 `file_comments` sidecar keyed
 * by (bucket, key). Comment edits copy no object, so they work regardless of
 * file size (unlike R2 custom metadata, which is copy-only and capped at 8 KB).
 *
 * The time of a note's last edit does not say which file it belongs to: a rename
 * carries an old time to a new file. So every write here names the note it was decided
 * on, as it was read, and touches no other.
 *
 * Error policy:
 * - A failed read is never "no note": `getFileComment` throws a retryable 503,
 *   `listFileComments` returns null, and the listing and the details then say so
 *   (`commentUnreadable`) and work as before.
 * - `setFileComment` THROWS, so its caller can report that the note was not saved.
 * - The helpers for a note that goes with its file (`deleteFileCommentAsRead`,
 *   `copyFileComment`) log a failure and return it: the file has already been
 *   written, and the answer says what happened to the note.
 */

import { STORE_NOTE_UNREADABLE, sanitizeComment } from '@bifrost/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { CodedHTTPException } from '../utils/coded-http-exception';
import { errorName } from '../utils/error-name';
import { createDb } from './index';
import { fileComments } from './schema';

/**
 * A file comment as surfaced to API responses.
 */
export interface FileCommentRecord {
  comment: string;
  updatedBy: string | null;
  updatedAt: number;
}

/**
 * A failed comment read or write, by the error's class and the bucket only
 * (v1.39.0): Drizzle's message quotes the statement's parameters (the key and
 * the comment text). Neither the comment text nor the object key reaches a
 * log line (AGENTS.md → Worker logs).
 */
function logCommentError(message: string, error: unknown, bucket: string): void {
  console.error(
    JSON.stringify({
      level: 'error',
      message,
      errorName: errorName(error),
      bucket,
    }),
  );
}

/**
 * The comment for a single (bucket, key), null when there is none. One that cannot be
 * read is not "none": a write that would lose it stops, with a retryable 503.
 */
export async function getFileComment(
  db: D1Database,
  bucket: string,
  key: string,
): Promise<FileCommentRecord | null> {
  try {
    const rows = await createDb(db)
      .select()
      .from(fileComments)
      .where(and(eq(fileComments.bucket, bucket), eq(fileComments.key, key)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return { comment: row.comment, updatedBy: row.updatedBy, updatedAt: row.updatedAt };
  } catch (error) {
    logCommentError('Failed to read file comment', error, bucket);
    throw new CodedHTTPException(
      503,
      STORE_NOTE_UNREADABLE,
      'The note of this file could not be read, so nothing was changed. Please retry.',
    );
  }
}

/** The comment, null when there is none, or `unreadable` (logged). */
export function getFileCommentOrUnreadable(
  db: D1Database,
  bucket: string,
  key: string,
): Promise<FileCommentRecord | null | 'unreadable'> {
  return getFileComment(db, bucket, key).catch(() => 'unreadable' as const);
}

/**
 * Cloudflare D1 caps a single query at 100 bound parameters. listFileComments
 * binds one parameter per key plus the bucket, so we chunk the key set well
 * under that ceiling and merge the per-chunk results.
 */
const D1_KEY_CHUNK = 90;

/**
 * Batch-fetch comments for many keys in one bucket. Returns a Map keyed by the object
 * key, or null when they could not be read, which is not "none". Used to attach
 * indicators to a listing without N round-trips. Chunks the IN clause to stay under
 * D1's 100-bound-parameter limit.
 */
export async function listFileComments(
  db: D1Database,
  bucket: string,
  keys: string[],
): Promise<Map<string, FileCommentRecord> | null> {
  const map = new Map<string, FileCommentRecord>();
  if (keys.length === 0) return map;
  try {
    const drizzleDb = createDb(db);
    const chunks: string[][] = [];
    for (let i = 0; i < keys.length; i += D1_KEY_CHUNK) {
      chunks.push(keys.slice(i, i + D1_KEY_CHUNK));
    }
    const results = await Promise.all(
      chunks.map(chunk =>
        drizzleDb
          .select()
          .from(fileComments)
          .where(and(eq(fileComments.bucket, bucket), inArray(fileComments.key, chunk))),
      ),
    );
    for (const rows of results) {
      for (const row of rows) {
        map.set(row.key, {
          comment: row.comment,
          updatedBy: row.updatedBy,
          updatedAt: row.updatedAt,
        });
      }
    }
  } catch (error) {
    logCommentError('Failed to list file comments', error, bucket);
    return null;
  }
  return map;
}

/** Where a note is stored. */
export interface NotePlace {
  bucket: string;
  key: string;
}

/** The row at a place, only while it is the note that was read. */
const AS_READ = 'bucket = ? AND key = ? AND comment = ? AND updated_at = ? AND updated_by IS ?';
const asRead = (place: NotePlace, read: FileCommentRecord) => [
  place.bucket,
  place.key,
  read.comment,
  read.updatedAt,
  read.updatedBy,
];

/** Removes the note at `place` while it is the one that was `read`. */
const removeAsRead = (db: D1Database, place: NotePlace, read: FileCommentRecord) =>
  db.prepare(`DELETE FROM file_comments WHERE ${AS_READ}`).bind(...asRead(place, read));

/** Stores a note at `place`, only where there is none. */
const insertNote = (
  db: D1Database,
  place: NotePlace,
  note: { comment: string; updatedBy: string | null; updatedAt?: number },
) =>
  db
    .prepare(
      `INSERT INTO file_comments (bucket, key, comment, updated_by, updated_at)
       VALUES (?, ?, ?, ?, coalesce(?, unixepoch())) ON CONFLICT DO NOTHING
       RETURNING comment, updated_by, updated_at`,
    )
    .bind(place.bucket, place.key, note.comment, note.updatedBy, note.updatedAt ?? null);

/** The note as it is stored after a write. */
interface StoredNote {
  comment: string;
  updated_by: string | null;
  updated_at: number;
}

/**
 * Set or clear the note of a file, only over the one that was `read` (null: only
 * where there is none). An empty, whitespace-only or null comment clears it.
 * Answers the note as stored, or `changed` when another one is there by now,
 * which stays. THROWS when the database fails, unless a look at the place shows
 * that the write was applied all the same.
 */
export async function setFileComment(
  db: D1Database,
  params: NotePlace & {
    comment: string | null | undefined;
    updatedBy?: string | null;
    read: FileCommentRecord | null;
  },
): Promise<{ stored: FileCommentRecord | null } | 'changed'> {
  const { read } = params;
  const comment = sanitizeComment(params.comment);
  const updatedBy = params.updatedBy ?? null;
  try {
    if (comment === null) {
      // Nothing was there, so there is nothing to clear
      if (!read) return { stored: null };
      const { meta } = await removeAsRead(db, params, read).run();
      return meta.changes > 0 ? { stored: null } : 'changed';
    }
    const write = read
      ? db
          .prepare(
            `UPDATE file_comments SET comment = ?, updated_by = ?, updated_at = unixepoch()
             WHERE ${AS_READ} RETURNING comment, updated_by, updated_at`,
          )
          .bind(comment, updatedBy, ...asRead(params, read))
      : insertNote(db, params, { comment, updatedBy });
    const row = await write.first<StoredNote>();
    return row
      ? {
          stored: {
            comment: row.comment,
            updatedBy: row.updated_by,
            updatedAt: row.updated_at,
          },
        }
      : 'changed';
  } catch (error) {
    // The answer can be lost after the write was applied
    const there = await getFileCommentOrUnreadable(db, params.bucket, params.key);
    if (there !== 'unreadable' && (there?.comment ?? null) === comment) return { stored: there };
    throw error;
  }
}

/**
 * Delete the note at `place` as it was `read`: the note of a file that was just
 * deleted, one that was at the key before a new file was stored there, or one
 * that is taken back. The note of another file at the key stays, also one a
 * rename carried there, and so does an edit made meanwhile. `other`: that note
 * was not there; `failed`: the database did not say.
 */
export async function deleteFileCommentAsRead(
  db: D1Database,
  bucket: string,
  key: string,
  read: FileCommentRecord | null,
): Promise<'removed' | 'other' | 'failed'> {
  if (!read) return 'other';
  try {
    const { meta } = await removeAsRead(db, { bucket, key }, read).run();
    return meta.changes > 0 ? 'removed' : 'other';
  } catch (error) {
    logCommentError('Failed to delete file comment', error, bucket);
    return 'failed';
  }
}

/**
 * Undo a write of {@link setFileComment}: put back the note that was `read`
 * before it (null: none), only while the place still holds exactly what the
 * write `stored` (null: cleared). `other`: something else is there by now, and
 * stays; `failed`: the database did not say.
 */
export async function restoreFileComment(
  db: D1Database,
  place: NotePlace,
  stored: FileCommentRecord | null,
  read: FileCommentRecord | null,
): Promise<'restored' | 'other' | 'failed'> {
  if (!stored && !read) return 'restored';
  try {
    const undo = !read
      ? removeAsRead(db, place, stored as FileCommentRecord)
      : stored
        ? db
            .prepare(
              `UPDATE file_comments SET comment = ?, updated_by = ?, updated_at = ? WHERE ${AS_READ}`,
            )
            .bind(read.comment, read.updatedBy, read.updatedAt, ...asRead(place, stored))
        : insertNote(db, place, read);
    const { meta } = await undo.run();
    return meta.changes > 0 ? 'restored' : 'other';
  } catch (error) {
    logCommentError('Failed to restore file comment', error, place.bucket);
    return 'failed';
  }
}

/** Whether two reads of a place found the same note, or none. */
export const sameNote = (a: FileCommentRecord | null, b: FileCommentRecord | null): boolean =>
  a?.comment === b?.comment && a?.updatedAt === b?.updatedAt && a?.updatedBy === b?.updatedBy;

/**
 * Give the copy of a file its `note` (null: none), over nothing but the
 * `leftover` read at its place before the copy was stored. In one transaction.
 * False when the copy did not get it, as far as can be seen.
 */
export async function copyFileComment(
  db: D1Database,
  to: NotePlace,
  note: FileCommentRecord | null,
  leftover: FileCommentRecord | null,
): Promise<boolean> {
  if (!note && !leftover) return true;
  try {
    const results = await db.batch([
      ...(leftover ? [removeAsRead(db, to, leftover)] : []),
      ...(note ? [insertNote(db, to, note)] : []),
    ]);
    return !note || (results.at(-1)?.meta.changes ?? 0) > 0;
  } catch (error) {
    logCommentError('Failed to carry file comment', error, to.bucket);
    // The answer can be lost after the write was applied
    const there = await getFileCommentOrUnreadable(db, to.bucket, to.key);
    return there !== 'unreadable' && sameNote(there, note);
  }
}
