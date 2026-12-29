// R2Bucket is an ambient global from the generated runtime types
// (worker-configuration.d.ts, produced by `wrangler types` against
// compatibility_date) — no import needed since the migration off
// @cloudflare/workers-types.

import { errorName } from '../utils/error-name';
import { nextCursor } from '../utils/list-cursor';
import { BACKUP_DAILY_PREFIX, BACKUP_DUE_HOUR_UTC, backupArchiveKey } from './constants';
import {
  CLOCK_ALLOWANCE_MS,
  DAY_MS,
  dayOf,
  dayStart,
  dueAt,
  isCalendarDay,
  nextDueAt,
  ownDueAt,
} from './days';
import type {
  ArchiveInfo,
  BackupAgeStatus,
  BackupFileStatus,
  BackupHealthResponse,
  HealthCheckConfig,
  HealthIssue,
  HealthStatus,
  ManifestSummary,
  MissedBackups,
  SkippedRecords,
} from './health-schemas';
import { DEFAULT_HEALTH_CONFIG } from './health-schemas';
import {
  type ArchiveRun,
  archiveRun,
  BackupCheckError,
  BackupIntegrityError,
  BackupListingError,
  BackupReadError,
  MAX_BACKUP_BYTES,
  verifyArchiveObject,
} from './integrity';
import { fetchManifest, missingFile, nightFaults, presentFile, unknownFile } from './manifest';
import { inTime, withTimeLimits } from './time-limit';
import type { BackupManifest } from './types';
import {
  type KnownArchives,
  knownArchives,
  type VerifiedArchive,
  type VerifiedArchiveStore,
} from './verified-archive';

/** Bytes as MiB with one decimal, for health messages. */
const mib = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);

/**
 * Fixed messages for the R2 failures health reports instead of throwing
 * (v1.37.1), so `GET /api/backups/health` answers 200 whatever R2 does. The
 * R2 error itself is logged, never put in the response. A failed list call is
 * critical (nothing is known); a failed read of the manifest or the archive
 * (GET or HEAD) is a WARNING (v1.40.0): a storage fault is not evidence of a
 * bad backup, and the file it concerns is listed with `state: 'unknown'`.
 */
export const HEALTH_R2_ERRORS = {
  /** Listing the daily backups failed (other than a broken cursor). */
  listing: 'Backup listing failed',
  /**
   * Checking the archive object (R2 head, used when the manifest cannot name
   * it for verification) failed.
   */
  files: 'Backup files could not be checked',
  /** Fetching or reading the manifest failed (not: missing or invalid). */
  manifest: 'Backup manifest could not be read',
  /** R2 did not answer for a file of one of the backups before the latest. */
  earlier: 'Not every earlier backup could be checked',
} as const;

/**
 * Health's message when the backup cannot be verified at all (v1.40.0): the
 * manifest could not be read, so the archive was at most HEADed (or could
 * not be read either). An unreadable archive alone is a warning.
 */
export const HEALTH_UNVERIFIABLE =
  'Backup cannot be verified: the manifest could not be read and the archive was not verified';

/** The check after a run does not find what the run stored (v1.62.1). */
export const NIGHT_IS_GONE = 'The backup that was just stored is not there';

/** Two files that no run since v1.62.0 leaves side by side (`nightFaults`). */
const FILES_DO_NOT_MATCH =
  'The two files of the backup do not belong together, or are of another night: check it with the restore drill before relying on it';

/** The archive is not the nightly run's (`nightFaults`), whatever it holds. */
const ARCHIVE_STORED_EARLY =
  'The archive of the latest backup was stored before it was due: do not rely on it';

/**
 * An R2 call health made failed. It carries the fixed message to report and
 * the R2 error as its cause, for the log only. Only R2 calls are wrapped, so
 * a programming error is never reported as an R2 outage: it still throws.
 */
class HealthR2Error extends Error {
  constructor(message: (typeof HEALTH_R2_ERRORS)[keyof typeof HEALTH_R2_ERRORS], cause: unknown) {
    super(message, { cause });
    this.name = 'HealthR2Error';
  }
}

/** Run one R2 call, turning its failure into a {@link HealthR2Error}. */
async function r2Call<T>(
  message: (typeof HEALTH_R2_ERRORS)[keyof typeof HEALTH_R2_ERRORS],
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new HealthR2Error(message, error);
  }
}

/**
 * Log an R2 failure's cause by its class only (v1.39.0; never its message,
 * which can quote a key or a stored value) and return its fixed message.
 */
function reportR2Failure(error: HealthR2Error | BackupReadError, what: string): string {
  console.error(`[Backup] Health ${what} failed: ${errorName(error.cause)}`);
  return error.message;
}

/**
 * The stored backup days, newest first, and those that are still to come (`ahead`). Only
 * real calendar days up to today count as backups: any other folder name can neither break
 * the dates below nor pass for the latest backup and hide a missed day.
 */
