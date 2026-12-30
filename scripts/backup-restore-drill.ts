/**
 * Can this backup be restored? Checks one downloaded daily backup and unpacks it on
 * this computer. It contacts no server and writes to no store of a deployment.
 *
 *   pnpm run backup:drill /path/to/folder [--route-count N]
 *
 * The folder holds both files of one day, `kv-routes.ndjson.gz` and `manifest.json`.
 * The archive goes through the scan that the health check runs (one gzip stream, its
 * checksum, the size limits, no repeated key, the exact number of records).
 *
 * The number it must hold is the archive's own `routeCount`, which R2 keeps beside the
 * file and a download loses: give it with `--route-count` (Cloudflare's dashboard shows
 * it as custom metadata). Without it the manifest's count is taken.
 *
 * With that count no valid manifest is needed (v1.62.0): one that is not there or is
 * damaged is a warning. A valid one must go with the archive by the rule that the backup
 * run and the health check use (`isManifestOf`), and a SHA-256 is compared in any manifest
 * that names one. Files that do not belong together have an exit code of their own (2),
 * and nothing is unpacked. What only R2 knows of the archive is not judged here.
 *
 * A success leaves the records as PLAINTEXT (route targets, Wi-Fi passwords, contact
 * cards) in a private folder under the system's temporary directory, and says so.
 *
 * A failure prints a fixed text: a JSON or file error can quote the backup, so it
 * becomes one generic line. How to use it: docs/backup-restore.md.
 */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
// The source, not `@bifrost/shared`: the drill has to run where nothing is built yet
import { isRecord } from '../shared/src/guards';
import { isCalendarDay } from '../src/backup/days';
import {
  BACKUP_ERRORS,
  BackupIntegrityError,
  MAX_BACKUP_BYTES,
  parseBackupManifest,
  verifyArchiveObject,
} from '../src/backup/integrity';
import { isManifestOf, MAX_MANIFEST_BYTES } from '../src/backup/manifest';
import type { BackupManifest } from '../src/backup/types';
import { startedDirectly } from './started-directly.mjs';

export const RECORDS_FILE = 'kv-records.ndjson';
export const DRILL_FAILED =
  'The backup could not be checked: a file is missing, or is not what the backup job writes.';

/** The drill's own failures: fixed texts, safe to print. */
export const DRILL_ERRORS = {
  usage: 'Usage: pnpm run backup:drill <folder with the two files of one day> [--route-count N]',
  notFile: 'kv-routes.ndjson.gz is not a file',
  size: 'The archive is over the size limit',
  notSmallFile: 'manifest.json is not a file of at most 256 KiB',
  mismatch:
    'The two files do not belong together: one of them was not stored by the same run. Nothing was unpacked. Compare the times at which they were stored, and the checksum of the archive in R2, before you use it.',
} as const;
type DrillErrorText = (typeof DRILL_ERRORS)[keyof typeof DRILL_ERRORS];

/** The exit code for files that do not belong together; any other failure has 1. */
export const DRILL_MISMATCH_EXIT = 2;

export class DrillError extends Error {
  constructor(message: DrillErrorText) {
    super(message);
    this.name = 'DrillError';
  }
}

export interface DrillOptions {
  directory: string;
  /** The archive's own `routeCount`, when given. */
  routeCount?: number;
}

export interface DrillResult {
  /** The night the manifest names; null without a valid one. */
  date: string | null;
  records: number;
  /** Whether the count came from the archive (`--route-count`) or the manifest. */
  countSource: 'archive' | 'manifest';
  /** What the manifest says; null when there is no valid one. */
  manifest: {
    /** What the backup job left out that night; null where it does not say. */
    skipped: Record<'notJson' | 'overLineLimit' | 'largeNumber', number | null>;
    /** True: it names the archive's checksum. Null: it names none (before v1.62.0). */
    sha256Matches: true | null;
  } | null;
  destination: string;
}

/** `folder [--route-count N]`; anything else is a usage error. */
export function parseDrillArgs(args: readonly string[]): DrillOptions {
  const [directory, flag, value, ...rest] = args;
  if (!directory || directory.startsWith('-') || rest.length > 0) {
    throw new DrillError(DRILL_ERRORS.usage);
  }
  if (flag === undefined) return { directory };
  if (flag !== '--route-count' || !value || !/^\d{1,9}$/.test(value)) {
    throw new DrillError(DRILL_ERRORS.usage);
  }
  return { directory, routeCount: Number(value) };
}

/**
 * The bytes of a file. Its type and size are those of the file that is read, not of the
 * path. O_NONBLOCK: the open of a named pipe would wait for a writer.
 */
async function readRegular(
  path: string,
  maxBytes: number,
  { notFile, size }: { notFile: DrillErrorText; size: DrillErrorText },
): Promise<Uint8Array<ArrayBuffer>> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new DrillError(notFile);
    if (info.size > maxBytes) throw new DrillError(size);
    return Uint8Array.from(await handle.readFile());
  } finally {
    await handle.close();
  }
}

/** The SHA-256 a manifest names, whatever else is wrong with it. */
function namedSha256(manifest: unknown): string | undefined {
  const kv = isRecord(manifest) ? manifest['kv'] : undefined;
  const sha256 = isRecord(kv) ? kv['sha256'] : undefined;
  return typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256) ? sha256 : undefined;
}

