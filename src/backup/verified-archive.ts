/**
 * What the health check found in the archives of the latest night and the 7 before it.
 * Each stored object is verified once: while the archive of a night still has the recorded
 * ETag and the same `routeCount`, the recorded result stands and its content is not read
 * again.
 *
 * One KV key in the routes namespace, outside every route and QR prefix, so
 * listings (`isRouteKey`) and the daily backup (which lists only
 * `{domain}:` and `qr:{domain}:`) never read it. Read as text and validated
 * (`readKvJson`); an unreadable or impossible record, one of an earlier version and one made
 * by other rules (VERIFICATION_RULES) count as none, so the archives are simply verified again.
 */

import { z } from 'zod';
import { readKvJson } from '../utils/boundary';
import { MAX_BACKUP_BYTES, VERIFICATION_RULES } from './integrity';
import { inTime } from './time-limit';

/** The KV key holding the record. */
export const VERIFIED_ARCHIVE_KEY = 'backup:verified-archive';

const VerifiedArchiveSchema = z
  .object({
    key: z.string().min(1),
    etag: z.string().min(1),
    /** The archive's own `routeCount`, which its records were counted against. */
    records: z.number().int().nonnegative(),
    /** 0 when it is not sound. */
    inflatedBytes: z.number().int().nonnegative(),
    isSound: z.boolean(),
  })
  // No scan finds more records than bytes, or more bytes than it reads
  .refine(({ records, inflatedBytes, isSound }) =>
    isSound ? records <= inflatedBytes && inflatedBytes <= MAX_BACKUP_BYTES : inflatedBytes === 0,
  );

const VerifiedArchivesSchema = z.object({
  rules: z.literal(VERIFICATION_RULES),
  archives: z
    .array(VerifiedArchiveSchema)
    .refine(archives => new Set(archives.map(({ key }) => key)).size === archives.length),
});

/** A verified archive: which object (key and ETag) and what the scan found. */
export type VerifiedArchive = z.infer<typeof VerifiedArchiveSchema>;

/** Where health keeps its results; a test passes an in-memory one. */
export interface VerifiedArchiveStore {
  read(): Promise<VerifiedArchive[]>;
  write(archives: VerifiedArchive[]): Promise<void>;
}

/**
 * The KV-backed store. A failed read or write never fails the health check:
 * the worst case is verifying the archives again on the next call.
 */
export function kvVerifiedArchiveStore(kv: KVNamespace): VerifiedArchiveStore {
  return {
    async read() {
      try {
        const read = await inTime(readKvJson(kv, VERIFIED_ARCHIVE_KEY, VerifiedArchivesSchema));
        return read.status === 'ok' ? read.value.archives : [];
      } catch {
        console.error('[Backup] Health verification record could not be read');
        return [];
      }
    },
    async write(archives) {
      try {
        const record = { rules: VERIFICATION_RULES, archives };
        await inTime(kv.put(VERIFIED_ARCHIVE_KEY, JSON.stringify(record)));
      } catch {
        console.error('[Backup] Health verification record could not be written');
      }
    },
  };
}
