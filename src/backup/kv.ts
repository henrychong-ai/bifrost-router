import { SUPPORTED_DOMAINS } from '../types';
import { errorName } from '../utils/error-name';
import { kvListingPage, nextCursor } from '../utils/list-cursor';
import { gzipCompress } from './compress';
import { backupArchiveKey, MAX_REPORTED_SKIPPED_KEYS } from './constants';
import { dueAt, isStoredEarly } from './days';
import {
  archiveMetadata,
  BACKUP_ERRORS,
  BackupIntegrityError,
  BackupListingError,
  hasOnlyFiniteNumbers,
  MAX_BACKUP_BYTES,
  MAX_RECORD_LINE_BYTES,
  verifyArchiveBytes,
} from './integrity';
import { createObject, pauseBeforeRetry } from './store';
import { inTime } from './time-limit';
import type { BackupStep, KVBackupResult } from './types';

/**
 * Keys per KV bulk read: the platform's maximum. Each bulk read is ONE of the
 * 1,000 KV operations an invocation may make (a list page is another), so a
 * backup of N records spends about ceil(N / 100) reads plus one list call per
 * 1,000 keys and per prefix (two prefixes for each supported domain). A read that fails
 * is repeated once, whole (`readTwice`).
 */
export const KV_BULK_GET_MAX_KEYS = 100;

/**
 * The fixed log text for a KV value that is not JSON (v1.38.0), followed by
 * the record's key and nothing else: never the value, which can carry a
 * credential.
 */
export const BACKUP_SKIPPED_NOT_JSON = 'Skipped a KV record that is not JSON';

/**
 * The fixed log text for a record over MAX_RECORD_LINE_BYTES (v1.40.0),
 * followed by the record's key and nothing else: never the value.
 */
export const BACKUP_SKIPPED_OVER_LINE_LIMIT =
  'Skipped a KV record over the record line limit (MAX_RECORD_LINE_BYTES)';

/** The same for a record with a number too large to keep (v1.62.0). */
export const BACKUP_SKIPPED_LARGE_NUMBER = 'Skipped a KV record with a number too large to keep';

/** A value the archive cannot hold (never a value JSON.parse returns). */
const NOT_JSON: unique symbol = Symbol('not JSON');
/** Nor this one, which holds a number too large to keep. */
const LARGE_NUMBER: unique symbol = Symbol('a number too large');
/** Nor this one, whose line is over MAX_RECORD_LINE_BYTES. */
const OVER_LINE_LIMIT: unique symbol = Symbol('over the line limit');

const encoder = new TextEncoder();

/** The night already has an archive: this run stored nothing (v1.62.0). */
export class ArchiveExistsError extends Error {
  constructor() {
    super('The night already has an archive');
    this.name = 'ArchiveExistsError';
  }
}

/** A KV read, with a time limit; one that fails is repeated once (v1.62.0). */
async function readTwice<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await inTime(read());
  } catch (error) {
    console.warn(`[Backup] A KV read failed and is repeated once: ${errorName(error)}`);
  }
  await pauseBeforeRetry();
  return inTime(read());
}

/** A record as the archive holds it, with the size of its line. */
interface RecordLine {
  line: string;
  bytes: number;
}

/**
 * The archive's line for a stored text, `null` for a stored `null`, or why it can have none.
 * A value nested so deep that it cannot be written again (reading it goes without
 * recursion, writing it does not) is as good as not JSON. The error is dropped: it can
 * quote the value. A text longer than a line may be is not parsed, and numbers are looked at
 * last: both need memory for each part of the value, and one huge value must not end the run.
 */
function lineOf(
  key: string,
  text: string,
): RecordLine | null | typeof NOT_JSON | typeof OVER_LINE_LIMIT | typeof LARGE_NUMBER {
  if (text.length > MAX_RECORD_LINE_BYTES) return OVER_LINE_LIMIT;
  try {
    const value: unknown = JSON.parse(text);
    if (value === null) return null;
    const line = JSON.stringify({ key, value });
    const bytes = encoder.encode(line).byteLength;
    if (bytes > MAX_RECORD_LINE_BYTES) return OVER_LINE_LIMIT;
    return hasOnlyFiniteNumbers(value) ? { line, bytes } : LARGE_NUMBER;
  } catch {
    return NOT_JSON;
  }
}

