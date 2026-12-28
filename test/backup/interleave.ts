/**
 * Runs beside each other in every order of their bucket calls, with a death or a
 * fault at each of them (v1.62.0).
 */

import { expect, vi } from 'vitest';
import { backupArchiveKey, backupManifestKey } from '../../src/backup/constants';
import { parseBackupManifest } from '../../src/backup/integrity';
import { nightFaults } from '../../src/backup/manifest';
import { RETRY_DELAY_MS } from '../../src/backup/store';
import { type BackupRecord, readBackupRecords } from './archive-records';

/**
 * How a bucket call goes. `die`: the run ends before it. `die after`: the call takes
 * effect and the run never hears of it. `lost`: it takes effect and the run gets an
 * error. `fail`: it does not, and the run gets an error. `short`: the body read ends
 * halfway.
 */
export type How = 'go' | 'die' | 'die after' | 'lost' | 'fail' | 'short';
type Call = 'head' | 'get' | 'put';
const FAULTS: Record<Call, How[]> = {
  head: ['die', 'fail'],
  get: ['die', 'fail', 'short'],
  put: ['die', 'die after', 'lost', 'fail'],
};
interface Step {
  run: number;
  how: How;
}

export const hexOf = (bytes: Uint8Array): string =>
  [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');

interface Stored {
  bytes: Uint8Array<ArrayBuffer>;
  options: R2PutOptions;
  uploaded: Date;
}

/**
 * The bucket's objects, and how often each was written. A folder in `locked` is under
 * a bucket lock: R2 checks it before the condition and answers with an error.
 * Everything is stored at `time`, or at the clock's when left out.
 */
export class Store {
  readonly objects = new Map<string, Stored>();
  readonly writes: string[] = [];
  /** How many names a page of a listing holds; R2 may give fewer than were asked for. */
  pageSize = 1000;
  constructor(
    readonly time?: Date,
    readonly locked = '',
  ) {}

  /** R2's `onlyIf` with `If-None-Match: *`; any other condition is not one we use. */
  put(key: string, value: string | ArrayBuffer, options: R2PutOptions = {}): R2Object | null {
    const condition = options.onlyIf;
    const isCreateOnly = condition instanceof Headers && condition.get('If-None-Match') === '*';
    if (this.objects.has(key)) {
      if (this.locked && key.startsWith(this.locked)) throw new Error('put: locked (10069)');
      if (isCreateOnly) return null;
    }
    this.writes.push(key);
    const bytes =
      typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
    this.objects.set(key, { bytes, options, uploaded: this.time ?? new Date() });
    return this.head(key);
  }

  head(key: string): R2Object | null {
    const object = this.objects.get(key);
    if (!object) return null;
    const { bytes, options, uploaded } = object;
    const { customMetadata } = options;
    const sha256 = options.sha256 && hexOf(new Uint8Array(options.sha256 as ArrayBuffer));
    const checksums = { toJSON: () => (sha256 ? { sha256 } : {}) };
    const size = bytes.byteLength;
    // Of the content alone, like R2's
    const etag = bytes.reduce((sum, byte) => (sum * 31 + byte) % 1e9, size).toString();
    return { key, size, etag, customMetadata, uploaded, checksums } as unknown as R2Object;
  }

  /** `onlyIf.etagDoesNotMatch` is the one condition of a GET that we use. */
  get(key: string, how: How = 'go', options: R2GetOptions = {}): R2ObjectBody | null {
    const head = this.head(key);
    const known = (options.onlyIf as R2Conditional | undefined)?.etagDoesNotMatch;
    if (head && head.etag === known) return head as R2ObjectBody;
    const all = this.objects.get(key)?.bytes ?? new Uint8Array();
    const bytes = how === 'short' ? all.slice(0, all.length / 2) : all;
    if (!head) return null;
    const body = new Response(bytes);
    return Object.assign(head, {
      body: body.body,
      text: () => body.text(),
      arrayBuffer: () => body.arrayBuffer(),
    }) as R2ObjectBody;
  }

  list({ prefix = '', delimiter, cursor }: R2ListOptions = {}): R2Objects {
    const keys = [...this.objects.keys()].filter(k => k.startsWith(prefix));
    const folder = (key: string) => key.slice(0, key.indexOf('/', prefix.length) + 1);
    const names = [...new Set(delimiter ? keys.map(folder) : keys)]
      .toSorted()
      .filter(name => cursor === undefined || name > cursor);
    const page = names.slice(0, this.pageSize);
    return {
      objects: delimiter ? [] : page.flatMap(key => this.head(key) ?? []),
      delimitedPrefixes: delimiter ? page : [],
      ...(names.length > page.length
        ? { truncated: true, cursor: page.at(-1) ?? '' }
        : { truncated: false }),
    } as R2Objects;
  }
}

/** A bucket on `store` whose calls for an object wait to be told how they go. */
export function bucketOn(
  store: Store,
  turn: (call: Call, key: string) => Promise<How> = async () => 'go',
): R2Bucket {
  const never = new Promise<never>(() => {});
  const calling = async <T>(call: Call, key: string, act: (how: How) => T): Promise<T> => {
    const how = await turn(call, key);
    if (how === 'die') return never;
    if (how === 'fail') throw new Error('R2 down');
    const answer = act(how);
    if (how === 'die after') return never;
    if (how === 'lost') throw new Error('R2 down');
    return answer;
  };
  return {
    head: (key: string) => calling('head', key, () => store.head(key)),
    get: (key: string, options?: R2GetOptions) =>
      calling('get', key, how => store.get(key, how, options)),
    put: (key: string, value: string | ArrayBuffer, options?: R2PutOptions) =>
      calling('put', key, () => store.put(key, value, options)),
    // It changes nothing and nothing is decided on it that a head does not ask again
    list: async (options?: R2ListOptions) => store.list(options),
  } as unknown as R2Bucket;
}

/**
 * Repeats come at once instead of after their pause; `pauses` gets each. A time limit
 * never runs out, unless `isLimitOver` says so as it starts.
 */
export function skipPauses(pauses: number[] = [], isLimitOver = () => false): void {
  vi.stubGlobal('setTimeout', (go: () => void, ms: number) => {
    if (ms === RETRY_DELAY_MS) pauses.push(ms);
    if (ms === RETRY_DELAY_MS || isLimitOver()) queueMicrotask(go);
    return 0;
  });
}

/** What is played: the runs, on a store of their own each time, and what must hold. */
interface Scene {
  store: () => Store;
  runs: ((bucket: R2Bucket, store: Store) => Promise<void>)[];
  /**
   * The calls whose order matters; the others go at once. Each one more multiplies the
   * orders, so leave out those that read what no run writes. All, when left out.
   */
  matters?: (call: Call, key: string) => boolean;
  /** After every run has ended or died. `told` is the order, for a failure's text. */
  after: (store: Store, told: string) => Promise<void>;
}

/**
 * All runs once, along `steps`; after them, the first run that can goes on. Returns
 * what could have been chosen at each point.
 */
async function play(scene: Scene, steps: readonly Step[], faults: number): Promise<Step[][]> {
  const store = scene.store();
  const waiting = new Map<number, { call: Call; tell: (how: How) => void }>();
  const broken: unknown[] = [];
  // Settles once the run moved last waits again or has ended
  let moved = Promise.withResolvers<void>();
  for (const [run, begin] of scene.runs.entries()) {
    const bucket = bucketOn(store, async (call, key) => {
      if (scene.matters && !scene.matters(call, key)) return 'go';
      const turn = Promise.withResolvers<How>();
      waiting.set(run, { call, tell: turn.resolve });
      moved.resolve();
      return turn.promise;
    });
    void begin(bucket, store)
      .catch((error: unknown) => broken.push(error))
      .finally(() => moved.resolve());
    await moved.promise;
    moved = Promise.withResolvers();
  }

  const choices: Step[][] = [];
  let left = faults;
  while (waiting.size > 0) {
    const options = [...waiting].flatMap(([run, { call }]) =>
      (['go', ...(left > 0 ? FAULTS[call] : [])] as How[]).map(how => ({ run, how })),
    );
    const step = steps[choices.length] ?? options[0];
    choices.push(options);
    const { tell } = waiting.get(step.run) as { tell: (how: How) => void };
    waiting.delete(step.run);
    if (step.how !== 'go') left -= 1;
    tell(step.how);
    if (step.how !== 'die' && step.how !== 'die after') await moved.promise;
    // A run that died after its call: let that call take effect
    else for (let turns = 0; turns < 10; turns += 1) await Promise.resolve();
    moved = Promise.withResolvers();
  }
  if (broken.length > 0) throw new Error(JSON.stringify(steps), { cause: broken[0] });
  await scene.after(store, JSON.stringify(steps));
  return choices;
}

/** Play every order, with at most `faults` faults; resolves with how many there were. */
export async function playAll(scene: Scene, faults: number): Promise<number> {
  let played = 0;
  // Depth first: play a path to its end, then the next choice at its last open point
  const explore = async (steps: Step[]): Promise<void> => {
    const choices = await play(scene, steps, faults);
    played += 1;
    for (let at = choices.length - 1; at >= steps.length; at -= 1) {
      const path = [...steps, ...choices.slice(steps.length, at).map(options => options[0])];
      for (const other of choices[at].slice(1)) await explore([...path, other]);
    }
  };
  await explore([]);
  return played;
}

/** The night holds a manifest that goes with an archive that reads back, as these records. */
export async function expectComplete(store: Store, date: string): Promise<BackupRecord[]> {
  const text = await store.get(backupManifestKey(date))?.text();
  const manifest = parseBackupManifest(JSON.parse(text ?? 'null'), date);
  const records = await readBackupRecords(bucketOn(store), manifest);
  expect(manifest.kv.totalRoutes).toBe(records.length);
  // The manifest is of this very archive, not only of one with as many records
  const { bytes } = store.objects.get(backupArchiveKey(date)) as Stored;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  expect(manifest.kv).toMatchObject({ skippedNotJson: 1, sha256: hexOf(digest) });
  const archive = store.head(backupArchiveKey(date)) as R2Object;
  // By the full rule: both name what every run of this version names
  expect(manifest.kv.skippedLargeNumber).toBe(0);
  expect(archive.customMetadata).toMatchObject({ skippedLargeNumber: '0' });
  expect(nightFaults(date, archive, manifest, records.length)).toEqual([]);
  return records;
}