/** The manifest, or why it cannot be used, and the SHA-256 it names in either case. */
async function readManifest(
  directory: string,
): Promise<{ manifest: BackupManifest | null; fault?: unknown; sha256: string | undefined }> {
  const { notSmallFile } = DRILL_ERRORS;
  let value: unknown;
  try {
    const path = join(directory, 'manifest.json');
    const texts = { notFile: notSmallFile, size: notSmallFile };
    value = JSON.parse(
      new TextDecoder().decode(await readRegular(path, MAX_MANIFEST_BYTES, texts)),
    );
    // It has to name its own day's archive, as in the bucket
    const date = isRecord(value) && typeof value['date'] === 'string' ? value['date'] : '';
    const manifest = parseBackupManifest(value, date);
    if (!isCalendarDay(date)) throw new Error('The manifest names no day');
    return { manifest, sha256: namedSha256(value) };
  } catch (fault) {
    return { manifest: null, fault, sha256: namedSha256(value) };
  }
}

/** Checks the backup in `directory`. Nothing is unpacked, and nothing is written. */
export async function readVerifiedBackup({ directory, routeCount }: DrillOptions) {
  const { manifest, fault, sha256: named } = await readManifest(directory);
  const bytes = await readRegular(
    join(directory, 'kv-routes.ndjson.gz'),
    MAX_BACKUP_BYTES,
    DRILL_ERRORS,
  );
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const isOther = named !== undefined && named !== sha256;
  const expected = routeCount ?? manifest?.kv.totalRoutes;
  // Nothing names a count, so there is no more to check
  if (expected === undefined) throw isOther ? new DrillError(DRILL_ERRORS.mismatch) : fault;

  const object = {
    size: bytes.byteLength,
    body: new Response(bytes).body,
    customMetadata: routeCount === undefined ? {} : { routeCount: String(routeCount) },
  } as unknown as R2ObjectBody;
  const { records, countSource } = await verifyArchiveObject(object, expected).catch(
    (error: unknown) => {
      // The count of another archive's manifest says nothing of this one; damage does
      const isOtherCount =
        routeCount === undefined &&
        error instanceof BackupIntegrityError &&
        error.message === BACKUP_ERRORS.countMismatch;
      throw isOther && isOtherCount ? new DrillError(DRILL_ERRORS.mismatch) : error;
    },
  );
  // What else the archive names is in R2 only: that much is taken from the manifest
  const archive = { ...manifest?.kv, date: manifest?.date, routeCount: records, records, sha256 };
  if (isOther || (manifest && !isManifestOf(manifest, archive))) {
    throw new DrillError(DRILL_ERRORS.mismatch);
  }
  return {
    bytes,
    records,
    countSource,
    sha256,
    manifest,
    /** Why there is no manifest, when there is none. */
    fault,
    /** Whether the manifest names a checksum, which is then the archive's. */
    isNamed: named !== undefined,
  };
}

/** Checks the backup in `directory` and unpacks it into a new private folder under `root`. */
export async function runRestoreDrill(
  options: DrillOptions,
  root = tmpdir(),
): Promise<DrillResult> {
  const { bytes, records, countSource, manifest, isNamed } = await readVerifiedBackup(options);
  const destination = await mkdtemp(join(root, 'bifrost-restore-'));
  try {
    await writeFile(join(destination, RECORDS_FILE), gunzipSync(bytes), {
      mode: 0o600,
      flag: 'wx',
    });
  } catch (error) {
    // No part of the plaintext stays behind a failure
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
  return {
    date: manifest?.date ?? null,
    records,
    countSource,
    manifest: manifest && {
      skipped: {
        notJson: manifest.kv.skippedNotJson ?? null,
        overLineLimit: manifest.kv.skippedOverLineLimit ?? null,
        largeNumber: manifest.kv.skippedLargeNumber ?? null,
      },
      sha256Matches: isNamed ? true : null,
    },
    destination,
  };
}

/** The drill's and the scan's fixed texts as they are; anything else is the generic line. */
export function drillFailureMessage(error: unknown): string {
  return error instanceof DrillError || error instanceof BackupIntegrityError
    ? error.message
    : DRILL_FAILED;
}

async function main(): Promise<void> {
  const result = await runRestoreDrill(parseDrillArgs(process.argv.slice(2)));
  console.log(JSON.stringify(result));
  // On stderr, so that stdout is the one JSON line
  console.error(
    result.manifest === null
      ? 'There is no valid manifest: the archive was checked by the count you gave alone, and what was left out that night is not known.'
      : result.manifest.sha256Matches
        ? "The manifest names this archive's checksum."
        : 'The manifest names no checksum of the archive (Bifrost before v1.62.0 wrote none). An equal count does not prove that both files are of one run.',
  );
  console.error(
    `The records are now PLAINTEXT, with route targets and Wi-Fi passwords. Delete them when you are done: rm -r '${result.destination}'`,
  );
}

if (startedDirectly(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(drillFailureMessage(error));
    const isMismatch = error instanceof DrillError && error.message === DRILL_ERRORS.mismatch;
    process.exitCode = isMismatch ? DRILL_MISMATCH_EXIT : 1;
  });
}
