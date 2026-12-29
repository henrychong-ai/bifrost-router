/**
 * The alert after a nightly run (v1.62.1). It judges the night just stored and the gaps before it
 * that the names of the folders show, and leaves every other night to the full check. A Worker may wait
 * for the answers to six calls at a time, and a seventh waits until one of them has come. A
 * time limit ends the waiting, not the call. So reads of other nights that hang would hold the
 * message to Slack back. The real run, health check and alert, on a Worker with six such
 * places. The run's own calls answer here: when they hang, the alert can still be held back
 * (TODO.md).
 */
import { SUPPORTED_DOMAINS } from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupArchiveKey, backupManifestKey } from '../../src/backup/constants';
import { DAY_MS, dayOf, dueAt } from '../../src/backup/days';
import { checkBackupHealth, NIGHT_IS_GONE } from '../../src/backup/health';
import {
  BACKUP_ALERT_LOG,
  HEALTH_CHECK_UNAVAILABLE,
  notifyBackupOutcome,
} from '../../src/backup/notifications';
import { handleScheduled } from '../../src/backup/scheduled';
import { kvVerifiedArchiveStore } from '../../src/backup/verified-archive';
import type { Bindings } from '../../src/types';
import { BACKUP_SLACK, slackOk } from '../slack-fixture';
import { bucketOn, Store } from './interleave';

const PLACES = 6;
const LATEST = '20270120';
/** The night so many days before the latest. */
const before = (days: number) => dayOf(dueAt(LATEST) - days * DAY_MS);

/** A Worker's places for calls that wait for their answer. */
function places() {
  let taken = 0;
  const waiting: (() => void)[] = [];
  return async <T>(call: () => Promise<T>): Promise<T> => {
    if (taken === PLACES) await new Promise<void>(resolve => waiting.push(resolve));
    else taken += 1;
    try {
      return await call();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else taken -= 1;
    }
  };
}

let store: Store;
let links: number;
/** What KV holds of the full checks. */
let kept: string | null;
/** What becomes of a call to the bucket or to KV, by `<call> <key>`. */
let fate: (call: string) => 'answers' | 'hangs' | 'fails';
/** The calls of the check, and the messages that left for Slack. */
let asked: string[];
let sent: string[];
let env: Bindings;

/**
 * The run of this night, and what is said after it. `spoil`: between the two. `at`: when, for a
 * run that is repeated later.
 */
async function runNight(date: string, spoil = () => {}, at = dueAt(date)): Promise<string> {
  vi.setSystemTime(at + 60_000);
  // The run has calls of its own that always answer
  const result = await handleScheduled(
    { ...env, BACKUP_BUCKET: bucketOn(store), ROUTES: linksIn() } as Bindings,
    dueAt(date),
  );
  expect(result.success).toBe(true);
  spoil();
  asked = [];
  sent = [];
  vi.mocked(fetch).mockClear();
  const said: string[] = [];
  const outcome = (async () => {
    said.push(await notifyBackupOutcome(env, result));
  })();
  // A real turn beside each second of the clock: a body is read outside of it
  for (let second = 0; said.length === 0 && second < 200; second += 1) {
    await scheduler.wait(0);
    await scheduler.wait(0);
    await vi.advanceTimersByTimeAsync(1000);
  }
  await outcome;
  return said.join();
}

/** A namespace with so many links. */
const linksIn = () =>
  ({
    list: async ({ prefix }: KVNamespaceListOptions) => ({
      keys:
        prefix === `${SUPPORTED_DOMAINS[0]}:`
          ? Array.from({ length: links }, (_, i) => ({ name: `${prefix}/${i}` }))
          : [],
      list_complete: true,
    }),
    get: async (keys: string[]) => new Map(keys.map(key => [key, '{"a":1}'])),
  }) as unknown as KVNamespace;

