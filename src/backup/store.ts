/**
 * The one way the backup system writes to its bucket: it creates an object and never
 * replaces or deletes one. Rules of the bucket, which the operator sets, can remove
 * backups by age and refuse any earlier change (docs/backup-restore.md).
 * `test/backup/create-only-source.test.ts` holds that nothing else under src/backup
 * writes to the bucket.
 */

import { errorName } from '../utils/error-name';

/** Before a failed call is repeated: R2 takes one write a second for a key. */
export const RETRY_DELAY_MS = 1_100;

export const pauseBeforeRetry = (): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, RETRY_DELAY_MS);
  });

/**
 * Whether an object is there: a look that fails is made once more, and `null` says that
 * nobody knows. That is never the same as "not there".
 */
export async function isStored(bucket: R2Bucket, key: string): Promise<boolean | null> {
  const look = (): Promise<boolean> => bucket.head(key).then(Boolean);
  try {
    return await look();
  } catch (error) {
    console.warn(`[Backup] A look at the bucket failed and is repeated once: ${errorName(error)}`);
  }
  await pauseBeforeRetry();
  return look().catch(() => null);
}

/**
 * Create `key`, or null when that name is taken. After an error the bucket is asked for
 * the name: R2 checks a bucket lock before the condition, so a taken name under a lock
 * answers with an error, and a write can land without its answer. In both cases the
 * caller looks at what is there.
 *
 * A write that failed and left nothing, as far as anybody can say, is repeated once, which
 * is safe because it only creates.
 */
export async function createObject(
  bucket: R2Bucket,
  key: string,
  body: string | ArrayBuffer,
  options: Omit<R2PutOptions, 'onlyIf'>,
): Promise<R2Object | null> {
  const create = (): Promise<R2Object | null> =>
    bucket.put(key, body, { ...options, onlyIf: new Headers({ 'If-None-Match': '*' }) });

  try {
    return await create();
  } catch (error) {
    if (await isStored(bucket, key)) return null;
    console.warn(`[Backup] A write failed and is repeated once: ${errorName(error)}`);
  }
  await pauseBeforeRetry();
  try {
    return await create();
  } catch (error) {
    if (await isStored(bucket, key)) return null;
    throw error;
  }
}
