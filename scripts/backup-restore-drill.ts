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
 * it as custom metadata). Without it the manifest's count is taken, which is wrong only
 * when that night's manifest was not written after its archive.
 *
 * What the output has under `manifest` is what that file says. When its count is not the
 * archive's, it is of another run, and the rest of it is unverified. An equal count does
 * not prove that both files are of one run: the archive keeps its run's id in R2 only.
 *
 * A success leaves the records as PLAINTEXT (route targets, Wi-Fi passwords, contact
 * cards) in a private folder under the system's temporary directory, and says so.
 *
 * A failure prints a fixed text: a JSON or file error can quote the backup, so it
 * becomes one generic line. How to use it: docs/backup-restore.md.
 */
import { constants } from 'node:fs';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { isCalendarDay } from '../src/backup/days';
import {
  BackupIntegrityError,
  MAX_BACKUP_BYTES,
  parseBackupManifest,
  verifyArchiveObject,
} from '../src/backup/integrity';
import { isRecord } from '../src/utils/boundary';
import { startedDirectly } from './started-directly.mjs';

export const RECORDS_FILE = 'kv-records.ndjson';
export const DRILL_FAILED =
  'The backup could not be checked: a file is missing, or is not what the backup job writes.';

/** The drill's own failures: fixed texts, safe to print. */
export const DRILL_ERRORS = {
  usage: 'Usage: pnpm run backup:drill <folder with the two files of one day> [--route-count N]',
  notFile: 'kv-routes.ndjson.gz is not a file',
  size: 'The archive is over the size limit',
} as const;

export class DrillError extends Error {
  constructor(message: (typeof DRILL_ERRORS)[keyof typeof DRILL_ERRORS]) {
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
  date: string;
  records: number;
  /** Whether the count came from the archive (`--route-count`) or the manifest. */
  countSource: 'archive' | 'manifest';
  /** What the manifest says. Of this only the count is compared with the archive. */
  manifest: {
    records: number;
    /** What the backup job left out that night. */
    skipped: { notJson: number; overLineLimit: number };
    /** It counts other records than the archive holds: then it is of another run. */
    isStale: boolean;
  };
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
 * The bytes of the archive. Its type and size are those of the file that is read, not
 * of the path. O_NONBLOCK: the open of a named pipe would wait for a writer.
 */
async function readArchive(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new DrillError(DRILL_ERRORS.notFile);
    if (info.size > MAX_BACKUP_BYTES) throw new DrillError(DRILL_ERRORS.size);
    return Uint8Array.from(await handle.readFile());
  } finally {
    await handle.close();
  }
}

/** Checks the backup in `directory` and unpacks it into a new private folder under `root`. */
export async function runRestoreDrill(
  { directory, routeCount }: DrillOptions,
  root = tmpdir(),
): Promise<DrillResult> {
  const stored: unknown = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  // It has to name its own day's archive, as in the bucket
  const date = isRecord(stored) && typeof stored['date'] === 'string' ? stored['date'] : '';
  const { kv } = parseBackupManifest(stored, date);
  if (!isCalendarDay(date)) throw new Error('The manifest names no day');
  const bytes = await readArchive(join(directory, 'kv-routes.ndjson.gz'));
  const object = {
    size: bytes.byteLength,
    body: new Response(bytes).body,
    customMetadata: routeCount === undefined ? {} : { routeCount: String(routeCount) },
  } as unknown as R2ObjectBody;
  const { records, countSource } = await verifyArchiveObject(object, kv.totalRoutes);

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
    date,
    records,
    countSource,
    manifest: {
      records: kv.totalRoutes,
      skipped: { notJson: kv.skippedNotJson ?? 0, overLineLimit: kv.skippedOverLineLimit ?? 0 },
      isStale: kv.totalRoutes !== records,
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
    result.manifest.isStale
      ? `The manifest counts ${result.manifest.records} records and the archive holds ${result.records}: the manifest is of another run. The archive is what counts, and what it says was left out (\`skipped\`) is unverified.`
      : 'What was left out (`skipped`) is what the manifest says. An equal count does not prove that both files are of one run.',
  );
  console.error(
    `The records are now PLAINTEXT, with route targets and Wi-Fi passwords. Delete them when you are done: rm -r '${result.destination}'`,
  );
}

if (startedDirectly(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(drillFailureMessage(error));
    process.exitCode = 1;
  });
}
