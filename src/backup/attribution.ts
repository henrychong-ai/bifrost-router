import { backupArchiveKey, backupManifestKey } from './constants';
import { CLOCK_ALLOWANCE_MS, dayOf, dueAt } from './days';

/**
 * How long after the due time a write can be the nightly run's: an hour, after which
 * health calls the backup late, and the 15 minutes Cloudflare lets one run take. A run
 * that is later still is recorded as external: rather that than the reverse.
 */
const RUN_WINDOW_MS = 75 * 60 * 1000;

/**
 * Whether an object created in the backup bucket is what the nightly run stores there:
 * one plain put of one of its two files, for the night of that day, at the time
 * it runs. Whoever can write to the bucket can imitate all of that: the audit row says who
 * a write is credited to, and proves nothing.
 */
export function isBackupRunWrite(action: string, key: string, at: number): boolean {
  const night = dayOf(at);
  const sinceDue = at - dueAt(night);
  return (
    action === 'PutObject' &&
    [backupArchiveKey(night), backupManifestKey(night)].includes(key) &&
    sinceDue >= -CLOCK_ALLOWANCE_MS &&
    sinceDue <= RUN_WINDOW_MS
  );
}
