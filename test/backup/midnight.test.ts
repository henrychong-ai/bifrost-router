/**
 * An hour of the backup next to midnight (v1.62.0): a run can store its night a few minutes
 * before that day begins, or end on the day after it.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isBackupRunWrite } from '../../src/backup/attribution';
import { backupArchiveKey, backupManifestKey } from '../../src/backup/constants';
import { checkBackupHealth } from '../../src/backup/health';
import { handleScheduled } from '../../src/backup/scheduled';
import type { Bindings } from '../../src/types';
import { bucketOn, Store } from './interleave';

const hour = vi.hoisted(() => ({ now: 0 }));
vi.mock('../../src/backup/constants', async original => ({
  ...(await original<object>()),
  get BACKUP_DUE_HOUR_UTC() {
    return hour.now;
  },
}));

const DAY = '20270106';
const kv = {
  list: async () => ({ keys: [], list_complete: true }),
  get: async () => new Map(),
} as unknown as KVNamespace;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const level of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('the night of the next day is no unexpected folder once its run may start', async () => {
  hour.now = 0;
  const due = Date.parse('2027-01-06T00:00:00Z');
  const store = new Store(new Date(due - 3 * 60_000));
  vi.setSystemTime(due - 3 * 60_000);
  const bucket = bucketOn(store);
  const run = { BACKUP_BUCKET: bucket, ROUTES: kv } as unknown as Bindings;
  expect(await handleScheduled(run, due)).toMatchObject({ success: true, manifest: { date: DAY } });
  const report = async () => {
    const { status, issues, lastBackup } = await checkBackupHealth(bucket, {
      minExpectedRoutes: 0,
    });
    return { status, issues: issues.map(({ message }) => message), date: lastBackup?.date };
  };
  expect(await report()).toEqual({ status: 'healthy', issues: [], date: DAY });
  // Before that it is
  vi.setSystemTime(due - 5 * 60_000 - 1);
  expect((await report()).issues).toContainEqual(
    expect.stringContaining(`unexpected folder for ${DAY}`),
  );
});

it.each([
  [23, '2027-01-06T22:55:00Z', true],
  [23, '2027-01-07T00:10:00Z', true],
  [23, '2027-01-07T00:15:01Z', false],
  [0, '2027-01-05T23:55:00Z', true],
  [0, '2027-01-05T23:54:59Z', false],
  [0, '2027-01-06T01:15:00Z', true],
])('due at %i:00, a write at %s is the run’s: %j', (due, at, isRun) => {
  hour.now = due;
  for (const key of [backupArchiveKey(DAY), backupManifestKey(DAY)]) {
    expect(isBackupRunWrite('PutObject', key, Date.parse(at))).toBe(isRun);
  }
  expect(isBackupRunWrite('PutObject', 'daily/20270230/manifest.json', Date.parse(at))).toBe(false);
});