async function listBackupDays(
  bucket: R2Bucket,
  now: number,
): Promise<{ days: string[]; ahead: string[] }> {
  // List every page of daily-backup directories: backups are kept until
  // somebody deletes them, so they outgrow one R2 list page and the newest date
  // can sit on a later one. A repeated or missing cursor on a truncated page
  // is an error, never a silent stop on a partial listing.
  const prefixes: string[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await r2Call(HEALTH_R2_ERRORS.listing, () =>
      bucket.list({
        prefix: BACKUP_DAILY_PREFIX,
        delimiter: '/',
        ...(cursor !== undefined && { cursor }),
      }),
    );
    // A page without delimited prefixes (no directories on it) adds none
    prefixes.push(...(page.delimitedPrefixes ?? []));
    cursor = nextCursor(page, seenCursors, () => new BackupListingError());
  } while (cursor);

  const days = prefixes
    .map(p => p.replace(BACKUP_DAILY_PREFIX, '').replace('/', ''))
    .filter(isCalendarDay)
    .toSorted((a, b) => b.localeCompare(a));
  // At an hour next to midnight the run of the next day can be there already
  const isAhead = (d: string) => d > dayOf(now) && now < dueAt(d) - CLOCK_ALLOWANCE_MS;
  return { days: days.filter(d => !isAhead(d)), ahead: days.filter(isAhead) };
}

/**
 * The warning for folders of days to come. A file in one that has the name of a
 * backup's file is in the way of the real backup, because nothing is ever replaced.
 */
