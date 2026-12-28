/**
 * Two backup runs beside each other, in every order and with faults (v1.62.0). Whatever
 * happens, no stored object is ever replaced, a run that reports
 * success leaves a complete backup, and the next run completes the night from the archive
 * that is there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupArchiveKey, backupManifestKey } from '../../src/backup/constants';
import { BACKUP_FAILED_GENERIC } from '../../src/backup/integrity';
import { handleScheduled } from '../../src/backup/scheduled';
import type { Bindings } from '../../src/types';
import { bucketOn, expectComplete, playAll, Store, skipPauses } from './interleave';

const DAY = '20270118';
const DUE = Date.parse('2027-01-18T20:00:00Z');
const ARCHIVE = backupArchiveKey(DAY);
const MANIFEST = backupManifestKey(DAY);
const PREFIX = 'example.com:/';

/** KV with `count` routes and one value that is not JSON; its first `failing` call fails. */
const routes = (count: number, failing: string, value: string): KVNamespace => {
  const names = Array.from({ length: count }, (_, i) => `${PREFIX}${i}`);
  let left = 1;
  const answer = async <T>(call: string, give: () => T): Promise<T> => {
    if (call === failing && left-- > 0) throw new Error('KV down');
    return give();
  };
  return {
    list: ({ prefix }: KVNamespaceListOptions) =>
      answer('list', () => ({
        keys: PREFIX.startsWith(prefix ?? '')
          ? [...names, `${PREFIX}bad`].map(name => ({ name }))
          : [],
        list_complete: true,
      })),
    get: (keys: string[]) =>
      answer('get', () => new Map(keys.map(key => [key, key.endsWith('bad') ? 'x' : value]))),
  } as unknown as KVNamespace;
};
const start = (bucket: R2Bucket, count: number, failing = '', value = '{"a":1}') =>
  handleScheduled(
    { BACKUP_BUCKET: bucket, ROUTES: routes(count, failing, value) } as unknown as Bindings,
    DUE,
  );
/** The archives that the runs here can store: what the KV of each holds. */
const inputs = (value: string, ...counts: number[]) =>
  counts.map(count =>
    Array.from({ length: count }, (_, i) => ({ key: `${PREFIX}${i}`, value: JSON.parse(value) })),
  );
// An archive that is there never changes, so when it is read does not matter. Each call
// that waits its turn multiplies the orders
const matters = (call: string, key: string) => !(call === 'get' && key === ARCHIVE);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(DUE + 30_000);
  // The pause before a write is repeated, without the waiting
  skipPauses();
  for (const level of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const isReadOrWrite = (call: string) => call !== 'head';

/** What a run may end with here. R2 failed, and nothing else: no file is damaged, and no
 * manifest goes with another archive. */
const MAY_FAIL_WITH: string[] = [BACKUP_FAILED_GENERIC, 'Backup archive could not be read'];

/** A run on this KV: a success leaves a complete night, a failure is one of R2 or KV. */
const run =
  (count: number, failing = '', value?: string) =>
  async (bucket: R2Bucket, store: Store): Promise<void> => {
    const { success, error = '' } = await start(bucket, count, failing, value);
    if (success) await expectComplete(store, DAY);
    else if (!MAY_FAIL_WITH.includes(error)) throw new Error(`Ended with: ${error}`);
  };

/** The next run of the night completes it, from the archive if there is one. */
const expectNextRunCompletes = (allowed: unknown[]) => async (store: Store, told: string) => {
  const archive = store.objects.get(ARCHIVE);
  const next = await start(bucketOn(store), 1);
  const restored = await expectComplete(store, DAY);
  // What one run read from KV, whole and unmixed. The next run's own only when none was stored
  expect(archive ? allowed : inputs('{"a":1}', 1)).toContainEqual(restored);
  const records = restored.length;
  expect({
    told,
    records: next.manifest?.kv.totalRoutes,
    isKept: archive === undefined || store.objects.get(ARCHIVE) === archive,
    // Each file was written once, ever
    writes: store.writes.toSorted(),
  }).toEqual({ told, records, isKept: true, writes: [ARCHIVE, MANIFEST] });
};

// `orders`: at least so many were played. A lock answers a taken name with an error
describe.each<[string, number, string, number, string?]>([
  ['no fault', 0, '', 15],
  ['a KV listing that fails once in each', 0, '', 15, 'list'],
  ['a KV read that fails once in each', 0, '', 15, 'get'],
  ['one fault at any call', 1, '', 200],
  ['two faults at the writes', 2, '', 50],
  ['one fault, under a bucket lock', 1, 'daily/', 200],
  ['one fault at a read or a write, of the archive too', 1, '', 50],
])('two runs of one night, with %s', (what, faults, locked, orders, failing) => {
  const isRead = what.includes('archive too');
  it('never replace a stored file, and leave a night the next run completes', async () => {
    const scene = {
      store: () => new Store(new Date(DUE), locked),
      // The later run finds fewer records: its archive must never be the one that
      // stays when the other one was first
      runs: [run(3, failing), run(2, failing)],
      matters: faults > 1 ? (call: string) => call === 'put' : isRead ? isReadOrWrite : matters,
      after: expectNextRunCompletes(inputs('{"a":1}', 3, 2)),
    };
    expect(await playAll(scene, faults)).toBeGreaterThan(orders);
  });
});

// The counts are equal, so only the checksum tells the archives and their manifests apart
it('two runs that found other values under as many names, with a fault at any call', async () => {
  const scene = {
    store: () => new Store(new Date(DUE)),
    runs: [run(3, '', '{"a":1}'), run(3, '', '{"a":2}')],
    // The reads of the archive too
    matters: isReadOrWrite,
    after: expectNextRunCompletes([...inputs('{"a":1}', 3), ...inputs('{"a":2}', 3)]),
  };
  expect(await playAll(scene, 1)).toBeGreaterThan(200);
});
