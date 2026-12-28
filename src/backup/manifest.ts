import type { BackupFileStatus } from '@bifrost/shared';
import { errorName } from '../utils/error-name';
import { BACKUP_MANIFEST_VERSION, backupManifestKey } from './constants';
import { isStoredEarly } from './days';
import {
  archiveCount,
  BACKUP_ERRORS,
  BackupIntegrityError,
  BackupReadError,
  parseBackupManifest,
} from './integrity';
import { createObject } from './store';
import { inTime } from './time-limit';
import type { BackupManifest } from './types';

/**
 * Largest manifest that is read. One of v1.62.0 or later is under MAX_WRITTEN_MANIFEST_BYTES;
 * an earlier version could write up to about 160 KiB, with 50 keys full of characters that
 * JSON escapes. A larger object is treated as missing or invalid and not read, so a planted
 * multi-MiB object cannot cost the check its memory.
 */
export const MAX_MANIFEST_BYTES = 256 * 1024;

/** A manifest is written only when it is smaller than this. */
export const MAX_WRITTEN_MANIFEST_BYTES = 64 * 1024;

/** The manifest as it was found. */
export type ManifestRead =
  | { status: 'valid'; manifest: BackupManifest }
  /** Absent, or present but not JSON or not a valid manifest for the date. */
  | { status: 'missing-or-invalid' }
  /** R2 failed to fetch it or to read its body: a storage fault. */
  | { status: 'unreadable' };

/** File rows of the health answer (v1.40.0: with their state). */
export const presentFile = (key: string, size: number): BackupFileStatus => ({
  key,
  size,
  exists: true,
  state: 'present',
});
export const missingFile = (key: string): BackupFileStatus => ({
  key,
  size: 0,
  exists: false,
  state: 'missing',
});
/** A file R2 failed to answer for: neither present nor missing. */
export const unknownFile = (key: string): BackupFileStatus => ({
  key,
  size: 0,
  exists: false,
  state: 'unknown',
});

/**
 * Fetch and parse the backup manifest. Only the R2 calls (the get and the body
 * read) count as storage faults; a body that is not JSON or not a valid
 * manifest is "missing or invalid", logged as fixed text only, since a parse
 * error can quote the bytes. The file's status comes from the same GET
 * (v1.40.0; there is no separate HEAD); when R2 failed to give it whole, the
 * file's state is unknown.
 */
export async function fetchManifest(
  bucket: R2Bucket,
  date: string,
): Promise<{ read: ManifestRead; file: BackupFileStatus }> {
  const key = backupManifestKey(date);
  let bytes: ArrayBuffer;
  let file: BackupFileStatus;
  try {
    const obj = await bucket.get(key);
    if (!obj) return { read: { status: 'missing-or-invalid' }, file: missingFile(key) };
    file = presentFile(key, obj.size);
    if (obj.size > MAX_MANIFEST_BYTES) {
      await inTime(obj.body.cancel()).catch(() => undefined);
      console.error('[Backup] The manifest is over the size limit');
      return { read: { status: 'missing-or-invalid' }, file };
    }
    bytes = await inTime(obj.arrayBuffer());
  } catch (error) {
    console.error(`[Backup] The manifest could not be read: ${errorName(error)}`);
    return { read: { status: 'unreadable' }, file: unknownFile(key) };
  }
  // Fewer bytes than the object has: the read failed, whatever the part that came says
  if (bytes.byteLength < file.size) {
    console.error('[Backup] The manifest could not be read: it ended early');
    return { read: { status: 'unreadable' }, file: unknownFile(key) };
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    console.error('[Backup] The manifest is not valid JSON');
    return { read: { status: 'missing-or-invalid' }, file };
  }
  try {
    return { read: { status: 'valid', manifest: parseBackupManifest(value, date) }, file };
  } catch {
    console.error('[Backup] The manifest is not a valid manifest for its date');
    return { read: { status: 'missing-or-invalid' }, file };
  }
}

/** What an archive says of itself, to hold a manifest against. */
export interface ArchiveIdentity {
  /** The night its own metadata names, if any. */
  date?: string | undefined;
  /** Its own `routeCount`, if any. */
  routeCount?: number | undefined;
  /** Its own `skippedNotJson`, if any. */
  skippedNotJson?: number | undefined;
  /** Its own `skippedOverLineLimit`, if any. */
  skippedOverLineLimit?: number | undefined;
  /**
   * Its own `skippedLargeNumber`, if any: every archive since v1.62.0 names it. NaN when
   * what is there is no count, which then equals nothing.
   */
  skippedLargeNumber?: number | undefined;
  /** The run that stored it, if it names one. */
  runId?: string | undefined;
  /** The SHA-256 R2 has for it, in hex, if any. */
  sha256?: string | undefined;
  /** How many records were counted in it; undefined when nobody counted. */
  records?: number | undefined;
}

export const describeArchive = (object: R2Object, records?: number): ArchiveIdentity => ({
  date: object.customMetadata?.['date'],
  routeCount: archiveCount(object, 'routeCount'),
  skippedNotJson: archiveCount(object, 'skippedNotJson'),
  skippedOverLineLimit: archiveCount(object, 'skippedOverLineLimit'),
  skippedLargeNumber:
    archiveCount(object, 'skippedLargeNumber') ??
    (object.customMetadata?.['skippedLargeNumber'] === undefined ? undefined : NaN),
  runId: object.customMetadata?.['runId'],
  sha256: object.checksums?.toJSON().sha256,
  records,
});