/** The full check, as the endpoint makes it, on a bucket that answers unless `fate` says so. */
const fullCheck = async () => {
  const { status, issues } = await checkBackupHealth(
    env.BACKUP_BUCKET as R2Bucket,
    {},
    { verified: kvVerifiedArchiveStore(env.ROUTES) },
  );
  return { status, issues: issues.map(({ message }) => message) };
};

/** The nights from 8 days before the latest to `last` days before it, without a word. */
async function week(last = 1): Promise<void> {
  for (let days = 8; days >= last; days -= 1) {
    expect(await runNight(before(days))).toBe(BACKUP_ALERT_LOG.healthy);
    expect(sent).toEqual([]);
  }
}

/** Expect one message, and give its text. */
function oneAlert(line: string): string {
  expect(line).toBe(BACKUP_ALERT_LOG.sent);
  expect(sent).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  return sent.join();
}

const isTonight = (call: string) => call.includes(`/${LATEST}/`);
/** Every call for a file of another night. */
const others = (call: string) => /^(?:head|get) daily/.test(call) && !isTonight(call);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  for (const level of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  // The real one goes by the real clock
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(new DOMException('Too late', 'TimeoutError')), ms);
    return abort.signal;
  });
  store = new Store();
  links = 120;
  kept = null;
  fate = () => 'answers';
  asked = [];
  sent = [];
  const place = places();
  const ask = <T>(call: string, answer: () => T): Promise<T> => {
    asked.push(call);
    return place(async () => {
      const how = fate(call);
      if (how === 'hangs') return new Promise<never>(() => {});
      if (how === 'fails') throw new Error('Away');
      return answer();
    });
  };
  const bucket = {
    ...bucketOn(store, (call, key) => ask(`${call} ${key}`, () => 'go' as const)),
    list: (options?: R2ListOptions) =>
      ask(options?.delimiter ? 'list folders' : 'list all', () => store.list(options)),
  };
  const kv = {
    get: () => ask('kv get', () => kept),
    put: (_key: string, value: string) =>
      ask('kv put', () => {
        kept = value;
      }),
  };
  env = { ...BACKUP_SLACK, BACKUP_BUCKET: bucket, ROUTES: kv } as unknown as Bindings;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((_input, init) =>
      Promise.race([
        place(async () => {
          sent.push(String(init?.body));
          return slackOk();
        }),
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
      ]),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Changes a byte of the archive of this night. */
const damage = (date: string) => {
  const file = store.objects.get(backupArchiveKey(date));
  if (file) file.bytes = file.bytes.map((byte, i) => (i === 20 ? byte ^ 255 : byte));
};
/** The run of the night before the latest, repeated when the latest is there. */
const repeat = (spoil: () => void) => runNight(before(1), spoil, dueAt(LATEST) + 2 * 60 * 60_000);

describe('the alert after a run', () => {
  it('asks for the folders and the files of its own night, and for nothing else', async () => {
    await week();
    expect(await runNight(LATEST)).toBe(BACKUP_ALERT_LOG.healthy);
    expect(sent).toEqual([]);
    expect(asked).toEqual([
      'list folders',
      `get ${backupManifestKey(LATEST)}`,
      `get ${backupArchiveKey(LATEST)}`,
    ]);
  });

  it.each<[string, (call: string) => boolean]>([
    ['the files of the nights before', others],
    ['what KV keeps', (call: string) => call.startsWith('kv')],
  ])('is sent although %s would never come', async (_what, hangs) => {
    await week();
    fate = call => (hangs(call) ? 'hangs' : 'answers');
    // Something to say of the night itself
    links = 90;
    expect(oneAlert(await runNight(LATEST))).toContain(
      'Route count (90) below minimum expected (100)',
    );
  });

  it.each<[string, string, () => void]>([
    ['damaged', 'Backup content verification failed', () => damage(LATEST)],
    [
      'incomplete',
      'Backup manifest is missing or invalid',
      () => store.objects.delete(backupManifestKey(LATEST)),
    ],
    [
      'stored early',
      'The archive of the latest backup was stored before it was due',
      () => {
        const file = store.objects.get(backupArchiveKey(LATEST));
        if (file) file.uploaded = new Date(dueAt(LATEST) - 60 * 60 * 1000);
      },
    ],
  ])('names a night that is %s', async (_how, issue, spoil) => {
    await week();
    const text = oneAlert(await runNight(LATEST, spoil));
    expect(text).toContain('CRITICAL');
    expect(text).toContain(issue);
    expect(asked.filter(others)).toEqual([]);
  });

  it.each([
    ['its folder is', []],
    ['both its files are', [`daily/${LATEST}/left-over.txt`]],
  ])('says so when %s gone, whatever the night before has', async (_what, left) => {
    await week();
    const line = await runNight(LATEST, () => {
      store.objects.delete(backupArchiveKey(LATEST));
      store.objects.delete(backupManifestKey(LATEST));
      for (const key of left) store.put(key, 'x');
    });
    const text = oneAlert(line);
    expect(text).toContain('CRITICAL');
    expect(text).toContain(`*Issues:*\\n• ${NIGHT_IS_GONE}"`);
    expect(asked.filter(others)).toEqual([]);
  });

  it('of a repeated run is about its own night, also when a later one is there', async () => {
    await week(2);
    await runNight(LATEST);
    const text = oneAlert(await repeat(() => damage(before(1))));
    expect(text).toContain('*Issues:*\\n• Backup content verification failed"');
    expect(text).toContain(`*Last Backup:*\\n${before(1)}`);
    expect(asked.filter(isTonight)).toEqual([]);
  });

  it('of a repeated run says nothing of the later night, nor of its own age', async () => {
    await week(2);
    await runNight(LATEST);
    expect(await repeat(() => damage(LATEST))).toBe(BACKUP_ALERT_LOG.healthy);
    expect(sent).toEqual([]);
    expect((await fullCheck()).status).toBe('critical');
  });

  it('says nothing of a folder for a day to come; the full check does', async () => {
    await week();
    store.put(`daily/${before(-1)}/kv-routes.ndjson.gz`, 'x');
    expect(await runNight(LATEST)).toBe(BACKUP_ALERT_LOG.healthy);
    expect(sent).toEqual([]);
    expect((await fullCheck()).issues).toEqual([
      expect.stringContaining(`There is an unexpected folder for ${before(-1)}`),
    ]);
  });

  it('names a night without a run', async () => {
    await week(2);
    expect(oneAlert(await runNight(LATEST))).toContain(`Daily backup for ${before(1)} is missing`);
    expect(asked.filter(others)).toEqual([]);
  });

  it('says nothing of nights before that cannot be read; the full check does', async () => {
    await week();
    fate = call => (others(call) ? 'fails' : 'answers');
    expect(await runNight(LATEST)).toBe(BACKUP_ALERT_LOG.healthy);
    expect(sent).toEqual([]);
    expect(await fullCheck()).toEqual({
      status: 'warning',
      issues: ['Not every earlier backup could be checked'],
    });
  });

  it('says nothing of a loss of records; the full check does', async () => {
    links = 300;
    await week();
    links = 120;
    expect(await runNight(LATEST)).toBe(BACKUP_ALERT_LOG.healthy);
    expect(sent).toEqual([]);
    expect((await fullCheck()).issues).toEqual([
      expect.stringContaining('The latest backup holds 120 records, and that of '),
    ]);
  });

  it('is sent when the folders, or the files of the night itself, never come', async () => {
    await week();
    fate = call => (call === 'list folders' ? 'hangs' : 'answers');
    expect(oneAlert(await runNight(LATEST))).toContain('Backup listing failed');
    fate = call => (isTonight(call) ? 'hangs' : 'answers');
    expect(oneAlert(await runNight(LATEST))).toContain(HEALTH_CHECK_UNAVAILABLE);
  });
});
