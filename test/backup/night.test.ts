/**
 * A night of which something is stored (v1.62.0): the run keeps what is there, completes it
 * when it can, and says so when it cannot. Then what health makes of the same files, of the
 * nights from before v1.62.0 among them, and of the size of the backups.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gzipCompress } from '../../src/backup/compress';
import { backupArchiveKey, backupManifestKey } from '../../src/backup/constants';
import { CLOCK_ALLOWANCE_MS, DAY_MS, dayOf, dayStart, dueAt } from '../../src/backup/days';
import { checkBackupHealth, HEALTH_R2_ERRORS, HEALTH_UNVERIFIABLE } from '../../src/backup/health';
import { BACKUP_ERRORS, BACKUP_FAILED_GENERIC } from '../../src/backup/integrity';
import { handleScheduled } from '../../src/backup/scheduled';
import { STORAGE_LIMIT_MS } from '../../src/backup/time-limit';
import {
  kvVerifiedArchiveStore,
  type VerifiedArchive,
  type VerifiedArchiveStore,
} from '../../src/backup/verified-archive';
import type { Bindings } from '../../src/types';
import { bucketOn, type How, hexOf, Store, skipPauses } from './interleave';

const HOUR_MS = 60 * 60 * 1000;

/** The night under test. */
let DAY: string;
let DUE: number;
let ARCHIVE: string;
let MANIFEST: string;
/** The text of an archive with so many records. */
const textOf = (count: number) =>
  Array.from({ length: count }, (_, i) => `{"key":"a:/${i}","value":${i + 1}}`).join('\n');

/** The hour the backup is due at; a test can take another than the one that is configured. */
const hour = vi.hoisted(() => ({ now: null as number | null }));
vi.mock('../../src/backup/constants', async original => {
  const real = await original<{ BACKUP_DUE_HOUR_UTC: number }>();
  return {
    ...real,
    get BACKUP_DUE_HOUR_UTC() {
      return hour.now ?? real.BACKUP_DUE_HOUR_UTC;
    },
  };
});

let store: Store;
let pauses: number[];
let errorLog: ReturnType<typeof vi.spyOn>;

const kvWith = (count: number, more: Partial<KVNamespace> = {}) =>
  ({
    list: async ({ prefix }: KVNamespaceListOptions) => ({
      keys:
        prefix === 'example.com:'
          ? Array.from({ length: count }, (_, i) => ({ name: `${prefix}/${i}` }))
          : [],
      list_complete: true,
    }),
    get: async (keys: string[]) => new Map(keys.map(key => [key, '{"a":1}'])),
    ...more,
  }) as unknown as KVNamespace;
/** Take this night for the test, with an empty bucket and the clock a minute after its due time. */
function takeNight(date: string): void {
  DAY = date;
  DUE = dueAt(date);
  ARCHIVE = backupArchiveKey(date);
  MANIFEST = backupManifestKey(date);
  vi.setSystemTime(DUE + 60_000);
  store = new Store(new Date(DUE + 30_000));
}
const night = (count = 2, bucket = bucketOn(store), kv = kvWith(count)) =>
  handleScheduled({ BACKUP_BUCKET: bucket, ROUTES: kv } as unknown as Bindings, DUE);
const health = async (bucket = bucketOn(store)) => {
  const report = await checkBackupHealth(bucket, { minExpectedRoutes: 0 });
  return { status: report.status, issues: report.issues.map(({ message }) => message) };
};
const storedManifest = async () => JSON.parse((await store.get(MANIFEST)?.text()) ?? 'null');