/**
 * Whether a manifest goes with the archive beside it: for a manifest that is about to be
 * written, and as part of `nightFaults` for a pair that is stored.
 *
 * Both name the same night, and the same count, counts of the three kinds of records left
 * out, run and SHA-256. What both name must be equal. What one of them leaves out is a fault
 * only when one of the two is of v1.62.0 or later, which the number of records left out for a
 * large number tells: such a run names everything in both files. Earlier versions did not,
 * and their nights stay good, whenever this version was deployed.
 *
 * So a pair of which neither file names that number is compared by less. It is of an earlier
 * version, or of somebody who left it out (docs/backup-restore.md).
 */
export function isManifestOf(
  { date, kv }: Pick<BackupManifest, 'date' | 'kv'>,
  archive: ArchiveIdentity,
): boolean {
  if ((archive.records ?? kv.totalRoutes) !== kv.totalRoutes) return false;
  const mustNameAll =
    kv.skippedLargeNumber !== undefined || archive.skippedLargeNumber !== undefined;
  return [
    [date, archive.date],
    [kv.totalRoutes, archive.routeCount],
    [kv.skippedNotJson, archive.skippedNotJson],
    [kv.skippedOverLineLimit, archive.skippedOverLineLimit],
    [kv.skippedLargeNumber, archive.skippedLargeNumber],
    [kv.runId, archive.runId],
    [kv.sha256, archive.sha256],
  ].every(([named, own]) =>
    named === undefined || own === undefined ? !mustNameAll : named === own,
  );
}

/** What keeps the files of a stored night from being its backup. */
export type NightFault =
  /** The archive was stored before the night was due: not by the nightly run. */
  | 'early'
  /** The manifest does not go with the archive. */
  | 'misfit';

/**
 * Whether the two files of a stored night can be its backup. The one place that
 * says so: for the run that finds them, and for health with the latest night and those
 * before it. Whether the archive reads back is for `verifyArchiveObject`; `records` is what
 * it counted. Without a manifest there is only the archive to judge. `sha256` is taken for
 * the archive's when R2's answer names none, to ask for every other fault first.
 */
export function nightFaults(
  date: string,
  archive: R2Object,
  manifest: BackupManifest | null,
  records?: number,
  sha256?: string,
): NightFault[] {
  const faults: NightFault[] = [];
  if (isStoredEarly(date, archive)) faults.push('early');
  const found = describeArchive(archive, records);
  const identity = { ...found, sha256: found.sha256 ?? sha256 };
  if (manifest && !isManifestOf(manifest, identity)) faults.push('misfit');
  return faults;
}

/**
 * The manifest as it is stored, as text, when the health check could read it back; null when
 * it could not. The keys it names are cut until it is small enough: how many records were
 * left out stays, and the log of the run names each.
 */
function encodeManifest(
  manifest: BackupManifest,
): { manifest: BackupManifest; text: string } | null {
  const { skippedOverLineLimitKeys: all, ...kv } = manifest.kv;
  for (let count = all?.length ?? 0; count >= 0; count -= 1) {
    const cut = {
      ...manifest,
      kv: { ...kv, ...(all && { skippedOverLineLimitKeys: all.slice(0, count) }) },
    };
    const text = JSON.stringify(cut, null, 2);
    if (new TextEncoder().encode(text).byteLength >= MAX_WRITTEN_MANIFEST_BYTES) continue;
    try {
      return { manifest: parseBackupManifest(cut, manifest.date), text };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Write backup manifest to R2
 *
 * Creates a JSON manifest file describing the backup contents, enabling easy discovery
 * and restoration. Written only after the archive it names has been verified and stored
 * (see backupKV), only when it goes with that archive, and only when the night has none:
 * one that is there already is the night's manifest if it goes with the archive
 * (an overlapping run was first), and otherwise an error for a person to look at.
 *
 * @param bucket - R2 bucket for backup storage
 * @param date - Backup date in YYYYMMDD format
 * @param kv - What the archive holds
 * @param archive - What the stored archive says of itself
 * @param storedAt - When the archive was stored (ms); now, when left out
 * @returns The manifest that is stored
 */
export async function writeManifest(
  bucket: R2Bucket,
  date: string,
  kv: BackupManifest['kv'],
  archive: ArchiveIdentity,
  storedAt = Date.now(),
): Promise<BackupManifest> {
  const encoded = encodeManifest({
    version: BACKUP_MANIFEST_VERSION,
    timestamp: storedAt,
    date,
    kv,
  });
  // It is made from the archive, so it is the archive that lacks something
  if (!encoded || !isManifestOf(encoded.manifest, archive)) {
    throw new BackupIntegrityError(BACKUP_ERRORS.storedArchive);
  }
  const stored = await createObject(bucket, backupManifestKey(date), encoded.text, {
    customMetadata: { date, type: 'manifest' },
  });
  if (stored) return encoded.manifest;

  const { read } = await fetchManifest(bucket, date);
  if (read.status === 'unreadable') throw new BackupReadError(new Error('No manifest read'));
  if (read.status !== 'valid' || !isManifestOf(read.manifest, archive)) {
    throw new BackupIntegrityError(BACKUP_ERRORS.storedManifest);
  }
  return read.manifest;
}