/**
 * Backup all KV routes to R2 as compressed NDJSON
 *
 * Iterates through all supported domains, fetches all routes from KV,
 * converts to NDJSON format, compresses with gzip, and uploads to R2.
 *
 * The archive is verified in memory before anything reaches R2, then
 * created once as `daily/{date}/kv-routes.ndjson.gz` with its SHA-256,
 * so R2 refuses a body that arrives corrupted, and its record count as
 * `routeCount` metadata, which makes the archive the source of truth for its
 * own count. A run that fails verification, or whose write R2 refuses, writes
 * nothing. A night that has an archive keeps it, whatever it holds, and this ends with an
 * {@link ArchiveExistsError} (v1.62.0).
 *
 * The size caps and duplicate keys are enforced while the records are read.
 * A single record whose line passes MAX_RECORD_LINE_BYTES is skipped
 * (v1.40.0; it used to fail the run): counted (`skippedOverLineLimit`), its
 * key kept (`skippedOverLineLimitKeys`, at most MAX_REPORTED_SKIPPED_KEYS) and
 * logged as one fixed line naming the key, never the value; the records after
 * it are backed up. The whole store passing `maxBytes` still FAILS the run,
 * as before: the serialised NDJSON is counted as it grows and the run stops
 * with BACKUP_ERRORS.sizeLimit as soon as it passes the cap, before any join
 * or gzip and without reading the rest, writing nothing. The skipped counts go
 * into the archive's own R2 metadata, written with the archive in its one
 * put, so health reads them from the archive even when the manifest write
 * fails, and a later run can make the manifest from it; the manifest carries
 * them too, with the key names, under the same `runId`. A listing page that is
 * truncated but gives no cursor, or repeats one, stops the run with
 * BackupListingError rather than backing up a partial listing. Values are
 * read as text and parsed here (v1.37.1). A value that is not JSON is skipped
 * (v1.38.0): counted as `skippedNotJson` (the manifest carries it) and logged
 * as one fixed line naming its key, never its value. Every other record is
 * backed up. Such a value is not a route or QR code any reader can use (the
 * API lists it as an unreadable row, to be deleted and created again), and
 * the archive cannot hold it unchanged: its records are `{key, value}` lines
 * with a JSON value, restored as `JSON.stringify(value)`. It used to stop
 * every nightly backup until someone deleted it.
 *
 * A value with a number too large to keep (`1e999`, v1.62.0) is left out too, but is
 * counted and logged on its own (`skippedLargeNumber`): a link with one can work, and is
 * then missing from the backup. Only a write outside Bifrost can make one.
 *
 * @param kv - KV namespace containing routes
 * @param bucket - R2 bucket for backup storage
 * @param date - Backup date in YYYYMMDD format
 * @param maxBytes - Size cap for the serialised records (tests lower it)
 * @param onStep - Told of each step as it begins
 * @returns Backup result with route count and file path
 */