/** The two files as v1.61.0 stored them; what is named differs, or is not there. */
async function storeOld(
  date: string,
  {
    counts = 2 as number | null,
    routeCount = '2' as string | null,
    skipped = '0' as string | null,
    runId = 'run' as string | null,
    text = textOf(2),
  } = {},
) {
  const at = new Date(dueAt(date) + 5_000);
  const bytes = new Uint8Array(await gzipCompress(text));
  const sha256 = await crypto.subtle.digest('SHA-256', bytes);
  const customMetadata = {
    date,
    type: 'kv-routes',
    ...(routeCount !== null && { routeCount }),
    ...(skipped !== null && { skippedNotJson: skipped, skippedOverLineLimit: '0' }),
    ...(runId !== null && { runId }),
  };
  store.objects.set(backupArchiveKey(date), {
    bytes,
    options: { customMetadata, sha256 },
    uploaded: at,
  });
  if (counts === null) return;
  const manifest = {
    version: '2.0.0',
    timestamp: at.getTime() + 300,
    date,
    kv: {
      domains: [],
      totalRoutes: counts,
      file: backupArchiveKey(date),
      skippedNotJson: 0,
      skippedOverLineLimit: 0,
      skippedOverLineLimitKeys: [],
      runId: 'run',
    },
  };
  store.objects.set(backupManifestKey(date), {
    bytes: new TextEncoder().encode(JSON.stringify(manifest)),
    options: {},
    uploaded: at,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  takeNight('20270105');
  pauses = [];
  skipPauses(pauses);
  for (const level of ['log', 'warn'] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const change = (
  key: string,
  edit: (object: NonNullable<ReturnType<Store['objects']['get']>>) => object,
) => {
  const object = store.objects.get(key);
  if (object) store.objects.set(key, { ...object, ...edit(object) });
};

const editManifest = (edit: (manifest: { kv: object }) => object) =>
  change(MANIFEST, ({ bytes }) => ({
    bytes: new TextEncoder().encode(
      JSON.stringify(edit(JSON.parse(new TextDecoder().decode(bytes)))),
    ),
  }));

/** The manifest with spaces after it, so that half of its bytes are a whole manifest. */
const padManifest = () =>
  change(MANIFEST, ({ bytes }) => ({
    bytes: new Uint8Array(2 * bytes.byteLength).fill(0x20).map((space, at) => bytes[at] ?? space),
  }));

/** The bucket, whose looks at a file go as `hows` says, one after the other. */
const looking = (...hows: How[]) =>
  bucketOn(store, async call => (call === 'head' ? (hows.shift() ?? 'go') : 'go'));

/** The bucket's own put, watched. */
const lockedPut = () =>
  vi.fn<(...args: Parameters<Store['put']>) => Promise<R2Object | null>>(async (...args) =>
    store.put(...args),
  );

const down = async () => {
  throw new Error('KV down');
};
// The same name in two listings: a fault in what is stored, which no retry can help
const twice = async () => ({ keys: [{ name: 'example.com:/a' }], list_complete: true });

describe('a run that finds the night', () => {
  it('stores nothing over it and returns its manifest, without reading KV', async () => {
    const first = await night(2);
    const kv = { list: vi.fn<() => never>(), get: vi.fn<() => never>() };
    const again = await night(1, bucketOn(store), kv as unknown as KVNamespace);
    expect(again).toMatchObject({ success: true, manifest: first.manifest });
    expect(first.manifest?.kv.totalRoutes).toBe(2);
    expect(store.writes).toEqual([ARCHIVE, MANIFEST]);
    expect(kv.list).not.toHaveBeenCalled();
  });

  it('makes the manifest that is missing, from the archive and with its time', async () => {
    const first = await night(2);
    store.objects.delete(MANIFEST);
    vi.setSystemTime(DUE + 3 * 60 * 60 * 1000);
    expect((await night(1)).success).toBe(true);
    const { kv, ...rest } = await storedManifest();
    // Of the domains the archive has records of, whichever are served today
    expect(kv.domains).toEqual(['example.com']);
    const { domains } = first.manifest?.kv ?? {};
    expect({ ...rest, kv: { ...kv, domains, skippedOverLineLimitKeys: [] } }).toEqual({
      ...first.manifest,
      timestamp: DUE + 30_000,
    });
    // The archive names how many were over the limit, not which: that is in the first run's log
    expect(kv).not.toHaveProperty('skippedOverLineLimitKeys');
  });

  it('completes a night that an earlier version stored', async () => {
    await storeOld(DAY, { counts: null, skipped: null, runId: null });
    expect((await night()).success).toBe(true);
    const { kv } = await storedManifest();
    const bytes = store.objects.get(ARCHIVE)?.bytes ?? new Uint8Array();
    const sha256 = hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    // How many records it left out it does not say, so nor does its manifest
    expect(kv).toMatchObject({ totalRoutes: 2, file: ARCHIVE, sha256 });
    expect(kv).not.toHaveProperty('skippedNotJson');
    expect(kv).not.toHaveProperty('skippedLargeNumber');
    expect(kv).not.toHaveProperty('runId');
    expect(await health()).toEqual({ status: 'healthy', issues: [] });
  });

  it('accepts an old one whose manifest names no checksum, or whose archive names no count', async () => {
    await storeOld(DAY);
    expect(await night()).toMatchObject({ success: true, manifest: { kv: { totalRoutes: 2 } } });
    await storeOld(DAY, { routeCount: null, skipped: null, runId: null });
    expect((await night()).success).toBe(true);
    expect(store.writes).toEqual([]);
  });

  const { storedArchive, storedEarly, storedManifest: badManifest } = BACKUP_ERRORS;
  it.each<[string, string, () => unknown]>([
    [
      'its archive is damaged',
      storedArchive,
      () => change(ARCHIVE, () => ({ bytes: new Uint8Array([1, 2]) })),
    ],
    [
      'its archive is empty',
      storedArchive,
      () => change(ARCHIVE, () => ({ bytes: new Uint8Array() })),
    ],
    [
      'its archive is of another night',
      storedArchive,
      () =>
        change(ARCHIVE, ({ options }) => ({
          options: { ...options, customMetadata: { ...options.customMetadata, date: '20270104' } },
        })),
    ],
    [
      'nothing names a count',
      storedArchive,
      () => {
        store.objects.clear();
        return storeOld(DAY, { counts: null, routeCount: null });
      },
    ],
    [
      'its manifest is no JSON',
      badManifest,
      () => change(MANIFEST, () => ({ bytes: new Uint8Array([1, 2]) })),
    ],
    [
      'its manifest names another archive',
      badManifest,
      () => editManifest(m => ({ ...m, kv: { ...m.kv, sha256: 'a'.repeat(64) } })),
    ],
    [
      'its manifest names no checksum',
      badManifest,
      () => editManifest(m => ({ ...m, kv: { ...m.kv, sha256: undefined } })),
    ],
    [
      'its manifest names another count',
      badManifest,
      () => editManifest(m => ({ ...m, kv: { ...m.kv, totalRoutes: 3 } })),
    ],
    [
      'its manifest names another number of skipped records',
      badManifest,
      () => editManifest(m => ({ ...m, kv: { ...m.kv, skippedNotJson: 1 } })),
    ],
    [
      'its manifest names another run',
      badManifest,
      () => editManifest(m => ({ ...m, kv: { ...m.kv, runId: 'another' } })),
    ],
    [
      'its manifest leaves out what a run of today names',
      badManifest,
      () => editManifest(m => ({ ...m, kv: { ...m.kv, skippedLargeNumber: undefined } })),
    ],
    [
      'only its manifest names what a run of today names',
      badManifest,
      async () => {
        await storeOld(DAY);
        editManifest(m => ({ ...m, kv: { ...m.kv, skippedLargeNumber: 0 } }));
      },
    ],
    // Nothing is written that the next look would refuse
    [
      'its archive leaves out one of the things a run of today names, and has no manifest',
      storedArchive,
      () => {
        store.objects.delete(MANIFEST);
        change(ARCHIVE, ({ options }) => {
          const { runId: _runId, ...customMetadata } = options.customMetadata ?? {};
          return { options: { ...options, customMetadata } };
        });
      },
    ],
    [
      'a number in its archive cannot be kept',
      storedArchive,
      () =>
        storeOld(DAY, { text: '{"key":"a:/1","value":{"n":[1e999]}}\n{"key":"a:/2","value":2}' }),
    ],
    [
      'its archive was stored before it was due',
      storedEarly,
      () => change(ARCHIVE, () => ({ uploaded: new Date(DUE - CLOCK_ALLOWANCE_MS - 1) })),
    ],
  ])('fails for good when %s, and replaces nothing', async (_what, error, spoil) => {
    await night(2);
    await spoil();
    const before = new Map(store.objects);
    store.writes.length = 0;
    expect(await night(2)).toMatchObject({ success: false, error });
    expect(new Map(store.objects)).toEqual(before);
    expect(store.writes).toEqual([]);
  });

  it.each([
    ['another count', { counts: 3 }],
    ['another number of skipped records', { skipped: '1' }],
    ['another run', { runId: 'another' }],
  ])('fails for good when an old manifest names %s than its archive', async (_what, options) => {
    await storeOld(DAY, options);
    expect(await night()).toMatchObject({ error: badManifest });
    expect((await health()).status).toBe('critical');
  });

  it('stores nothing before its night is due, less 5 minutes, and reads nothing', async () => {
    const kv = { list: vi.fn<() => never>(), get: vi.fn<() => never>() } as unknown as KVNamespace;
    vi.setSystemTime(DUE - CLOCK_ALLOWANCE_MS - 1);
    const bucket = looking();
    const head = vi.spyOn(bucket, 'head');
    expect(await night(2, bucket, kv)).toMatchObject({
      success: false,
      error: 'The backup of this night is not due yet: nothing was stored',
    });
    expect(store.writes).toEqual([]);
    expect(kv.list).not.toHaveBeenCalled();
    expect(head).not.toHaveBeenCalled();
    vi.setSystemTime(DUE - CLOCK_ALLOWANCE_MS);
    expect((await night(2)).success).toBe(true);
  });

  it('takes an archive from just before the due time for its own', async () => {
    await night(2);
    change(ARCHIVE, () => ({ uploaded: new Date(DUE - CLOCK_ALLOWANCE_MS) }));
    expect((await night(2)).success).toBe(true);
    expect(await health()).toEqual({ status: 'healthy', issues: [] });
  });

  it('keeps the archive it stored beside a manifest that was left over, and says so', async () => {
    await night(2);
    store.objects.delete(ARCHIVE);
    expect(await night(3)).toMatchObject({ success: false, error: badManifest });
    expect(store.objects.has(ARCHIVE)).toBe(true);
    expect((await health()).status).toBe('critical');
  });

  it.each(['fail', 'short'] as const)(
    'can be tried again when the read of the archive goes %s',
    async how => {
      await night(2);
      const bucket = bucketOn(store, async (call, key) =>
        call === 'get' && key === ARCHIVE ? how : 'go',
      );
      expect(await night(2, bucket)).toMatchObject({
        success: false,
        error: 'Backup archive could not be read',
      });
      expect(await night(2)).toMatchObject({
        success: true,
        manifest: { kv: { totalRoutes: 2 } },
      });
      expect(store.writes).toEqual([ARCHIVE, MANIFEST]);
    },
  );

  it('takes no part of a manifest for the whole, also when it reads as one', async () => {
    await night(2);
    padManifest();
    const bucket = bucketOn(store, async (call, key) =>
      call === 'get' && key === MANIFEST ? 'short' : 'go',
    );
    expect(await night(2, bucket)).toMatchObject({
      success: false,
      error: 'Backup archive could not be read',
    });
    expect(await health(bucket)).toEqual({
      status: 'critical',
      issues: [HEALTH_R2_ERRORS.manifest, HEALTH_UNVERIFIABLE],
    });
    expect(await health()).toEqual({ status: 'healthy', issues: [] });
  });

  it('finds it behind a bucket lock, whose answer is an error, when its first looks fail', async () => {
    store = new Store(new Date(DUE), 'daily/');
    await night(2);
    const put = lockedPut();
    const bucket = { ...looking('fail', 'fail'), put } as unknown as R2Bucket;
    expect(await night(1, bucket)).toMatchObject({
      success: true,
      manifest: { kv: { totalRoutes: 2 } },
    });
    expect(put).toHaveBeenCalledOnce();
    await expect(put.mock.results[0]?.value).rejects.toThrow('locked');
  });

  it('looks once more when its first look fails, and does not read KV then', async () => {
    await night(2);
    const kv = { list: vi.fn<() => never>(), get: vi.fn<() => never>() };
    const again = await night(1, looking('fail'), kv as unknown as KVNamespace);
    expect(again).toMatchObject({ success: true, manifest: { kv: { totalRoutes: 2 } } });
    expect(kv.list).not.toHaveBeenCalled();
  });

  it.each([
    ['KV is down', down],
    ['KV holds what cannot be backed up', twice],
  ])('completes it when no look was answered and %s', async (_what, list) => {
    await night(2);
    store.objects.delete(MANIFEST);
    const kv = kvWith(1, { list } as never);
    expect((await night(1, looking('fail', 'fail'), kv)).success).toBe(true);
    expect((await storedManifest()).kv.totalRoutes).toBe(2);
  });

  it('completes it when another run stored it after the first look and stopped', async () => {
    const other = bucketOn(store, async (call, key) =>
      call === 'put' && key === MANIFEST ? 'fail' : 'go',
    );
    let stopped: Awaited<ReturnType<typeof night>> | null = null;
    const list = async () => {
      stopped ??= await night(2, other);
      throw new Error('KV down');
    };
    expect(await night(3, bucketOn(store), kvWith(3, { list } as never))).toMatchObject({
      success: true,
      manifest: { kv: { totalRoutes: 2 } },
    });
    expect(stopped).toMatchObject({ success: false });
    expect(store.writes).toEqual([ARCHIVE, MANIFEST]);
  });

  it('finds its second write too when only its answer is lost', async () => {
    for (const file of [ARCHIVE, MANIFEST]) {
      store.objects.clear();
      store.writes.length = 0;
      const hows: How[] = ['fail', 'lost'];
      const bucket = bucketOn(store, async (call, key) =>
        call === 'put' && key === file ? (hows.shift() ?? 'go') : 'go',
      );
      expect((await night(2, bucket)).success).toBe(true);
      expect(store.writes).toEqual([ARCHIVE, MANIFEST]);
    }
  });

  it('judges what it found as ever when its first looks fail', async () => {
    await night(2);
    change(ARCHIVE, () => ({ bytes: new Uint8Array([1, 2]) }));
    expect(await night(2, looking('fail', 'fail'))).toMatchObject({
      error: storedArchive,
    });
    // Nor when it stores the archive itself, beside a manifest that was left over
    store.objects.delete(ARCHIVE);
    expect(await night(3, looking('fail', 'fail'))).toMatchObject({
      error: badManifest,
    });
  });

  it('writes no second time when only the look after a failed write fails', async () => {
    store = new Store(new Date(DUE + 30_000), 'daily/');
    await night(2);
    const put = lockedPut();
    // Its two first looks and the first after the write go unanswered
    const bucket = { ...looking('fail', 'fail', 'fail'), put } as unknown as R2Bucket;
    expect((await night(1, bucket)).success).toBe(true);
    expect(put).toHaveBeenCalledOnce();
  });

  it.each(['archive', 'manifest'] as const)(
    'finds its own write of the %s when the answer is lost',
    async file => {
      const lost = file === 'archive' ? ARCHIVE : MANIFEST;
      const bucket = bucketOn(store, async (call, key) =>
        call === 'put' && key === lost ? 'lost' : 'go',
      );
      expect((await night(2, bucket)).success).toBe(true);
      expect(store.writes).toEqual([ARCHIVE, MANIFEST]);
      // It is there, so nothing is written again
      expect(pauses).toEqual([]);
    },
  );
});

const never = () => new Promise<never>(() => {});

/** Calls that never answer: only their own time limit runs out, not that of the others. */
const stalling = () => {
  let isStalled = false;
  skipPauses([], () => {
    const isOver = isStalled;
    isStalled = false;
    return isOver;
  });
  return () => {
    isStalled = true;
    return never();
  };
};
const reading = (name: string, part: object): R2Bucket => {
  const real = bucketOn(store);
  const get = async (key: string) => {
    const object = await real.get(key);
    return object && key.endsWith(name) ? Object.assign(object, part) : object;
  };
  return { ...real, get } as unknown as R2Bucket;
};

describe('a call that fails or never answers', () => {
  it('a KV read that fails is made again, once', async () => {
    let calls = 0;
    const get = async (keys: string[]) => {
      calls += 1;
      if (calls === 1) throw new Error('KV down');
      return new Map(keys.map(key => [key, '{"a":1}']));
    };
    expect((await night(2, undefined, kvWith(2, { get } as never))).success).toBe(true);
    expect([calls, pauses.length]).toEqual([2, 1]);
    const broken = vi.fn<() => Promise<never>>(async () => {
      throw new Error('KV down');
    });
    store = new Store();
    expect((await night(2, undefined, kvWith(2, { list: broken } as never))).error).toBe(
      BACKUP_FAILED_GENERIC,
    );
    expect(broken).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Promise<{ success: boolean }>]>([
    ['KV listing', () => night(2, undefined, kvWith(2, { list: never } as never))],
    ['KV read', () => night(2, undefined, kvWith(2, { get: never } as never))],
    ['write', () => night(2, { head: async () => null, put: never } as unknown as R2Bucket)],
  ])('a %s without an answer ends the run', async (_what, run) => {
    skipPauses([], () => true);
    expect((await run()).success).toBe(false);
    expect(errorLog.mock.calls.flat().join()).toContain('StorageTimeoutError');
    expect(STORAGE_LIMIT_MS).toBe(30_000);
  });

  it.each<[string, (stall: () => Promise<never>) => R2Bucket, string, string]>([
    [
      'GET',
      stall => ({ ...bucketOn(store), get: stall }) as unknown as R2Bucket,
      'Backup archive could not be read',
      HEALTH_R2_ERRORS.manifest,
    ],
    [
      'manifest body',
      stall => reading('manifest.json', { arrayBuffer: stall, text: stall }),
      'Backup archive could not be read',
      HEALTH_R2_ERRORS.manifest,
    ],
    [
      'archive body',
      stall =>
        reading('.gz', {
          body: { getReader: () => ({ read: stall, cancel: stall }), cancel: stall },
        }),
      'Backup archive could not be read',
      'Backup archive could not be read',
    ],
  ])('a %s that never comes ends the run and health', async (_what, bucket, error, issue) => {
    await night(2);
    const stall = stalling();
    expect(await night(2, bucket(stall))).toMatchObject({ error });
    const report = await health(bucket(stall));
    // Without its manifest the backup cannot be checked at all
    expect(report.status).toBe(issue === HEALTH_R2_ERRORS.manifest ? 'critical' : 'warning');
    expect(report.issues).toContain(issue);
  });

  it('a HEAD that never comes ends too: the run goes on, health says so', async () => {
    await storeEarlier(1);
    const stall = stalling();
    const bucket = { ...bucketOn(store), head: stall } as unknown as R2Bucket;
    expect((await night(2, bucket)).success).toBe(true);
    expect(await health(bucket)).toEqual({
      status: 'warning',
      issues: [HEALTH_R2_ERRORS.earlier],
    });
  });

  it('health does not wait for the end of a body it does not read', async () => {
    await night(2);
    change(ARCHIVE, () => ({ bytes: new Uint8Array() }));
    const stall = stalling();
    const cancel = vi.fn<() => Promise<never>>(stall);
    expect((await health(reading('.gz', { body: { cancel } }))).status).toBe('critical');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('health does not wait for a bucket or for KV', async () => {
    await night(2);
    skipPauses([], () => true);
    const silent = { list: never } as unknown as R2Bucket;
    expect(await health(silent)).toEqual({
      status: 'critical',
      issues: [HEALTH_R2_ERRORS.listing],
    });
    const kv = kvVerifiedArchiveStore({ get: never, put: never } as unknown as KVNamespace);
    expect(await kv.read()).toEqual([]);
    await kv.write([{ key: 'k', etag: 'e', records: 1, inflatedBytes: 1 }]);
  });
});

/** `count` nights before DAY, newest first, each as an earlier version stored it. */
const storeEarlier = async (count: number, options = {}) => {
  for (let back = 1; back <= count; back += 1) await storeOld(dayOf(DUE - back * DAY_MS), options);
};

/** Health with a memory of its own, and the archives whose content it asks for. */
const remembering = () => {
  let known: VerifiedArchive[] = [];
  let writes = 0;
  const verified: VerifiedArchiveStore = {
    read: async () => known,
    write: async archives => {
      known = archives;
      writes += 1;
    },
  };
  const look = async (
    turn: (key: string) => How = () => 'go',
    spoil: (object: R2Object) => object = () => ({}),
  ) => {
    const asked: string[] = [];
    const bucket = bucketOn(store, async (call, key) => {
      if (call !== 'get' || !key.endsWith('.gz')) return 'go';
      asked.push(key.slice(6, 14));
      return turn(key);
    });
    const real = bucket.get.bind(bucket);
    bucket.get = (async (key: string, options?: R2GetOptions) => {
      const object = await (options ? real(key, options) : real(key));
      return object && Object.assign(object, spoil(object));
    }) as typeof bucket.get;
    const report = await checkBackupHealth(bucket, { minExpectedRoutes: 0 }, { verified });
    const bad = report.missedBackups?.map(({ from, state }) => `${from} ${state}`);
    return { asked, bad, issues: report.issues.map(({ message }) => message) };
  };
  return { look, known: () => known, writes: () => writes };
};

/** A body that hands over what no reader does: the scan runs into an error of its own. */
const readNull = async () => ({ done: false, value: null });
const broken = { getReader: () => ({ read: readNull, cancel: async () => {} }) };

/** R2's answer without a body, without the checksum too. */
const bare = (object: R2Object) => ('body' in object ? {} : { checksums: { toJSON: () => ({}) } });

/** KV whose second value of each read has a number too large to keep. */
const large = async (keys: string[]) => new Map(keys.map((key, i) => [key, i ? '1e999' : '1']));

/** These nights as this version stores them, each at its own time. */
async function storeNights(...dates: string[]): Promise<void> {
  const { time } = store;
  for (const date of dates) {
    store.time = new Date(dueAt(date) + 5_000);
    const bindings = { BACKUP_BUCKET: bucketOn(store), ROUTES: kvWith(2) };
    await handleScheduled(bindings as unknown as Bindings, dueAt(date));
  }
  store.time = time;
}

const MISFIT =
  'The two files of the backup do not belong together, or are of another night: check it with the restore drill before relying on it';

describe('health', () => {
  it('has nothing to say of nights from before v1.62.0, before and after the first new one', async () => {
    // The oldest without a manifest or a count
    await storeOld('20260125', { counts: null, routeCount: null, skipped: null, runId: null });
    await storeEarlier(10);
    vi.setSystemTime(DUE - 60 * 60 * 1000);
    expect(await health()).toEqual({ status: 'healthy', issues: [] });
    vi.setSystemTime(DUE + 60_000);
    expect((await night(2)).success).toBe(true);
    expect(await health()).toEqual({ status: 'healthy', issues: [] });
  });

  it.each([
    ['another count', { totalRoutes: 3 }],
    ['another archive', { sha256: 'a'.repeat(64) }],
    ['no checksum', { sha256: undefined }],
    ['another number of skipped records', { skippedNotJson: 1 }],
    ['no number of skipped records', { skippedNotJson: undefined }],
    ['another run', { runId: 'another' }],
    ['no run', { runId: undefined }],
    ['less than its archive', { skippedLargeNumber: undefined }],
  ])('is critical when a new manifest names %s', async (_what, kv) => {
    await night(2);
    const manifest = await storedManifest();
    const bytes = new TextEncoder().encode(
      JSON.stringify({ ...manifest, kv: { ...manifest.kv, ...kv } }),
    );
    store.objects.set(MANIFEST, { bytes, options: {}, uploaded: new Date(DUE) });
    const { status, issues } = await health();
    expect(status).toBe('critical');
    expect(issues).toContain(MISFIT);
  });

  it('is critical when the archive leaves out what its manifest names, or was stored early', async () => {
    await storeOld(DAY);
    expect(await health()).toEqual({ status: 'healthy', issues: [] });
    editManifest(m => ({ ...m, kv: { ...m.kv, skippedLargeNumber: 0 } }));
    expect(await health()).toEqual({ status: 'critical', issues: [MISFIT] });
    store.objects.clear();
    await night(2);
    // The manifest says another time than R2: it does not count
    change(ARCHIVE, () => ({ uploaded: new Date(DUE - CLOCK_ALLOWANCE_MS - 1) }));
    expect(await health()).toEqual({
      status: 'critical',
      issues: ['The archive of the latest backup was stored before it was due: do not rely on it'],
    });
  });

  it('names each of the 7 nights before whose files are damaged or do not go together', async () => {
    takeNight('20270110');
    await storeNights(...Array.from({ length: 9 }, (_, i) => `2027010${i + 1}`));
    await night(2);
    expect(await health()).toEqual({ status: 'healthy', issues: [] });

    const empty = { bytes: new Uint8Array() };
    store.objects.delete(backupArchiveKey('20270102'));
    store.objects.delete(backupArchiveKey('20270103'));
    change(backupManifestKey('20270104'), () => ({ bytes: new Uint8Array([1, 2]) }));
    change(backupArchiveKey('20270105'), ({ options }) => ({
      options: { ...options, customMetadata: { routeCount: '2' } },
    }));
    // Fitting metadata, and content that does not read back
    change(backupArchiveKey('20270106'), () => ({ bytes: new Uint8Array([1, 2]) }));
    change(backupArchiveKey('20270107'), () => empty);
    change(backupManifestKey('20270108'), () => empty);
    const report = await checkBackupHealth(bucketOn(store), { minExpectedRoutes: 0 });
    expect(report.status).toBe('warning');
    // The 2nd is the 8th before the latest
    expect(report.missedBackups?.map(({ from, state }) => [from, state])).toEqual([
      ['20270103', 'unusable'],
      ['20270104', 'unusable'],
      ['20270105', 'unusable'],
      ['20270106', 'unusable'],
      ['20270107', 'unusable'],
      ['20270108', 'incomplete'],
    ]);
    expect(report.issues[0]?.message).toBe(
      'Daily backup for 20270103 is unusable: its two files do not belong together, one is damaged or missing, or the archive was stored before it was due',
    );
  });

  it('takes no early archive for a sound night: it is unusable, and ends no gap', async () => {
    takeNight('20270110');
    await storeNights('20270109', '20270107', '20270105');
    await night(2);
    change(backupArchiveKey('20270109'), ({ uploaded }) => ({
      uploaded: new Date(uploaded.getTime() - 2 * CLOCK_ALLOWANCE_MS),
    }));
    const report = await checkBackupHealth(bucketOn(store), { minExpectedRoutes: 0 });
    expect(report.missedBackups?.map(({ from, state }) => [from, state])).toEqual([
      ['20270106', 'missing'],
      ['20270108', 'missing'],
      ['20270109', 'unusable'],
    ]);
  });

  it('reads two earlier archives in a call, saves once, and reads a sound one once', async () => {
    takeNight('20270110');
    await storeNights('20270109', '20270108', '20270107', '20270106', '20270105');
    await night(2);
    const health7 = remembering();
    const known = () => health7.known().map(({ key }) => key.slice(6, 14));
    expect(await health7.look()).toMatchObject({
      asked: ['20270110', '20270109', '20270108'],
      bad: [],
      issues: [],
    });
    expect([health7.writes(), known()]).toEqual([1, ['20270110', '20270109', '20270108']]);
    // Only the latest is asked for again, on condition that it changed
    expect((await health7.look()).asked).toEqual(['20270110', '20270107', '20270106']);
    expect((await health7.look()).asked).toEqual(['20270110', '20270105']);
    expect((await health7.look()).asked).toEqual(['20270110']);
    expect(health7.writes()).toBe(3);
    // The next night: it takes its own place, and the oldest goes only past the 7th
    vi.setSystemTime(dueAt('20270113') + 60_000);
    await storeNights('20270111', '20270112', '20270113');
    expect((await health7.look()).asked).toEqual(['20270113', '20270112', '20270111']);
    expect(known().toSorted()).toEqual(Array.from({ length: 8 }, (_, i) => `${20270106 + i}`));
  });

  it('writes once a call, so that a KV that refuses quick writes keeps all it found', async () => {
    takeNight('20270105');
    await storeEarlier(7);
    const many = `${dayOf(DUE - 4 * DAY_MS)}`;
    await storeOld(many, { counts: 5, routeCount: '5', text: textOf(5) });
    await night(2);
    let known: VerifiedArchive[] = [];
    let last = 0;
    const verified: VerifiedArchiveStore = {
      read: async () => known,
      // One write a second for a key; the clock stands still during a call
      write: async archives => {
        if (Date.now() - last < 1000) return;
        last = Date.now();
        known = archives;
      },
    };
    const read = new Set<string>();
    const issues: string[] = [];
    // One call a night, as after each run
    for (let later = 0; later < 4; later += 1) {
      const date = dayOf(DUE + later * DAY_MS);
      vi.setSystemTime(dueAt(date) + 60_000);
      if (later > 0) await storeNights(date);
      const report = await checkBackupHealth(
        bucketOn(store),
        { minExpectedRoutes: 0 },
        { verified },
      );
      for (const { key } of known) read.add(key.slice(6, 14));
      issues.push(...report.issues.map(({ message }) => message));
    }
    // The oldest two went past the seventh place before their turn
    for (let back = 1; back <= 5; back += 1) expect(read).toContain(dayOf(DUE - back * DAY_MS));
    expect(issues).toContain(
      `The latest backup holds 2 records, and that of ${many} 5: check whether records were lost`,
    );
  });

  it('reads a damaged archive each time, and keeps nothing of it', async () => {
    takeNight('20270110');
    await storeNights('20270109', '20270108');
    await night(2);
    const junk = backupArchiveKey('20270108');
    const whole = store.objects.get(junk);
    change(junk, () => ({ bytes: new Uint8Array([1, 2]) }));
    const health7 = remembering();
    const bad = ['20270108 unusable'];
    expect(await health7.look()).toMatchObject({ bad });
    expect(await health7.look()).toMatchObject({ asked: ['20270110', '20270108'], bad });
    expect(health7.known().map(({ key }) => key)).not.toContain(junk);
    if (whole) store.objects.set(junk, whole);
    expect(await health7.look()).toMatchObject({ asked: ['20270110', '20270108'], bad: [] });
    expect((await health7.look()).asked).toEqual(['20270110']);
    // The same content under another count is not the archive that was read
    change(junk, ({ options }) => ({
      options: { ...options, customMetadata: { ...options.customMetadata, routeCount: '3' } },
    }));
    change(backupManifestKey('20270108'), ({ bytes }) => ({
      bytes: new TextEncoder().encode(
        new TextDecoder().decode(bytes).replace('"totalRoutes": 2', '"totalRoutes": 3'),
      ),
    }));
    expect(await health7.look()).toMatchObject({ asked: ['20270110', '20270108'], bad });
  });

  it('reads the latest again when its record is of another count', async () => {
    await night(2);
    const health7 = remembering();
    await health7.look();
    change(ARCHIVE, ({ options }) => ({
      options: { ...options, customMetadata: { ...options.customMetadata, routeCount: '3' } },
    }));
    const { asked, issues } = await health7.look();
    expect(asked).toEqual([DAY, DAY]);
    expect(issues).toContain(BACKUP_ERRORS.countMismatch);
  });

  it('asks the archive itself for a checksum that a HEAD leaves out', async () => {
    takeNight('20270110');
    await storeNights('20270109');
    await night(2);
    const real = bucketOn(store);
    const without = (call: 'head' | 'get') => async (key: string) => {
      const object = await real[call](key);
      if (!object || !key.includes('20270109')) return object;
      return Object.assign(object, { checksums: { toJSON: () => ({}) } });
    };
    const missed = async (more: object) => {
      const bucket = { ...real, ...more } as unknown as R2Bucket;
      const report = await checkBackupHealth(bucket, { minExpectedRoutes: 0 });
      return report.missedBackups?.map(({ from, state }) => `${from} ${state}`);
    };
    expect(await missed({ head: without('head') })).toEqual([]);
    // It names none either: no run of this version stored it so
    const both = { head: without('head'), get: without('get') };
    expect(await missed(both)).toEqual(['20270109 unusable']);
  });

  it('reads an archive that it knows when a HEAD leaves out the checksum', async () => {
    takeNight('20270110');
    await storeNights('20270109');
    await night(2);
    const health7 = remembering();
    await health7.look();
    const real = bucketOn(store);
    const asked: string[] = [];
    const bucket = {
      ...real,
      head: async (key: string) => {
        const object = await real.head(key);
        return object && Object.assign(object, bare(object));
      },
      get: async (key: string, options?: R2GetOptions) => {
        if (key.endsWith('.gz')) asked.push(key.slice(6, 14));
        return options ? real.get(key, options) : real.get(key);
      },
    } as unknown as R2Bucket;
    const write = vi.fn<VerifiedArchiveStore['write']>(async () => {});
    const verified = { read: async () => health7.known(), write };
    const report = await checkBackupHealth(bucket, { minExpectedRoutes: 0 }, { verified });
    expect(report).toMatchObject({ status: 'healthy', missedBackups: [] });
    expect(asked).toEqual(['20270110', '20270109']);
    // Nothing new was found
    expect(write).not.toHaveBeenCalled();
  });

  it('calls an earlier archive that was overwritten unusable, whatever was known of it', async () => {
    takeNight('20270110');
    await storeNights('20270109', '20270108', '20270107');
    await night(2);
    const health7 = remembering();
    for (let call = 0; call < 2; call += 1) expect((await health7.look()).bad).toEqual([]);
    // A plain put: no metadata, no SHA-256
    change(backupArchiveKey('20270109'), () => ({ options: {} }));
    // As many records and the same metadata, and other bytes under another ETag
    const other = textOf(2).replace('"value":1', '"value":7');
    const bytes = new Uint8Array(await gzipCompress(other));
    change(backupArchiveKey('20270108'), () => ({ bytes: bytes.slice(0, -4) }));
    expect(await health7.look()).toMatchObject({
      asked: ['20270110', '20270108'],
      bad: ['20270108 unusable', '20270109 unusable'],
    });
  });

  it('reads the latest without a condition when the bucket refuses the one it kept', async () => {
    await night(2);
    const health7 = remembering();
    await health7.look();
    const real = bucketOn(store);
    const asked: (R2GetOptions | undefined)[] = [];
    const get = async (key: string, options?: R2GetOptions) => {
      if (key === ARCHIVE) asked.push(options);
      if (options) throw new TypeError('Conditional ETag should not be wrapped in quotes');
      return real.get(key);
    };
    const verified = { read: async () => health7.known(), write: async () => {} };
    const report = await checkBackupHealth(
      { ...real, get } as unknown as R2Bucket,
      { minExpectedRoutes: 0 },
      { verified },
    );
    expect(report).toMatchObject({ status: 'healthy', checks: { contentVerified: true } });
    const [{ etag }] = health7.known();
    expect(asked).toEqual([{ onlyIf: { etagDoesNotMatch: etag } }, undefined]);
  });

  it('reads the latest in full when the answer without a body leaves out the checksum', async () => {
    await night(2);
    const health7 = remembering();
    await health7.look();
    expect(await health7.look(undefined, bare)).toMatchObject({ asked: [DAY, DAY], issues: [] });
    expect(await health7.look()).toMatchObject({ asked: [DAY], issues: [] });
  });

  it('keeps nothing of an archive that R2 did not hand over', async () => {
    takeNight('20270110');
    await storeNights('20270109', '20270108', '20270107');
    await night(2);
    const health7 = remembering();
    for (const how of ['fail', 'short'] as const) {
      const failed = await health7.look(key => (key.includes('20270109') ? how : 'go'));
      // One that fails is enough: the others wait for the next time
      expect(failed).toMatchObject({
        asked: ['20270110', '20270109'],
        bad: [],
        issues: [HEALTH_R2_ERRORS.earlier],
      });
      expect(health7.known().map(({ key }) => key)).toEqual([ARCHIVE]);
    }
    for (let call = 0; call < 2; call += 1) {
      expect(await health7.look()).toMatchObject({ bad: [], issues: [] });
    }
    expect(health7.known()).toHaveLength(4);
  });

  it('takes a failure of the check itself for no result', async () => {
    takeNight('20270110');
    await storeNights('20270109', '20270108');
    await night(2);
    const health7 = remembering();
    const failed = await health7.look(undefined, object =>
      object.key.includes('20270109') ? { body: broken } : {},
    );
    expect(failed).toMatchObject({
      asked: ['20270110', '20270109', '20270108'],
      bad: [],
      issues: [HEALTH_R2_ERRORS.earlier],
    });
    expect(health7.known()).toHaveLength(2);
    expect(await health7.look()).toMatchObject({ asked: ['20270110', '20270109'], issues: [] });
    // The latest reports it as before
    expect(await health(reading('.gz', { body: broken }))).toMatchObject({
      status: 'critical',
      issues: expect.arrayContaining([BACKUP_ERRORS.content]),
    });
  });

  it('keeps an old archive that names no count with that of its manifest, and goes on', async () => {
    takeNight('20261231');
    for (const back of [30, 29, 28]) await storeOld(`202612${back}`, { routeCount: null });
    await storeOld('20261227', { routeCount: null, counts: 3 });
    await night(2);
    const health7 = remembering();
    expect(await health7.look()).toMatchObject({ asked: ['20261231', '20261230', '20261229'] });
    expect(await health7.look()).toMatchObject({
      asked: ['20261231', '20261228', '20261227'],
      bad: ['20261227 unusable'],
    });
    // Its manifest names another count now: what was found does not count for that
    await storeOld('20261230', { routeCount: null, counts: 3 });
    expect(await health7.look()).toMatchObject({
      asked: ['20261231', '20261230', '20261227'],
      bad: ['20261227 unusable', '20261230 unusable'],
    });
  });

  it('compares the latest with what was found in an archive that names no count', async () => {
    takeNight('20261231');
    await storeOld('20261230', { routeCount: null, counts: 5, text: textOf(5) });
    await night(2);
    const loss =
      'The latest backup holds 2 records, and that of 20261230 5: check whether records were lost';
    const health7 = remembering();
    // When it is read, and when it is known
    for (let call = 0; call < 2; call += 1) expect((await health7.look()).issues).toEqual([loss]);
  });

  it('says on its own how many records were left out for a number too large', async () => {
    await night(2, undefined, kvWith(2, { get: large } as never));
    expect((await storedManifest()).kv).toMatchObject({ skippedNotJson: 0, skippedLargeNumber: 1 });
    expect(await health()).toEqual({
      status: 'warning',
      issues: ['The backup left out 1 record(s) with a number too large to keep'],
    });
    // The manifest that is made from the archive names it too
    store.objects.delete(MANIFEST);
    expect((await night()).manifest?.kv.skippedLargeNumber).toBe(1);
  });

  it('warns when the latest holds less than half of the largest of the week before', async () => {
    takeNight('20261231');
    await storeEarlier(7);
    await storeOld('20261227', { counts: 5, routeCount: '5', text: textOf(5) });
    await storeOld('20261223', { counts: 99, routeCount: '99', text: textOf(99) });
    await night(2);
    const loss =
      'The latest backup holds 2 records, and that of 20261227 5: check whether records were lost';
    const health7 = remembering();
    // Not before the content of that night was read
    expect((await health7.look()).issues).toEqual([]);
    expect((await health7.look()).issues).toEqual([loss]);
    // Nor with a night that cannot be used, whatever it names
    await storeOld('20261227', { counts: 99, routeCount: '99' });
    expect((await health7.look()).issues).toEqual([
      expect.stringContaining('20261227 is unusable'),
    ]);
    await storeOld('20261227', { counts: 4, routeCount: '4', text: textOf(4) });
    expect((await health7.look()).issues).toEqual([]);
  });

  it('says so when R2 does not answer for an earlier night, and still says what else is wrong', async () => {
    takeNight('20261231');
    await storeEarlier(3);
    await storeOld('20261229', { counts: 9, routeCount: '9', text: textOf(9) });
    await night(2);
    const bucket = bucketOn(store, async (call, key) =>
      call === 'head' && key === backupArchiveKey('20261230') ? 'fail' : 'go',
    );
    const { status, issues } = await health(bucket);
    expect(status).toBe('warning');
    expect(issues).toEqual([
      HEALTH_R2_ERRORS.earlier,
      'The latest backup holds 2 records, and that of 20261229 9: check whether records were lost',
    ]);
  });

  it('asks only what is wrong with the latest where no backup is scheduled', async () => {
    await storeOld('20240101');
    await night(2);
    vi.setSystemTime(DUE + 9 * DAY_MS);
    const report = await checkBackupHealth(bucketOn(store), {
      minExpectedRoutes: 0,
      dailyBackupScheduled: false,
    });
    expect(report.issues).toEqual([]);
    // From before it was due by its own word: it is not the run's, here neither
    change(ARCHIVE, () => ({ uploaded: new Date(DUE - CLOCK_ALLOWANCE_MS - 1) }));
    const early = await checkBackupHealth(bucketOn(store), {
      minExpectedRoutes: 0,
      dailyBackupScheduled: false,
    });
    expect(early.status).toBe('critical');
    expect(early.issues.map(({ message }) => message)).toEqual([
      'The archive of the latest backup was stored before it was due: do not rely on it',
    ]);
  });
});

/** These nights as this version stored them while the backup was due at this hour. */
async function storeUnder(dueHour: number, ...dates: string[]): Promise<void> {
  await storeNights(...dates);
  for (const date of dates) {
    const due = dayStart(date) + dueHour * HOUR_MS;
    const uploaded = new Date(due + 5_000);
    change(backupArchiveKey(date), ({ options }) => ({
      options: { ...options, customMetadata: { ...options.customMetadata, dueAt: String(due) } },
      uploaded,
    }));
    change(backupManifestKey(date), ({ bytes }) => {
      const manifest = JSON.parse(new TextDecoder().decode(bytes));
      const text = JSON.stringify({ ...manifest, timestamp: due + 5_300 });
      return { bytes: new TextEncoder().encode(text), uploaded };
    });
  }
}

/** Let R2 name another time for the archive under test. */
const redate = (at: number) => change(ARCHIVE, () => ({ uploaded: new Date(at) }));

const WEEK = Array.from({ length: 8 }, (_, i) => `2027010${i + 1}`);
const GOOD = { status: 'healthy', issues: [] };

/** Health at these times of day, each with the day. */
const healthAt = async (...times: string[]) => {
  const reports: unknown[] = [];
  for (const time of times) {
    vi.setSystemTime(Date.parse(time));
    reports.push(await health());
  }
  return reports;
};

// It is due at 20:00 now. The nights before were stored under another hour
describe('the hour of the backup is moved', () => {
  beforeEach(() => {
    hour.now = 20;
    takeNight('20270105');
  });
  afterEach(() => {
    hour.now = null;
  });

  it('to a later one: no alert, and the run of the day keeps what it has', async () => {
    takeNight('20270109');
    await storeUnder(3, ...WEEK, DAY);
    expect(await healthAt('2027-01-09T10:00Z', '2027-01-09T19:59Z', '2027-01-09T20:02Z')).toEqual([
      GOOD,
      GOOD,
      GOOD,
    ]);
    vi.setSystemTime(DUE + 60_000);
    expect(await night(5)).toMatchObject({ success: true, manifest: { kv: { totalRoutes: 2 } } });
    // Until the first run at the new hour that stores a backup, 41 hours after the last one
    expect(await healthAt('2027-01-09T21:30Z', '2027-01-10T05:30Z', '2027-01-10T21:00Z')).toEqual([
      GOOD,
      GOOD,
      GOOD,
    ]);
    vi.setSystemTime(Date.parse('2027-01-10T21:00:01Z'));
    expect((await health()).issues).toContain('Daily backup for 20270110 is late or missing');
    await storeNights('20270110');
    expect(await healthAt('2027-01-10T21:01Z', '2027-01-11T20:30Z')).toEqual([GOOD, GOOD]);
  });

  it('to an earlier one that has passed: no alert, and the day of the move is not missed', async () => {
    takeNight('20270110');
    await storeUnder(23, ...WEEK);
    // Moved on the 9th, after 20:00: that night has no run
    expect(await healthAt('2027-01-09T21:30Z', '2027-01-09T23:59Z', '2027-01-10T19:59Z')).toEqual([
      GOOD,
      GOOD,
      GOOD,
    ]);
    vi.setSystemTime(Date.parse('2027-01-10T21:00:01Z'));
    expect((await health()).issues).toContain('Daily backup for 20270110 is late or missing');
    await storeNights(DAY);
    expect(await healthAt('2027-01-10T21:01Z', '2027-01-11T20:30Z')).toEqual([GOOD, GOOD]);
    // The check after a run knows the names of the folders only, not when a night was due
    vi.setSystemTime(DUE + 60_000);
    const config = { minExpectedRoutes: 0 };
    const afterRun = await checkBackupHealth(bucketOn(store), config, { onlyNight: DAY });
    expect(afterRun.issues.map(({ message }) => message)).toEqual([
      'Daily backup for 20270109 is missing',
    ]);
  });

  it('asks a HEAD for the hour of an archive that cannot be read, and is quiet without one', async () => {
    takeNight('20270109');
    await storeUnder(23, ...WEEK);
    const real = bucketOn(store);
    const fails = async (key: string) => {
      if (key === backupArchiveKey('20270108')) throw new Error('R2 down');
      return real.get(key);
    };
    const looks = async (time: string, more: object = {}) => {
      vi.setSystemTime(Date.parse(time));
      const { issues } = await health({ ...real, get: fails, ...more } as unknown as R2Bucket);
      return issues;
    };
    const unread = 'Backup archive could not be read';
    // The hour was moved from 23 to 20 on the 9th, too late for that night
    expect(await looks('2027-01-10T19:00Z')).toEqual([unread]);
    expect(await looks('2027-01-10T22:30Z')).toHaveLength(3);
    const head = async (key: string) => {
      if (key === backupArchiveKey('20270108')) throw new Error('R2 down');
      return real.head(key);
    };
    expect(await looks('2027-01-10T22:30Z', { head })).toEqual([unread]);
  });

  it('still names an archive that was early or late by its own hour', async () => {
    takeNight('20270109');
    await storeUnder(3, DAY);
    vi.setSystemTime(Date.parse('2027-01-09T10:00Z'));
    redate(Date.parse('2027-01-09T02:54:59Z'));
    expect((await health()).status).toBe('critical');
    redate(Date.parse('2027-01-09T04:15:01Z'));
    expect((await health()).issues).toEqual([
      expect.stringMatching(/^Backup for 20270109 was stored 1\.3 hours after it was due/),
    ]);
  });

  it.each(['', 'soon', '-1', '1e12', `${Date.UTC(2027, 0, 8)}`, `${Date.UTC(2027, 0, 10)}`])(
    'a due time that is not of the day (%j) does not count',
    async dueAtText => {
      takeNight('20270109');
      await night(2);
      change(ARCHIVE, ({ options }) => ({
        options: { ...options, customMetadata: { ...options.customMetadata, dueAt: dueAtText } },
        uploaded: new Date(DUE - CLOCK_ALLOWANCE_MS - 1),
      }));
      expect((await health()).status).toBe('critical');
    },
  );

  it('takes today’s hour for an archive on time that names a due time of the next day', async () => {
    await night(2);
    const next = String(dayStart(DAY) + DAY_MS);
    change(ARCHIVE, ({ options }) => ({
      options: { ...options, customMetadata: { ...options.customMetadata, dueAt: next } },
    }));
    expect(await health()).toEqual(GOOD);
  });

  it('does not call a night of an earlier version early or late, but one from before its day', async () => {
    await storeOld(DAY);
    for (const hours of [-20, -10, 3]) {
      redate(DUE + hours * HOUR_MS);
      expect(await health()).toEqual(GOOD);
      expect((await night(2)).success).toBe(true);
    }
    redate(dayStart(DAY) - CLOCK_ALLOWANCE_MS - 1);
    expect((await health()).status).toBe('critical');
    expect(await night(2)).toMatchObject({ error: BACKUP_ERRORS.storedEarly });
  });
});

it('judges its own archive by the time R2 gives it, before it writes the manifest', async () => {
  store = new Store(new Date(DUE - CLOCK_ALLOWANCE_MS - 1));
  expect(await night(2)).toMatchObject({ success: false, error: BACKUP_ERRORS.storedEarly });
  expect(store.writes).toEqual([ARCHIVE]);
});

it.each([
  ['no date', { date: undefined }],
  ['a number of large numbers that is none', { skippedLargeNumber: 'x' }],
])('refuses an archive of today with %s, with a manifest and without', async (_what, wrong) => {
  await night(2);
  change(ARCHIVE, ({ options }) => ({
    options: {
      ...options,
      customMetadata: { ...options.customMetadata, ...wrong } as Record<string, string>,
    },
  }));
  expect((await health()).status).toBe('critical');
  expect(await night(2)).toMatchObject({ error: BACKUP_ERRORS.storedManifest });
  store.objects.delete(MANIFEST);
  expect(await night(2)).toMatchObject({ error: BACKUP_ERRORS.storedArchive });
  expect(store.objects.has(MANIFEST)).toBe(false);
});
