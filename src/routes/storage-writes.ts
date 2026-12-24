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
import { type AuditAction, STORE_OBJECT_CHANGED, STORE_WRITE_UNCONFIRMED } from '@bifrost/shared';
import type { Context } from 'hono';
import { recordAuditLog } from '../db/analytics';
import type { AppEnv } from '../types';
import { errorName } from '../utils/error-name';

/** A coded refusal or failure of a storage write: `{ success, error, message }`. */
export const storageRefusal = (
  c: Context<AppEnv>,
  status: 409 | 500,
  code: string,
  message: string,
): Response => c.json({ success: false as const, error: code, message }, status);

export function getActorInfo(c: { req: { header: (name: string) => string | undefined } }): {
  login: string;
  name: string | null;
} {
  const login = c.req.header('Tailscale-User-Login') || 'api-key';
  const name = c.req.header('Tailscale-User-Name') || null;
  return { login, name };
}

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