export async function backupKV(
  kv: KVNamespace,
  bucket: R2Bucket,
  date: string,
  maxBytes = MAX_BACKUP_BYTES,
  onStep: (step: BackupStep) => void = () => {},
): Promise<KVBackupResult> {
  // One serialised NDJSON line per record, in listing order
  const lines: string[] = [];
  const seenKeys = new Set<string>();
  // Keys that were left out: one that is listed twice is counted once
  const skippedKeys = new Set<string>();
  // Bytes of the NDJSON so far, exactly as `lines.join('\n')` builds it: n
  // records carry n - 1 newlines, so backupKV and verifyArchiveBytes (which
  // caps the inflated bytes) agree on the cap to the byte (v1.40.0)
  let ndjsonBytes = 0;
  // Values that are not JSON, skipped (v1.38.0)
  let skippedNotJson = 0;
  // Records over the line limit, skipped (v1.40.0), and the first of their keys
  let skippedOverLineLimit = 0;
  const skippedOverLineLimitKeys: string[] = [];
  // Records with a number too large to keep, skipped (v1.62.0)
  let skippedLargeNumber = 0;
  // Iterate through all supported domains. Route keys are `{domain}:{path}`;
  // QR records (v1.30.0) live under `qr:{domain}:{id}` in the SAME namespace,
  // so each domain is backed up under BOTH prefixes — without the second
  // prefix every QR code (incl. Wi-Fi payloads) would be silently absent from
  // the backup and unrecoverable after a namespace loss. Restore routing is
  // key-shape based: `qr:`-prefixed entries are QR records, everything else
  // is a route.
  for (const domain of SUPPORTED_DOMAINS) {
    for (const prefix of [`${domain}:`, `qr:${domain}:`]) {
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      do {
        onStep('list');
        const from = cursor;
        const result = await readTwice(() =>
          kv.list({ prefix, ...(from !== undefined && { cursor: from }), limit: 1000 }),
        );

        // Read the page's values in bulk: KV allows 1,000 operations per
        // invocation and counts a bulk read as one, so one get per key failed
        // the job above about 1,000 records. Records keep the listing order.
        const names = result.keys.map(key => key.name);
        onStep('read');
        for (let start = 0; start < names.length; start += KV_BULK_GET_MAX_KEYS) {
          const chunk = names.slice(start, start + KV_BULK_GET_MAX_KEYS);
          // Read as text and parsed here (v1.37.1): the runtime's JSON parse
          // error can quote the stored value, so its text goes nowhere.
          const texts = await readTwice(() => kv.get(chunk, 'text'));
          for (const name of chunk) {
            // `null` (or absent) means the key vanished between list and get.
            // Any other value is kept, falsy ones included (`false`, `0`,
            // `""`): a truthiness check dropped them and the restore lost the
            // record.
            const text = texts.get(name) ?? null;
            if (text === null || skippedKeys.has(name)) continue;
            if (seenKeys.has(name)) throw new BackupIntegrityError(BACKUP_ERRORS.duplicateKey);
            const record = lineOf(name, text);
            if (record === NOT_JSON) {
              // Skipped and counted (v1.38.0); the log names the key only
              console.warn(`[Backup] ${BACKUP_SKIPPED_NOT_JSON}: ${name}`);
              skippedNotJson += 1;
              skippedKeys.add(name);
              continue;
            }
            // A stored JSON `null` is skipped, as the 'json' read returned it
            if (record === null) continue;
            if (record === LARGE_NUMBER) {
              console.warn(`[Backup] ${BACKUP_SKIPPED_LARGE_NUMBER}: ${name}`);
              skippedLargeNumber += 1;
              skippedKeys.add(name);
              continue;
            }
            // One record verification would refuse is skipped and named
            if (record === OVER_LINE_LIMIT) {
              console.warn(`[Backup] ${BACKUP_SKIPPED_OVER_LINE_LIMIT}: ${name}`);
              skippedOverLineLimit += 1;
              skippedKeys.add(name);
              if (skippedOverLineLimitKeys.length < MAX_REPORTED_SKIPPED_KEYS) {
                skippedOverLineLimitKeys.push(name);
              }
              continue;
            }
            seenKeys.add(name);
            const separatorBytes = lines.length > 0 ? 1 : 0;
            ndjsonBytes += separatorBytes + record.bytes;
            // The whole store past the cap fails the run, writing nothing
            if (ndjsonBytes > maxBytes) throw new BackupIntegrityError(BACKUP_ERRORS.sizeLimit);
            lines.push(record.line);
          }
        }

        // A truncated page must hand over a cursor not seen before
        cursor = nextCursor(kvListingPage(result), seenCursors, () => new BackupListingError());
      } while (cursor);
    }
  }

  // Convert to NDJSON (newline-delimited JSON). The collected lines are
  // released as soon as they are joined, and the joined text once it is
  // compressed (v1.40.0), so at the cap the job never holds the lines, the
  // NDJSON and its gzip at once.
  onStep('archive');
  const recordCount = lines.length;
  let ndjson = lines.join('\n');
  lines.length = 0;
  const compressed = await gzipCompress(ndjson);
  ndjson = '';

  // Verify before any write (defence in depth for the gzip round trip): the
  // exact bytes about to be stored must inflate to exactly the records just
  // read, within the size caps.
  await verifyArchiveBytes(new Uint8Array(compressed), recordCount, maxBytes);

  const filename = backupArchiveKey(date);
  const sha256 = await crypto.subtle.digest('SHA-256', compressed);
  // One run id ties this archive to the manifest written after it
  const runId = crypto.randomUUID();
  const stored = await createObject(bucket, filename, compressed, {
    // Every count, so that a manifest can be made from the archive alone
    customMetadata: archiveMetadata({
      date,
      dueAt: dueAt(date),
      routeCount: recordCount,
      runId,
      skippedNotJson,
      skippedOverLineLimit,
      skippedLargeNumber,
    }),
    sha256,
  });
  if (!stored) throw new ArchiveExistsError();

  return {
    domains: [...SUPPORTED_DOMAINS],
    totalRoutes: recordCount,
    file: filename,
    skippedNotJson,
    skippedOverLineLimit,
    skippedOverLineLimitKeys,
    skippedLargeNumber,
    sha256: Array.from(new Uint8Array(sha256), byte => byte.toString(16).padStart(2, '0')).join(''),
    isEarly: isStoredEarly(date, stored),
    runId,
  };
}
