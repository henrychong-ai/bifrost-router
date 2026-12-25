/**
 * How large the database is, after each daily backup.
 *
 * The visit records of the per-feature tables are never deleted by themselves, and
 * Cloudflare stops a D1 database at a fixed size: 10 GB on the paid Workers plan, 500 MB
 * on the free one. A full database loses visits and audit rows silently, because such a
 * record never stops the request; feedback, the notes on files and the gallery settings
 * fail visibly. So the daily backup cron says how large it is, and warns long before.
 *
 * The size needs no right and no token: D1 gives it with every result
 * (`meta.size_after`, bytes). The log line is the record. The notice goes the way of
 * the backup alerts, so it is sent only where BACKUP_ALERT_SLACK_CHANNEL is set.
 */

import { isRecord } from '@bifrost/shared';
import { environmentLabel, sendBackupChannelNotice } from '../backup/notifications';
import type { Bindings } from '../types';
import { errorName } from '../utils/error-name';
import { withinTime } from '../utils/time-limit';

const MB = 1_000_000;

/** Where Cloudflare stops a D1 database on the paid plan. On the free one: 500 MB. */
export const DATABASE_LIMIT_BYTES = 10_000 * MB;

/**
 * From this size on every run warns: a fifth of the limit. Four fifths are left to
 * find the cause and to move old records elsewhere. On the free plan set it to 100 MB.
 */
export const DATABASE_WARN_BYTES = 2_000 * MB;

/** A database that does not answer must not hold the cron. */
export const SIZE_READ_TIMEOUT_MS = 10_000;

/** The one message all size lines carry, so that a search for it shows the growth. */
export const SIZE_LOG_MESSAGE = 'Database size';

/** The message of a notice that was not delivered: a line of its own, not another size. */
export const SIZE_NOTICE_LOG_MESSAGE = 'Database size notice not sent';

/** The size in bytes, or null when D1 gave none that can be one. Rejects when it fails or is late. */
async function readSize(db: D1Database): Promise<number | null> {
  const result: unknown = await withinTime(SIZE_READ_TIMEOUT_MS, () =>
    db.prepare('SELECT 1').all(),
  );
  const size =
    isRecord(result) && isRecord(result['meta']) ? result['meta']['size_after'] : undefined;
  // No database is empty: a zero is no size
  return typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : null;
}

/**
 * Log the size, and send one notice when it reached the threshold. Called once
 * per run of the daily cron; a retried run repeats it, which does no harm. Never throws:
 * whatever goes wrong here is a log line, and the job it runs in ends as it would have.
 */
export async function reportDatabaseSize(env: Bindings): Promise<void> {
  try {
    const bytes = await readSize(env.DB);
    if (bytes === null) {
      logSize('warn', { state: 'not_assessed', reason: 'no_size' });
      return;
    }
    const megabytes = Math.round(bytes / MB);
    if (bytes < DATABASE_WARN_BYTES) {
      logSize('info', { state: 'ok', megabytes });
      return;
    }
    const limits = {
      warnFromMegabytes: DATABASE_WARN_BYTES / MB,
      limitMegabytes: DATABASE_LIMIT_BYTES / MB,
    };
    // Before the notice: this line stands by itself
    logSize('warn', { state: 'large', megabytes, ...limits });
    const environment = environmentLabel(env.ENVIRONMENT);
    const notice = await sendBackupChannelNotice(
      env,
      [
        `:warning: Bifrost database is large${environment ? ` (${environment})` : ''}: ${megabytes} MB`,
        `Cloudflare stops it at ${limits.limitMegabytes} MB, and then visits and audit rows are lost silently, and feedback fails. This warning comes every day from ${limits.warnFromMegabytes} MB on.`,
        'What to do: see "Size of the database" in AGENTS.md.',
      ].join('\n'),
    );
    if (notice !== null && notice !== 'sent') {
      console.warn(
        JSON.stringify({ level: 'warn', message: SIZE_NOTICE_LOG_MESSAGE, reason: notice }),
      );
    }
  } catch (error) {
    logSize('warn', { state: 'not_assessed', reason: 'read_failed', error: errorName(error) });
  }
}

/** One line of fixed words and numbers. */
function logSize(level: 'info' | 'warn', fields: Record<string, unknown>): void {
  const line = JSON.stringify({ level, message: SIZE_LOG_MESSAGE, ...fields });
  if (level === 'info') console.log(line);
  else console.warn(line);
}