function aheadMessage(ahead: readonly string[]): string {
  const first = ahead.at(-1) ?? '';
  return ahead.length === 1
    ? `There is an unexpected folder for ${first}, a day to come: a file in it with the name of a backup file would block the backup of that night`
    : `There are ${ahead.length} unexpected folders for days to come, from ${first} on: a file in one with the name of a backup file would block the backup of that night`;
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * How long after its due time a backup may arrive before it counts as late:
 * what the warning age allows beyond the 24 hours between two runs.
 */
const graceMs = (warningAgeHours: number): number => Math.max(0, warningAgeHours - 24) * HOUR_MS;

/** The days `from` to `to` (ms, both included), or nothing when there are none. */
function daySpan(from: number, to: number, state: MissedBackups['state']): MissedBackups[] {
  if (from > to) return [];
  return [{ from: dayOf(from), to: dayOf(to), days: Math.round((to - from) / DAY_MS) + 1, state }];
}

/** The days from `firstDay` (ms) on whose due time plus grace has passed. */
function findLateDays(firstDay: number, now: number, grace: number): MissedBackups[] {
  // The last day with now > dueAt(day) + grace; the 1 ms makes it strict
  const lastLate = dayStart(dayOf(now - BACKUP_DUE_HOUR_UTC * HOUR_MS - grace - 1));
  return daySpan(firstDay, lastLate, 'late');
}

/**
 * How many nights before the latest one health looks at (the manifest, and the archive's
 * metadata and, once, its content): a week, and a bound on the work.
 */
export const MAX_EARLIER_BACKUP_CHECKS = 7;

/**
 * How many earlier archives one call reads back at most. Reading one costs CPU, of which the
 * free Workers plan gives a request 10 ms, so the week before an upgrade is read bit by bit.
 */
export const MAX_EARLIER_ARCHIVE_READS = 2;

/** The issue when none of so many nights has a sound backup, and there are more. */
export const EARLIER_CHECK_LIMIT_REACHED = `The ${MAX_EARLIER_BACKUP_CHECKS} backups before the latest are all incomplete or unusable; days before them were not checked`;

/** A night before the latest one, as its two files were found. */
interface EarlierNight {
  date: string;
  /**
   * `unread`: its metadata is right, and its content was not read back yet, or nobody looked
   * at it. `unknown`: R2 did not answer for one of the files (logged).
   */
  state: 'sound' | 'unread' | 'unknown' | 'incomplete' | 'unusable';
  /** How many records were found in its archive; 0 while it is not known to be sound. */
  records: number;
  /** Null: there is none. Undefined: R2 did not say. */
  archive: R2Object | null | undefined;
  /** Null when it is not valid. */
  manifest: BackupManifest | null;
}

/** Whether R2's answer names no checksum, though the manifest does: it left something out. */
const lacksChecksum = (manifest: BackupManifest, archive: R2Object): boolean =>
  manifest.kv.sha256 !== undefined && archive.checksums?.toJSON().sha256 === undefined;

/** A night of which nothing but its folder is known (`onlyNight`). */
const unreadNight = (date: string): EarlierNight => ({
  date,
  state: 'unread',
  records: 0,
  archive: undefined,
  manifest: null,
});

async function lookAtNight(bucket: R2Bucket, date: string): Promise<EarlierNight> {
  const [{ read, file }, archive] = await Promise.all([
    fetchManifest(bucket, date),
    bucket.head(backupArchiveKey(date)).catch((error: unknown) => {
      console.error(`[Backup] Health earlier-backup check failed: ${errorName(error)}`);
      return undefined;
    }),
  ]);
  const state = (): EarlierNight['state'] => {
    if (file.state === 'missing' || (file.state === 'present' && file.size === 0)) {
      return 'incomplete';
    }
    if (read.status === 'missing-or-invalid' || archive === null || archive?.size === 0) {
      return 'unusable';
    }
    if (read.status === 'unreadable' || archive === undefined) return 'unknown';
    // A checksum that this answer leaves out is asked for when the archive is read
    const { sha256 } = read.manifest.kv;
    const faults = nightFaults(date, archive, read.manifest, undefined, sha256);
    return faults.length === 0 ? 'unread' : 'unusable';
  };
  const manifest = read.status === 'valid' ? read.manifest : null;
  return { date, state: state(), records: 0, archive, manifest };
}

/** Read the archive of a night back: null when it is damaged, or not that of its manifest. */
async function readBack(
  bucket: R2Bucket,
  date: string,
  manifest: BackupManifest,
): Promise<VerifiedArchive | null> {
  const key = backupArchiveKey(date);
  const object = await bucket.get(key).catch((error: unknown) => {
    throw new BackupReadError(error);
  });
  if (!object) throw new BackupReadError(new Error('The archive is gone'));
  if (nightFaults(date, object, manifest).length > 0) {
    await inTime(object.body.cancel()).catch(() => undefined);
    return null;
  }
  try {
    const { records, inflatedBytes } = await verifyArchiveObject(object, manifest.kv.totalRoutes);
    return { key, etag: object.etag, records, inflatedBytes };
  } catch (error) {
    if (!(error instanceof BackupIntegrityError) || error instanceof BackupCheckError) throw error;
    return null;
  }
}

/**
 * Whether the archives of the `unread` nights read back: junk can carry fitting metadata.
 * One known to be sound is not read again. Of the others the newest
 * MAX_EARLIER_ARCHIVE_READS are read, and the rest wait for a later call: until then they
 * stay `unread`, which is no fault. A night that fails becomes `unusable`. One that R2 fails
 * to hand over is `unknown`, and ends the reading, so an R2 that never answers costs its time
 * limit once. A check that fails by itself says nothing of the night, which is `unknown` too.
 * One after the other, because each holds the keys of its records.
 */
async function verifyNights(
  bucket: R2Bucket,
  nights: readonly EarlierNight[],
  known: KnownArchives,
): Promise<void> {
  let reads = 0;
  for (const night of nights) {
    const { date, archive, manifest } = night;
    if (night.state !== 'unread' || !archive || !manifest) continue;
    const kept = known.find(backupArchiveKey(date), archive, manifest.kv.totalRoutes);
    // Not without the checksum: what was read then need not be what its manifest names now
    if (kept && !lacksChecksum(manifest, archive)) {
      night.state = 'sound';
      night.records = kept.records;
      continue;
    }
    // Go on all the same: an older one can be known
    if (reads === MAX_EARLIER_ARCHIVE_READS) continue;
    reads += 1;
    try {
      const found = await readBack(bucket, date, manifest);
      night.state = found ? 'sound' : 'unusable';
      night.records = found?.records ?? 0;
      if (found && !kept) known.add(found);
    } catch (error) {
      const isRead = error instanceof BackupReadError;
      if (!isRead && !(error instanceof BackupCheckError)) throw error;
      night.state = 'unknown';
      const name = errorName(isRead ? error.cause : error);
      console.error(`[Backup] Health earlier-backup read failed: ${name}`);
      if (isRead) reads = MAX_EARLIER_ARCHIVE_READS;
    }
  }
}

/**
 * The first day after a stored night on which a backup was due (00:00, ms), if the hour is
 * that of `laterDue` by then. The day after, unless the hour of the backup was moved to an
 * earlier one meanwhile: then no backup was due on the day of the move.
 */
const firstDayAfter = (date: string, due: number | undefined, laterDue: number | undefined) =>
  due === undefined || laterDue === undefined
    ? dayStart(date) + DAY_MS
    : dayStart(dayOf(nextDueAt(due, laterDue)));

/**
 * The days without a usable backup before the latest one, oldest first, from the nights
 * before it (newest first; MAX_EARLIER_BACKUP_CHECKS of them, `hasMore` when there are more).
 *
 * Each night whose manifest is not there (`incomplete`: it is written last, so the run was
 * cut short), or whose files cannot be its backup (`unusable`), is named for as long as it
 * is among them. So is a gap (`missing`) for as long as it reaches into the 7 days before
 * the latest, and longer while no sound night follows it that is not the latest: a run that
 * was killed or never fired sent no alert, so it has to show after a later run succeeded. A
 * single backup (the first run in a new bucket) has nothing before it that was due.
 *
 * `stopped` is the issue to add when this is not all there is to know: R2 did not answer
 * for a night, or none of them is sound and there are more.
 */
function findEarlierDays(
  latestDate: string,
  latestDue: number | undefined,
  nights: readonly EarlierNight[],
  hasMore: boolean,
): { days: MissedBackups[]; stopped: string | null } {
  const days: MissedBackups[] = [];
  let newer = latestDate;
  let newerDue = latestDue;
  let isGapNew = true;
  const weekBefore = dayStart(latestDate) - MAX_EARLIER_BACKUP_CHECKS * DAY_MS;
  for (const { date, state, archive } of nights) {
    const day = dayStart(date);
    const due = archive ? ownDueAt(date, archive) : undefined;
    if (isGapNew || dayStart(newer) - DAY_MS >= weekBefore) {
      const first = firstDayAfter(date, due, newerDue);
      days.unshift(...daySpan(first, dayStart(newer) - DAY_MS, 'missing'));
    }
    if (state === 'incomplete' || state === 'unusable') days.unshift(...daySpan(day, day, state));
    else isGapNew = false;
    newer = date;
    newerDue = due;
  }
  if (nights.some(({ state }) => state === 'unknown')) {
    return { days, stopped: HEALTH_R2_ERRORS.earlier };
  }
  return { days, stopped: isGapNew && hasMore ? EARLIER_CHECK_LIMIT_REACHED : null };
}

const MISSED_TEXT: Record<MissedBackups['state'], string> = {
  missing: 'missing',
  late: 'late or missing',
  incomplete: 'incomplete: no manifest was stored',
  unusable:
    'unusable: its two files do not belong together, one is damaged or missing, or the archive was stored before it was due',
};

/** The issue text for missed backups: dates, a count and fixed words only. */
function missedBackupsMessage({ from, to, days, state }: MissedBackups): string {
  return days === 1
    ? `Daily backup for ${from} is ${MISSED_TEXT[state]}`
    : `Daily backups for ${from} to ${to} are ${MISSED_TEXT[state]} (${days} days)`;
}

/**
 * How long after its due time a run may still be going: Cloudflare ends a cron
 * invocation after 15 minutes.
 */
export const RUN_IN_PROGRESS_MS = 15 * 60 * 1000;

/**
 * A warning when an archive was stored late: after the grace, and the time a run
 * may take, so more than 75 minutes after it was due unless configured otherwise. R2's own
 * time says when; the manifest can name any. An archive of an earlier version does not say
 * when it was due.
 */
function lateMessage(date: string, archive: R2Object, warningAgeHours: number): string | null {
  const allowed = graceMs(warningAgeHours) + RUN_IN_PROGRESS_MS;
  const due = ownDueAt(date, archive);
  if (due === undefined) return null;
  const lateBy = archive.uploaded.getTime() - due;
  return lateBy > allowed
    ? `Backup for ${date} was stored ${(lateBy / HOUR_MS).toFixed(1)} hours after it was due (threshold: ${allowed / HOUR_MS}h)`
    : null;
}

/**
 * Whether the backup of `date`, which has no manifest, is being written right now. The
 * archive is stored first and the manifest last, so in between there is an archive that this
 * run stored: not empty, and stored within RUN_IN_PROGRESS_MS of the time it was due
 * (5 minutes allowed before, for the clocks), by the hour it names itself. After that time
 * the same state is a run that died. Reads the clock itself, after the look for the manifest.
 *
 * R2 failing the HEAD answers no: the day is then checked like any other, with the same HEAD.
 */
async function isRunInProgress(bucket: R2Bucket, date: string): Promise<boolean> {
  const archive = await bucket.head(backupArchiveKey(date)).catch(() => null);
  if (!archive || archive.size === 0) return false;
  const due = ownDueAt(date, archive) ?? dueAt(date);
  return [Date.now(), archive.uploaded.getTime()].every(
    at => at >= due - CLOCK_ALLOWANCE_MS && at <= due + RUN_IN_PROGRESS_MS,
  );
}

/**
 * A warning when the latest backup holds far fewer records than one of the week before it.
 * The backup itself is sound, and the earlier ones are still there. A night that is not known
 * to be sound is left out. After a week of small nights the smaller number is what the next
 * one is compared with.
 */
function findRecordLoss(
  nights: readonly EarlierNight[],
  records: number,
  threshold: number,
): string | null {
  const [highest] = nights
    .filter(({ state }) => state === 'sound')
    .toSorted((a, b) => b.records - a.records);
  return highest && records < highest.records * (1 - threshold)
    ? `The latest backup holds ${records} records, and that of ${highest.date} ${highest.records}: check whether records were lost`
    : null;
}

/** The report when there is no stored backup to examine. */
function noBackupReport(
  now: Date,
  status: HealthStatus,
  issues: HealthIssue[],
  state: Pick<BackupHealthResponse, 'backupInProgress' | 'dailyBackupScheduled'> = {},
): BackupHealthResponse {
  return {
    status,
    timestamp: now.toISOString(),
    lastBackup: null,
    issues,
    checks: {
      backupExists: false,
      backupAge: status === 'healthy' ? 'ok' : status,
      manifestValid: false,
      filesComplete: false,
      routeCountOk: false,
      contentVerified: false,
    },
    ...state,
  };
}

/** What health learned of the archive. */
interface ArchiveCheck {
  file: BackupFileStatus;
  /** The object as R2 described it; null when there is none. */
  object: R2Object | null;
  /** The verification result; null when not verified. */
  scan: ArchiveInfo | null;
  /** What the run recorded in the archive's metadata; null before v1.40.0. */
  run: ArchiveRun | null;
  /** The content failure verification found, if any (critical). */
  failure?: BackupIntegrityError;
  /** R2 failed mid-stream after answering the GET (a warning). */
  readError?: BackupReadError;
}

/** Whether R2 sent the object with its body (a conditional GET can omit it). */
const hasBody = (object: R2Object | R2ObjectBody): object is R2ObjectBody => 'body' in object;

/**
 * Check the archive object. Without a manifest to verify against, a HEAD
 * reports its file status only. With one, ONE GET gives both its size and the
 * body verified (v1.40.0; it used to be a HEAD, then a GET). With a record of
 * this archive as sound (`known`) the GET is conditional on its ETag: R2 answers
 * the same object without its body, and the record stands while the object's
 * `routeCount` still equals it and its checksum is named, if the manifest names
 * one. R2 failing to deliver the archive throws a {@link BackupReadError}, and a
 * failed HEAD a {@link HealthR2Error}.
 */
async function checkArchive(
  bucket: R2Bucket,
  key: string,
  manifest: BackupManifest | null,
  known: KnownArchives,
): Promise<ArchiveCheck> {
  const absent = { file: missingFile(key), object: null, scan: null, run: null };
  if (!manifest) {
    const object = await r2Call(HEALTH_R2_ERRORS.files, () => bucket.head(key));
    return object
      ? { file: presentFile(key, object.size), object, scan: null, run: archiveRun(object) }
      : absent;
  }
  const kept = known.get(key);
  const get = async (options?: R2GetOptions): Promise<R2Object | R2ObjectBody | null> => {
    try {
      return await bucket.get(key, options);
    } catch (error) {
      throw new BackupReadError(error);
    }
  };
  // The condition comes from the record, which must not make a good archive unreadable
  let object = await (kept
    ? get({ onlyIf: { etagDoesNotMatch: kept.etag } }).catch(() => get())
    : get());
  if (object && !hasBody(object)) {
    const entry = known.find(key, object, manifest.kv.totalRoutes);
    // An answer that leaves out the checksum would read as two files that do not fit
    if (entry && object.size > 0 && !lacksChecksum(manifest, object)) {
      const { records, inflatedBytes } = entry;
      return {
        file: presentFile(key, object.size),
        object,
        scan: { records, inflatedBytes },
        run: archiveRun(object),
      };
    }
    // A bodiless answer the record does not explain: read it in full
    object = await get();
  }
  // Deleted between the two reads
  if (!object || !hasBody(object)) return absent;
  const file = presentFile(key, object.size);
  const run = archiveRun(object);
  if (object.size === 0) {
    // An empty object is as unusable as a missing one; reported as missing
    await inTime(object.body.cancel()).catch(() => undefined);
    return { file, object, scan: null, run };
  }
  try {
    const scan = await verifyArchiveObject(object, manifest.kv.totalRoutes);
    const { records, inflatedBytes } = scan;
    known.add({ key, etag: object.etag, records, inflatedBytes });
    return { file, object, scan, run };
  } catch (error) {
    if (error instanceof BackupIntegrityError) {
      return { file, object, scan: null, run, failure: error };
    }
    // The GET answered, so the file is known to exist with its size; only its
    // content is unknown (v1.40.0)
    if (error instanceof BackupReadError) {
      return { file: { ...file, state: 'unknown' }, object, scan: null, run, readError: error };
    }
    throw error;
  }
}

/** Options for {@link checkBackupHealth}. */
export interface BackupHealthOptions {
  /**
   * Where the results of reading archives back are kept (verified-archive.ts). Without it
   * every call reads those it looks at.
   */
  verified?: VerifiedArchiveStore;
  /**
   * Judge this night (YYYYMMDD) and the gaps before it, and nothing else (v1.62.1): for the
   * check after the run that stored it. Beyond the list of the folders it asks R2 for that
   * night's two files only, and later folders are left out of account. A Worker can wait for
   * six answers at a time, and the reads of other nights would hold back the alert when they
   * hang. Those are for the full check, `GET /api/backups/health`.
   */
  onlyNight?: string;
}

/**
 * Convert BackupManifest to ManifestSummary for API response
 */
function manifestToSummary(manifest: BackupManifest): ManifestSummary {
  return {
    version: manifest.version,
    kv: {
      totalRoutes: manifest.kv.totalRoutes,
      domains: manifest.kv.domains,
    },
  };
}

/**
 * What the latest run skipped (v1.40.0), from the archive's own metadata,
 * written in the same put as the archive, so a failed manifest write can never
 * make it disagree with the archive. The manifest
 * adds the key names only when it belongs to the same run (`runId`). When the
 * archive's metadata is not available (an archive written before v1.40.0, or
 * one R2 failed to deliver) the manifest's counts and key names are used,
 * `source: 'manifest'`. Null when neither says anything.
 */
function skippedRecords(
  run: ArchiveRun | null,
  manifest: BackupManifest | null,
): SkippedRecords | null {
  if (run) {
    const sameRun = manifest?.kv.runId === run.runId;
    return {
      source: 'archive',
      notJson: run.skippedNotJson,
      overLineLimit: run.skippedOverLineLimit,
      ...(run.skippedLargeNumber !== undefined && { largeNumber: run.skippedLargeNumber }),
      ...(sameRun &&
        manifest?.kv.skippedOverLineLimitKeys && {
          overLineLimitKeys: manifest.kv.skippedOverLineLimitKeys,
        }),
    };
  }
  if (!manifest) return null;
  return {
    source: 'manifest',
    notJson: manifest.kv.skippedNotJson ?? 0,
    overLineLimit: manifest.kv.skippedOverLineLimit ?? 0,
    ...(manifest.kv.skippedLargeNumber !== undefined && {
      largeNumber: manifest.kv.skippedLargeNumber,
    }),
    ...(manifest.kv.skippedOverLineLimitKeys && {
      overLineLimitKeys: manifest.kv.skippedOverLineLimitKeys,
    }),
  };
}

const records = (count: number) => (count === 1 ? '1 stored record' : `${count} stored records`);

/**
 * The issues for what a run skipped. Not JSON (v1.39.0): a WARNING, the count
 * only; such a record is unreadable to every reader already. Over the line
 * limit (v1.40.0): CRITICAL, valid records the archive lacks; the keys are in
 * `lastBackup.skipped`. With a number too large to keep (v1.62.0): a WARNING, though a link
 * with one can work and is then missing here; only a write outside Bifrost can make one.
 * (The whole store passing MAX_BACKUP_BYTES fails the
 * run instead, so no archive of it exists.)
 */
function skippedIssues(skipped: SkippedRecords | null): HealthIssue[] {
  if (!skipped) return [];
  const issues: HealthIssue[] = [];
  if (skipped.notJson > 0) {
    issues.push({
      severity: 'warning',
      message:
        skipped.notJson === 1
          ? '1 stored record is not JSON and was not backed up'
          : `${skipped.notJson} stored records are not JSON and were not backed up`,
    });
  }
  if (skipped.overLineLimit > 0) {
    issues.push({
      severity: 'critical',
      message: `${records(skipped.overLineLimit)} over the record line limit (MAX_RECORD_LINE_BYTES) not backed up`,
    });
  }
  if ((skipped.largeNumber ?? 0) > 0) {
    issues.push({
      severity: 'warning',
      message: `The backup left out ${skipped.largeNumber} record(s) with a number too large to keep`,
    });
  }
  return issues;
}

/**
 * Check backup health status
 *
 * Examines the most recent backup in R2 and returns a comprehensive
 * health report including age, missing days, file completeness, and manifest
 * validity. While a run is writing its backup, the one before it is examined
 * and `backupInProgress` names the day.
 *
 * @param backupBucket - R2 bucket containing backups
 * @param config - Optional configuration overrides
 * @param options - Where the results of reading archives back are kept
 * @returns Health status response
 */
export async function checkBackupHealth(
  backupBucket: R2Bucket,
  config: Partial<HealthCheckConfig> = {},
  options: BackupHealthOptions = {},
): Promise<BackupHealthResponse> {
  const cfg = { ...DEFAULT_HEALTH_CONFIG, ...config };
  const { onlyNight } = options;
  const bucket = withTimeLimits(backupBucket);
  const now = new Date();
  const issues: HealthIssue[] = [];

  // List the stored days. A broken listing (a bad cursor, or an R2 failure of
  // the list call) is reported as critical, never thrown, so the endpoint
  // keeps answering 200 with a body that says why. Anything else still throws.
  let days: string[];
  try {
    const listed = await listBackupDays(bucket, now.getTime());
    days = listed.days;
    if (cfg.dailyBackupScheduled && onlyNight === undefined && listed.ahead.length > 0) {
      issues.push({ severity: 'warning', message: aheadMessage(listed.ahead) });
    }
  } catch (error) {
    let message: string;
    if (error instanceof BackupListingError) {
      message = error.message;
    } else if (error instanceof HealthR2Error) {
      message = reportR2Failure(error, 'listing');
    } else {
      throw error;
    }
    return noBackupReport(now, 'critical', [{ severity: 'critical', message }]);
  }

  const nightIsGone = () =>
    noBackupReport(now, 'critical', [{ severity: 'critical', message: NIGHT_IS_GONE }]);
  if (onlyNight !== undefined) {
    days = days.filter(day => day <= onlyNight);
    if (days[0] !== onlyNight) return nightIsGone();
  }
  // The next night is due already: that says nothing of the one an old run was repeated for
  const isOldNight = onlyNight !== undefined && now.getTime() >= dueAt(onlyNight) + DAY_MS;

  // Fetch and validate the latest manifest. An R2 failure is reported as such, not as a
  // missing or invalid manifest.
  let latest = days[0] === undefined ? null : await fetchManifest(bucket, days[0]);

  const state: Pick<BackupHealthResponse, 'backupInProgress' | 'dailyBackupScheduled'> = {};
  if (!cfg.dailyBackupScheduled) {
    state.dailyBackupScheduled = false;
    if (days.length === 0) return noBackupReport(now, 'healthy', issues, state);
  } else if (
    // After a run nothing is being written any more
    onlyNight === undefined &&
    days[0] !== undefined &&
    latest?.file.state === 'missing' &&
    (await isRunInProgress(bucket, days[0]))
  ) {
    // A backup being written is not the latest one yet: examine the one before
    state.backupInProgress = days[0];
    days = days.slice(1);
    if (days.length === 0) {
      const message = `The first backup (${state.backupInProgress}) is being written, and there is no earlier one`;
      return noBackupReport(now, 'warning', [{ severity: 'warning', message }, ...issues], state);
    }
    latest = days[0] === undefined ? null : await fetchManifest(bucket, days[0]);
  }

  // No backup found - critical
  const latestDate = days[0];
  if (latestDate === undefined || latest === null) {
    return noBackupReport(now, 'critical', [
      { severity: 'critical', message: 'No backup found in R2 bucket' },
      ...issues,
    ]);
  }

  const { read: manifestRead, file: manifestFile } = latest;
  const manifest = manifestRead.status === 'valid' ? manifestRead.manifest : null;
  if (manifestRead.status === 'missing-or-invalid') {
    issues.push({ severity: 'critical', message: 'Backup manifest is missing or invalid' });
  } else if (manifestRead.status === 'unreadable') {
    issues.push({ severity: 'warning', message: HEALTH_R2_ERRORS.manifest });
  }
  const manifestValid = manifest !== null;

  // Check the archive: its file status, and its content read back, counting
  // only (no record array). Every object can exist and still be unrestorable
  // (truncated, corrupt, or holding a different record count). It is checked
  // against its own routeCount metadata (the manifest's count only for an
  // archive without it). A failed HEAD is a critical issue, not a 500.
  const archiveKey = backupArchiveKey(latestDate);
  const before = cfg.dailyBackupScheduled ? days.slice(1, 1 + MAX_EARLIER_BACKUP_CHECKS) : [];
  const known = await knownArchives(options.verified, [
    archiveKey,
    ...before.map(date => backupArchiveKey(date)),
  ]);
  // Its issues are listed after those of the age and of the earlier nights
  const archiveIssues: HealthIssue[] = [];
  let archiveFile: BackupFileStatus;
  let archive: ArchiveInfo | null = null;
  let run: ArchiveRun | null = null;
  let archiveObject: R2Object | null = null;
  try {
    const checked = await checkArchive(bucket, archiveKey, manifest, known);
    archiveFile = checked.file;
    archiveObject = checked.object;
    run = checked.run;
    if (checked.failure)
      archiveIssues.push({ severity: 'critical', message: checked.failure.message });
    if (checked.readError) {
      archiveIssues.push({
        severity: 'warning',
        message: reportR2Failure(checked.readError, 'archive read'),
      });
    }
    if (checked.scan) {
      const { scan } = checked;
      archive = { records: scan.records, inflatedBytes: scan.inflatedBytes };
    }
  } catch (error) {
    // A fixed integrity message (size limit, count, duplicate key, content)
    // is a content failure: critical, reported as is (checkArchive returns
    // it with the file's row). R2
    // failing to fetch or stream the archive (BackupReadError, v1.37.1) is a
    // storage fault, not evidence of a bad backup: logged, and reported with
    // its own fixed message as a WARNING (v1.40.0; it was critical), with
    // `contentVerified` false and the archive's row `unknown`; so is a failed
    // HEAD. Anything else still throws.
    archiveFile = unknownFile(archiveKey);
    if (error instanceof BackupReadError) {
      archiveIssues.push({ severity: 'warning', message: reportR2Failure(error, 'archive read') });
    } else if (error instanceof HealthR2Error) {
      archiveIssues.push({ severity: 'warning', message: reportR2Failure(error, 'file check') });
    } else {
      throw error;
    }
  }

  const isGone = manifestFile.state === 'missing' && archiveFile.state === 'missing';
  if (onlyNight !== undefined && isGone) return nightIsGone();

  // Check backup age, from the due time, or from the manifest's own time when
  // that is earlier: a run by hand before 20:00 UTC, which v1.62.0 and later refuse, is older
  // than its day says
  let dated = archiveObject;
  if (!dated && archiveFile.state === 'unknown') {
    // It could not be read, and can still say when it was due
    dated = await bucket.head(archiveKey).catch(() => null);
  }
  // Without an answer the hour is not known, and the storage fault is all there is to say
  const judgesAge =
    cfg.dailyBackupScheduled && !isOldNight && (dated !== null || archiveFile.state !== 'unknown');
  const latestDue = dated ? ownDueAt(latestDate, dated) : undefined;
  const backupTime = new Date(
    Math.min(latestDue ?? dueAt(latestDate), manifest?.timestamp ?? Infinity),
  );
  const ageHours = (now.getTime() - backupTime.getTime()) / HOUR_MS;
  // What counts is how long ago the next one was due. That is a day after this one, or more
  // when the hour of the backup was moved after it
  const nextDue =
    latestDue === undefined ? undefined : nextDueAt(latestDue, dueAt(dayOf(now.getTime())));
  const judgedAge = nextDue === undefined ? ageHours : 24 + (now.getTime() - nextDue) / HOUR_MS;

  let backupAgeStatus: BackupAgeStatus = 'ok';
  if (judgesAge && judgedAge > cfg.criticalAgeHours) {
    backupAgeStatus = 'critical';
    issues.push({
      severity: 'critical',
      message: `Backup is ${ageHours.toFixed(1)} hours old (threshold: ${cfg.criticalAgeHours}h)`,
    });
  } else if (judgesAge && judgedAge > cfg.warningAgeHours) {
    backupAgeStatus = 'warning';
    issues.push({
      severity: 'warning',
      message: `Backup is ${ageHours.toFixed(1)} hours old (threshold: ${cfg.warningAgeHours}h)`,
    });
  }

  // The days without a usable backup, and a backup stored late: the age, taken
  // from the date, shows neither
  let missedBackups: MissedBackups[] | undefined;
  let nights: EarlierNight[] = [];
  if (cfg.dailyBackupScheduled) {
    const grace = graceMs(cfg.warningAgeHours);
    if (onlyNight !== undefined) {
      nights = before.map(unreadNight);
    } else {
      nights = await Promise.all(before.map(date => lookAtNight(bucket, date)));
      await verifyNights(bucket, nights, known);
    }
    const hasMore = days.length > 1 + before.length;
    const earlier = findEarlierDays(latestDate, latestDue, nights, hasMore);
    const nextDay = firstDayAfter(latestDate, latestDue, dueAt(dayOf(now.getTime())));
    const late = judgesAge ? findLateDays(nextDay, now.getTime(), grace) : [];
    missedBackups = [...earlier.days, ...late];
    for (const missed of missedBackups) {
      issues.push({ severity: 'warning', message: missedBackupsMessage(missed) });
    }
    if (earlier.stopped !== null) issues.push({ severity: 'warning', message: earlier.stopped });
    for (const { date, archive: stored } of nights.toReversed()) {
      const message = stored ? lateMessage(date, stored, cfg.warningAgeHours) : null;
      if (message !== null) issues.push({ severity: 'warning', message });
    }
  }

  await known.save();

  issues.push(...archiveIssues);
  if (archiveObject && cfg.dailyBackupScheduled && !isOldNight) {
    const message = lateMessage(latestDate, archiveObject, cfg.warningAgeHours);
    if (message !== null) issues.push({ severity: 'warning', message });
  }
  // What a run refuses must not look sound here
  if (archiveObject && archiveObject.size > 0) {
    const faults = nightFaults(latestDate, archiveObject, manifest, archive?.records);
    if (faults.includes('misfit')) {
      issues.push({ severity: 'critical', message: FILES_DO_NOT_MATCH });
    }
    if (faults.includes('early')) {
      issues.push({ severity: 'critical', message: ARCHIVE_STORED_EARLY });
    }
  }

  // One unreadable object is a warning; an unreadable manifest leaves the
  // archive unverified (it is only HEADed, or unreadable too), so nothing
  // can be verified at all, which is critical (v1.40.0)
  if (manifestFile.state === 'unknown' && archive === null) {
    issues.push({ severity: 'critical', message: HEALTH_UNVERIFIABLE });
  }

  const skipped = skippedRecords(run, manifest);
  issues.push(...skippedIssues(skipped));

  // File completeness, from the two GETs (or the HEAD): an empty object is as
  // unusable as a missing one. A file R2 failed to answer for keeps its row
  // as `unknown` (v1.40.0), so `filesComplete: false` is explained; it is
  // not reported missing.
  const files = [manifestFile, archiveFile];
  const missing = files
    .filter(f => f.state !== 'unknown' && (!f.exists || f.size === 0))
    .map(f => f.key);
  const filesComplete = files.every(f => f.state !== 'unknown') && missing.length === 0;
  if (missing.length > 0) {
    issues.push({
      severity: 'critical',
      message: `Missing backup files: ${missing.join(', ')}`,
    });
  }
  if (archive && archive.inflatedBytes > MAX_BACKUP_BYTES / 2) {
    issues.push({
      severity: 'warning',
      message: `Backup archive is ${mib(archive.inflatedBytes)} MiB inflated, over half the ${mib(MAX_BACKUP_BYTES)} MiB verification cap`,
    });
  }

  // Check route count: the archive's verified count, else the manifest's
  let routeCountOk = true;
  const routeCount = archive?.records ?? manifest?.kv.totalRoutes;
  if (routeCount !== undefined && routeCount < cfg.minExpectedRoutes) {
    routeCountOk = false;
    issues.push({
      severity: 'warning',
      message: `Route count (${routeCount}) below minimum expected (${cfg.minExpectedRoutes})`,
    });
  }

  if (cfg.dailyBackupScheduled && routeCount !== undefined) {
    const loss = findRecordLoss(nights, routeCount, cfg.routeDropThreshold);
    if (loss !== null) issues.push({ severity: 'warning', message: loss });
  }

  // Determine overall status
  const hasCritical = issues.some(i => i.severity === 'critical');
  const hasWarning = issues.some(i => i.severity === 'warning');
  const status: HealthStatus = hasCritical ? 'critical' : hasWarning ? 'warning' : 'healthy';

  return {
    status,
    timestamp: now.toISOString(),
    lastBackup: {
      date: latestDate,
      timestamp: backupTime.toISOString(),
      ageHours,
      manifest: manifest ? manifestToSummary(manifest) : null,
      files,
      archive,
      skipped,
    },
    issues,
    checks: {
      backupExists: true,
      backupAge: backupAgeStatus,
      manifestValid,
      filesComplete,
      routeCountOk,
      contentVerified: archive !== null,
    },
    ...(missedBackups !== undefined && { missedBackups }),
    ...state,
  };
}
