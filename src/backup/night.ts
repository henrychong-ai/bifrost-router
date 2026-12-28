import { backupArchiveKey } from './constants';
import {
  archiveCount,
  BACKUP_ERRORS,
  BackupIntegrityError,
  BackupReadError,
  verifyArchiveObject,
} from './integrity';
import { describeArchive, fetchManifest, nightFaults, writeManifest } from './manifest';
import { inTime } from './time-limit';
import type { BackupManifest, BackupStep } from './types';

/**
 * The backup of a night that has its archive, stored by an earlier or an
 * overlapping run: the archive is read and verified, and gets the manifest it may lack,
 * made from it. Whatever does not fit is an error for a person to look at. Nothing stored
 * is replaced.
 */
export async function completeNight(
  bucket: R2Bucket,
  date: string,
  onStep: (step: BackupStep) => void,
): Promise<BackupManifest> {
  const { read, file } = await fetchManifest(bucket, date);
  if (read.status === 'unreadable') throw new BackupReadError(new Error('No manifest read'));
  const manifest = read.status === 'valid' ? read.manifest : null;

  const key = backupArchiveKey(date);
  let object: R2ObjectBody | null;
  try {
    object = await bucket.get(key);
  } catch (error) {
    throw new BackupReadError(error);
  }
  if (!object) throw new BackupReadError(new Error('The archive is gone'));
  if (nightFaults(date, object, null).includes('early')) {
    await inTime(object.body.cancel()).catch(() => undefined);
    throw new BackupIntegrityError(BACKUP_ERRORS.storedEarly);
  }
  let records: number | undefined;
  let domains: string[] = [];
  const expected = archiveCount(object, 'routeCount') ?? manifest?.kv.totalRoutes;
  if (expected === undefined) {
    // Neither the archive nor a manifest names a count, so nothing can be checked
    await inTime(object.body.cancel()).catch(() => undefined);
  } else {
    try {
      ({ records, domains } = await verifyArchiveObject(object, expected));
    } catch (error) {
      if (!(error instanceof BackupIntegrityError)) throw error;
      // Which fault it is, as a fixed text: the result can only say that there is one
      console.error(`[Backup] The stored archive of ${date}: ${error.message}`);
    }
  }
  const archive = describeArchive(object, records);
  if (records === undefined || (archive.date ?? date) !== date) {
    throw new BackupIntegrityError(BACKUP_ERRORS.storedArchive);
  }

  onStep('manifest');
  if (manifest && nightFaults(date, object, manifest, records).length === 0) return manifest;
  if (manifest || file.exists) throw new BackupIntegrityError(BACKUP_ERRORS.storedManifest);
  const { skippedNotJson, skippedOverLineLimit, skippedLargeNumber, runId, sha256 } = archive;
  const kv = {
    // Those it has records of: which ones were backed up that night it does not say
    domains,
    totalRoutes: records,
    file: key,
    // What the archive of an earlier version does not name stays unknown. The keys of the
    // records over the line limit are in the log of the run that stored it only
    ...(skippedNotJson !== undefined && { skippedNotJson }),
    ...(skippedOverLineLimit !== undefined && { skippedOverLineLimit }),
    ...(skippedLargeNumber !== undefined && { skippedLargeNumber }),
    ...(runId !== undefined && { runId }),
    ...(sha256 !== undefined && { sha256 }),
  };
  return writeManifest(bucket, date, kv, archive, object.uploaded.getTime());
}
