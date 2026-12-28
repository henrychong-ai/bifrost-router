/**
 * The archives of the latest night and the 7 before it that the health check read back and
 * found sound. While the archive of a night still has the recorded ETag and is held against
 * the same number of records, its content is not read again. One that is damaged is not recorded, and read
 * again each time: a wrong record must not condemn a good night.
 *
 * One KV key in the routes namespace, outside every route and QR prefix, so
 * listings (`isRouteKey`) and the daily backup (which lists only
 * `{domain}:` and `qr:{domain}:`) never read it. Read as text and validated
 * (`readKvJson`); an unreadable or impossible record, one of an earlier version and one made
 * by other rules (VERIFICATION_RULES) count as none, so the archives are simply verified again.
 */

import { z } from 'zod';
import { readKvJson } from '../utils/boundary';
import { archiveCount, MAX_BACKUP_BYTES, VERIFICATION_RULES } from './integrity';
import { inTime } from './time-limit';

/** The KV key holding the record. */
export const VERIFIED_ARCHIVE_KEY = 'backup:verified-archive';

/** The latest night and the 7 before it (MAX_EARLIER_BACKUP_CHECKS). */
const MAX_KEPT = 8;

const VerifiedArchiveSchema = z
  .object({
    key: z.string().min(1),
    // R2 names it without quotes, and refuses a condition that has them
    etag: z
      .string()
      .max(100)
      .regex(/^[^"]+$/),
    /** How many records it has: its `routeCount`, or its manifest's count without one. */
    records: z.number().int().nonnegative(),
    inflatedBytes: z.number().int().nonnegative(),
  })
  // No scan finds more records than bytes, or more bytes than it reads
  .refine(
    ({ records, inflatedBytes }) => records <= inflatedBytes && inflatedBytes <= MAX_BACKUP_BYTES,
  );

const VerifiedArchivesSchema = z.object({
  rules: z.literal(VERIFICATION_RULES),
  archives: z
    .array(VerifiedArchiveSchema)
    .max(MAX_KEPT)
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

/** The archives known to be sound, for one health call. */
export interface KnownArchives {
  /**
   * The record of this very object, if there is one. `manifestCount`: how many records its
   * manifest names, for an archive that names none itself.
   */
  find(key: string, object: R2Object, manifestCount: number): VerifiedArchive | undefined;
  /** The record under this key, of whatever object. */
  get(key: string): VerifiedArchive | undefined;
  add(entry: VerifiedArchive): void;
  /** Keep what was added. Once a call: KV takes about one write a second for a key. */
  save(): Promise<void>;
}

/** What `store` knows of the archives `keys`; the others go with the next result. */
export async function knownArchives(
  store: VerifiedArchiveStore | undefined,
  keys: readonly string[],
): Promise<KnownArchives> {
  const stored = store ? await store.read() : [];
  const known = new Map(stored.filter(({ key }) => keys.includes(key)).map(e => [e.key, e]));
  let isChanged = false;
  return {
    find: (key, object, manifestCount) => {
      const entry = known.get(key);
      const count = archiveCount(object, 'routeCount') ?? manifestCount;
      return entry?.etag === object.etag && entry.records === count ? entry : undefined;
    },
    get: key => known.get(key),
    add: entry => {
      known.set(entry.key, entry);
      isChanged = true;
    },
    save: async () => {
      if (isChanged) await store?.write([...known.values()]);
    },
  };
}
