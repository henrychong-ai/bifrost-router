/**
 * Backup health looks past the newest day: days without a usable backup before
 * and after it, a backup stored late, and one that is being written. An
 * in-memory bucket and a fixed clock; `health.test.ts` covers the newest
 * backup's own content.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gzipCompress } from '../../src/backup/compress';
import { BACKUP_CRON, BACKUP_DUE_HOUR_UTC } from '../../src/backup/constants';
import { dayStart, dueAt } from '../../src/backup/days';
import {
  checkBackupHealth,
  EARLIER_CHECK_LIMIT_REACHED,
  HEALTH_R2_ERRORS,
  MAX_EARLIER_BACKUP_CHECKS,
  RUN_IN_PROGRESS_MS,
} from '../../src/backup/health';
import { handleScheduled } from '../../src/backup/scheduled';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import { createSettlingExecutionContext } from '../helpers';

const ROUTES = 120;
let archive: ArrayBuffer;

const MINUTE = 60_000;

interface Day {
  manifestSize?: number;
  /** When the manifest was written; `null`: none was (a run cut short). */
  manifestAt?: number | null;
  /** When the archive was stored; `null`: none was. */
  archiveAt?: number | null;
  archiveSize?: number;
}

/** When an object of `date` was stored: a minute after it was due, unless given. */
const at = (date: string, value: number | null | undefined) =>
  value === undefined ? dueAt(date) + MINUTE : value;

const manifestOf = (date: string, timestamp: number): string =>
  JSON.stringify({
    version: '2.0.0',
    timestamp,
    date,
    kv: {
      domains: ['example.com'],
      totalRoutes: ROUTES,
      file: `daily/${date}/kv-routes.ndjson.gz`,
    },
  });

/** A bucket that holds `days`; each is on time and complete unless it says otherwise. */
function bucketOf(days: Record<string, Day>, headFails?: (key: string) => boolean): R2Bucket {
  const read = (key: string) => {
    const [, date = '', file] = key.split('/');
    const day = days[date];
    if (!day) return null;
    const stored = at(date, file === 'manifest.json' ? day.manifestAt : day.archiveAt);
    if (stored === null) return null;
    const text = file === 'manifest.json' ? manifestOf(date, stored) : '';
    const size =
      file === 'manifest.json'
        ? (day.manifestSize ?? text.length)
        : (day.archiveSize ?? archive.byteLength);
    const customMetadata = { dueAt: String(dueAt(date)) };
    return { key, size, uploaded: new Date(stored), etag: `${date}-${file}`, text, customMetadata };
  };
  return {
    list: async () => ({
      objects: [],
      truncated: false,
      delimitedPrefixes: Object.keys(days).map(date => `daily/${date}/`),
    }),
    head: vi.fn<(key: string) => Promise<unknown>>(async key => {
      if (headFails?.(key)) throw new Error('R2 is away');
      return read(key);
    }),
    get: async (key: string) => {
      const object = read(key);
      if (!object) return null;
      if (key.endsWith('manifest.json')) {
        const { buffer } = new TextEncoder().encode(object.text.slice(0, object.size));
        return { ...object, arrayBuffer: async () => buffer };
      }
      return { ...object, body: new Response(archive).body };
    },
  } as unknown as R2Bucket;
}

const messages = (health: { issues: { message: string }[] }) => health.issues.map(i => i.message);

beforeEach(async () => {
  archive = await gzipCompress(
    Array.from({ length: ROUTES }, (_, i) =>
      JSON.stringify({ key: `example.com:/${i}`, value: { target: 'https://example.com' } }),
    ).join('\n'),
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(dueAt('20260310') + 60 * MINUTE);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The days up to `last`, newest first. */
const row = (last: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(dueAt(last) - index * 24 * 60 * MINUTE).toISOString().slice(0, 10).replaceAll('-', ''),
  );
const kept = (days: string[], oldest: Day = {}) =>
  bucketOf(Object.fromEntries(days.map((day, i) => [day, i === days.length - 1 ? oldest : {}])));

/** A lifecycle rule of the bucket removes old backups (docs/backup-restore.md): what health says then. */
describe('old backups that the bucket removes', () => {
  it('health answers the same with 40 days as with the last 30, 3 or 2 of them', async () => {
    const all = await checkBackupHealth(kept(row('20260310', 40)));
    expect(all).toMatchObject({ status: 'healthy', issues: [], missedBackups: [] });
    for (const count of [30, 3, 2]) {
      expect(await checkBackupHealth(kept(row('20260310', count)))).toEqual(all);
    }
  });

  it('a day of which only one file is left is named among the eight, and not beyond them', async () => {
    for (const oldest of [{ manifestAt: null }, { archiveAt: null }]) {
      expect(await checkBackupHealth(kept(row('20260310', 30), oldest))).toMatchObject({
        status: 'healthy',
        missedBackups: [],
      });
      expect((await checkBackupHealth(kept(row('20260310', 8), oldest))).missedBackups).toEqual([
        expect.objectContaining({ from: '20260303', to: '20260303' }),
      ]);
    }
  });

  it('a fault among the days that are kept is still said', async () => {
    const [newest = '', , ...older] = row('20260310', 30);
    const health = await checkBackupHealth(kept([newest, ...older]));
    expect(messages(health)).toEqual(['Daily backup for 20260309 is missing']);
  });

  it('when no backup came for as long as the rule keeps them, none is left, which is critical', async () => {
    const health = await checkBackupHealth(bucketOf({}));
    expect(health.status).toBe('critical');
    expect(messages(health)).toEqual(['No backup found in R2 bucket']);
    // Once one has run again, the days without one show no more: they lie before the first
    expect(await checkBackupHealth(kept(row('20260310', 1)))).toMatchObject({
      status: 'healthy',
      missedBackups: [],
    });
  });
});

/** What is missed on this day of March, with nothing on the 9th and every other night sound. */
const missedOn = async (latest: number) => {
  vi.setSystemTime(dueAt(`202603${latest}`) + 60 * MINUTE);
  const days = [8, ...Array.from({ length: latest - 9 }, (_, i) => 10 + i)];
  const stored = days.map(day => [`202603${String(day).padStart(2, '0')}`, {}]);
  const health = await checkBackupHealth(bucketOf(Object.fromEntries(stored)));
  return health.missedBackups?.map(({ from, state }) => `${from} ${state}`);
};

describe('days without a usable backup', () => {
  it('an unbroken row of days is healthy, with nothing missed', async () => {
    const health = await checkBackupHealth(bucketOf({ 20260310: {}, 20260309: {}, 20260308: {} }));
    expect(health).toMatchObject({ status: 'healthy', issues: [], missedBackups: [] });
    expect(health).not.toHaveProperty('backupInProgress');
    expect(health).not.toHaveProperty('dailyBackupScheduled');
  });

  it('the first backup in a new bucket has nothing before it that was due', async () => {
    const health = await checkBackupHealth(bucketOf({ 20260310: {} }));
    expect(health).toMatchObject({ status: 'healthy', missedBackups: [] });
  });

  it('reports a gap before the newest backup, across a month end', async () => {
    vi.setSystemTime(dueAt('20260302') + 60 * MINUTE);
    const health = await checkBackupHealth(bucketOf({ 20260302: {}, 20260226: {} }));
    expect(health.status).toBe('warning');
    expect(health.missedBackups).toEqual([
      { from: '20260227', to: '20260301', days: 3, state: 'missing' },
    ]);
    expect(messages(health)).toEqual([
      'Daily backups for 20260227 to 20260301 are missing (3 days)',
    ]);
  });

  it('reports a run that was cut short, and goes on to what came before it', async () => {
    const health = await checkBackupHealth(
      bucketOf({ 20260310: {}, 20260309: { manifestAt: null }, 20260307: {}, 20260301: {} }),
    );
    expect(health.missedBackups).toEqual([
      // It reaches into the week before, though a sound backup followed it (v1.62.0)
      { from: '20260302', to: '20260306', days: 5, state: 'missing' },
      { from: '20260308', to: '20260308', days: 1, state: 'missing' },
      { from: '20260309', to: '20260309', days: 1, state: 'incomplete' },
    ]);
    expect(messages(health)).toEqual([
      'Daily backups for 20260302 to 20260306 are missing (5 days)',
      'Daily backup for 20260308 is missing',
      'Daily backup for 20260309 is incomplete: no manifest was stored',
    ]);
  });

  it.each([
    ['at the end of its grace', dueAt('20260310') + 60 * MINUTE, []],
    [
      'just after it',
      dueAt('20260310') + 60 * MINUTE + 1,
      [{ from: '20260310', to: '20260310', days: 1, state: 'late' }],
    ],
    [
      'two days on',
      dueAt('20260312') + 30 * MINUTE,
      [{ from: '20260310', to: '20260311', days: 2, state: 'late' }],
    ],
  ])('names a day whose backup never came: %s', async (_when, now, missed) => {
    vi.setSystemTime(now);
    const health = await checkBackupHealth(bucketOf({ 20260309: {}, 20260308: {} }));
    expect(health.missedBackups).toEqual(missed);
  });

  it('names a gap for a week after a sound backup followed it', async () => {
    for (const latest of [10, 11, 16]) expect(await missedOn(latest)).toEqual(['20260309 missing']);
    expect(await missedOn(17)).toEqual([]);
  });

  it('says no more of an old gap once a sound backup had followed it', async () => {
    vi.setSystemTime(dueAt('20260320') + 60 * MINUTE);
    const health = await checkBackupHealth(
      bucketOf({ 20260320: {}, 20260319: {}, 20260310: {}, 20260305: {} }),
    );
    // The gap from the 11th on reaches into the week before; that from the 6th on does not
    expect(health.missedBackups).toEqual([
      { from: '20260311', to: '20260318', days: 8, state: 'missing' },
    ]);
  });

  it('names a backup that was stored late for a week too', async () => {
    const days = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`202603${10 + i}`, {} as Day]),
    );
    days['20260311'] = { archiveAt: dueAt('20260311') + 14 * 60 * MINUTE };
    // Just within what a run may take
    days['20260312'] = { archiveAt: dueAt('20260312') + 75 * MINUTE };
    vi.setSystemTime(dueAt('20260318') + 60 * MINUTE);
    expect(messages(await checkBackupHealth(bucketOf(days)))).toEqual([
      'Backup for 20260311 was stored 14.0 hours after it was due (threshold: 1.25h)',
    ]);
    vi.setSystemTime(dueAt('20260319') + 60 * MINUTE);
    expect(messages(await checkBackupHealth(bucketOf({ ...days, 20260319: {} })))).toEqual([]);
  });

  it('says that a backup was stored late', async () => {
    vi.setSystemTime(dueAt('20260310') + 6 * 60 * MINUTE);
    const late = bucketOf({
      // The manifest can name any time (v1.62.0): R2's own counts
      20260310: { archiveAt: dueAt('20260310') + 90 * MINUTE },
      20260309: {},
    });
    const health = await checkBackupHealth(late);
    expect(health).toMatchObject({ status: 'warning', missedBackups: [] });
    expect(messages(health)).toEqual([
      'Backup for 20260310 was stored 1.5 hours after it was due (threshold: 1.25h)',
    ]);
  });

  it('counts the age of a run by hand from when it ran', async () => {
    vi.setSystemTime(dueAt('20260310') + 60 * MINUTE);
    const byHand = bucketOf({ 20260310: { manifestAt: dueAt('20260310') - 11 * 60 * MINUTE } });
    const health = await checkBackupHealth(byHand);
    expect(health.lastBackup).toMatchObject({
      ageHours: 12,
      timestamp: new Date(dueAt('20260310') - 11 * 60 * MINUTE).toISOString(),
    });
  });

  it('ignores a folder that is not a day, and warns of one for a day to come', async () => {
    // Still the same day, whatever the hour
    vi.setSystemTime(dueAt('20260310') + 20 * MINUTE);
    const health = await checkBackupHealth(
      bucketOf({ 20269999: {}, 20260230: {}, 20260311: {}, 20260310: {}, 20260309: {} }),
    );
    expect(health.lastBackup?.date).toBe('20260310');
    expect(health).toMatchObject({ status: 'warning', missedBackups: [] });
    expect(messages(health)).toEqual([
      'There is an unexpected folder for 20260311, a day to come: a file in it with the name of a backup file would block the backup of that night',
    ]);
    const more = await checkBackupHealth(bucketOf({ 20260312: {}, 20260311: {}, 20260310: {} }));
    expect(messages(more)).toEqual([
      'There are 2 unexpected folders for days to come, from 20260311 on: a file in one with the name of a backup file would block the backup of that night',
    ]);
    // Also when there is no backup beside them
    const only = await checkBackupHealth(bucketOf({ 20260311: {} }));
    expect(only).toMatchObject({ status: 'critical', lastBackup: null });
    expect(messages(only)).toHaveLength(2);
  });

  it('ignores a folder that is no day, also between two backups', async () => {
    vi.setSystemTime(dueAt('20260301') + 60 * MINUTE);
    // 20260230 sorts between them, and read as a date it would be 2 March
    const bucket = bucketOf({ 20260301: {}, 20260230: { manifestAt: null }, 20260228: {} });
    const health = await checkBackupHealth(bucket);
    expect(health).toMatchObject({ status: 'healthy', missedBackups: [] });
    // The archive only: the manifest is read (v1.62.0)
    expect(vi.mocked(bucket.head).mock.calls).toEqual([['daily/20260228/kv-routes.ndjson.gz']]);
  });

  it('an earlier day whose manifest is empty is incomplete', async () => {
    const health = await checkBackupHealth(
      bucketOf({ 20260310: {}, 20260309: { manifestSize: 0 }, 20260308: {} }),
    );
    expect(health.missedBackups).toEqual([
      { from: '20260309', to: '20260309', days: 1, state: 'incomplete' },
    ]);
  });

  it.each([
    // Late from 24 hours + the grace: what the warning age allows beyond a day
    [27, 3 * 60, 0],
    [27, 3 * 60 + 1, 1],
    // A warning age under a day gives no negative grace
    [20, 0, 0],
    [20, 1, 1],
  ])(
    'with a warning age of %i hours, %i minutes after the due time: %i late day(s)',
    async (hours, after, late) => {
      vi.setSystemTime(dueAt('20260310') + after * MINUTE);
      const health = await checkBackupHealth(bucketOf({ 20260309: {}, 20260308: {} }), {
        warningAgeHours: hours,
      });
      expect(health.missedBackups).toHaveLength(late);
    },
  );

  it('stops after a week of cut-short runs and says so', async () => {
    const days: Record<string, Day> = { 20260310: {} };
    for (let day = 1; day <= 9; day += 1) days[`2026030${day}`] = { manifestAt: null };
    const bucket = bucketOf(days);
    const health = await checkBackupHealth(bucket);
    expect(health.missedBackups).toHaveLength(MAX_EARLIER_BACKUP_CHECKS);
    expect(health.missedBackups?.[0]?.from).toBe('20260303');
    expect(messages(health)).toContain(EARLIER_CHECK_LIMIT_REACHED);
    // The archive of each; its manifest is read (v1.62.0)
    expect(bucket.head).toHaveBeenCalledTimes(MAX_EARLIER_BACKUP_CHECKS);
  });

  it('says so when R2 cannot answer for an earlier day, naming nothing as missed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const health = await checkBackupHealth(bucketOf({ 20260310: {}, 20260309: {} }, () => true));
    expect(health).toMatchObject({ status: 'warning', missedBackups: [] });
    expect(messages(health)).toEqual([HEALTH_R2_ERRORS.earlier]);
    expect(error.mock.calls).toEqual([['[Backup] Health earlier-backup check failed: Error']]);
  });
});

describe('a backup that is being written', () => {
  const writing: Day = { manifestAt: null, archiveAt: dueAt('20260310') + 5_000 };

  it('is named, and the one before it is examined', async () => {
    vi.setSystemTime(dueAt('20260310') + MINUTE);
    const health = await checkBackupHealth(bucketOf({ 20260310: writing, 20260309: {} }));
    expect(health).toMatchObject({
      status: 'healthy',
      issues: [],
      backupInProgress: '20260310',
      missedBackups: [],
    });
    expect(health.lastBackup?.date).toBe('20260309');
  });

  it('may carry a time up to 5 minutes before the due time', async () => {
    const early: Day = { manifestAt: null, archiveAt: dueAt('20260310') - 5 * MINUTE };
    const bucket = bucketOf({ 20260310: early, 20260309: {} });
    for (const now of [-5 * MINUTE, MINUTE]) {
      vi.setSystemTime(dueAt('20260310') + now);
      expect(await checkBackupHealth(bucket)).toMatchObject({ backupInProgress: '20260310' });
    }
    vi.setSystemTime(dueAt('20260310') - 5 * MINUTE - 1);
    expect(await checkBackupHealth(bucket)).not.toHaveProperty('backupInProgress');
  });

  it('goes by the hour it was stored under, and only for as long as a run may take', async () => {
    // Stored under another hour of that day, before it was moved to today's
    const own = dayStart('20260310') + ((BACKUP_DUE_HOUR_UTC + 7) % 24) * 60 * MINUTE;
    const underOwn = (archiveAt: number) => {
      const bucket = bucketOf({ 20260310: { manifestAt: null, archiveAt }, 20260309: {} });
      const head = async (key: string) => {
        const object = await bucket.head(key);
        const customMetadata = { dueAt: String(own) };
        return object && key.includes('20260310') ? { ...object, customMetadata } : object;
      };
      return { ...bucket, head } as unknown as R2Bucket;
    };
    const inProgress = async (now: number, archiveAt: number) => {
      vi.setSystemTime(now);
      return (await checkBackupHealth(underOwn(archiveAt))).backupInProgress;
    };
    expect(await inProgress(own + MINUTE, own + 5_000)).toBe('20260310');
    expect(await inProgress(dueAt('20260310') + MINUTE, own + 5_000)).toBeUndefined();
    expect(await inProgress(own + MINUTE, own + RUN_IN_PROGRESS_MS + 1)).toBeUndefined();
    expect(await inProgress(own + MINUTE, own - 5 * MINUTE - 1)).toBeUndefined();
  });

  it('is a warning when it is the first one', async () => {
    vi.setSystemTime(dueAt('20260310') + MINUTE);
    const health = await checkBackupHealth(bucketOf({ 20260310: writing }));
    expect(health).toMatchObject({
      status: 'warning',
      lastBackup: null,
      backupInProgress: '20260310',
    });
  });

  it.each<[string, number, Day]>([
    ['a run that ended without a manifest', RUN_IN_PROGRESS_MS + 1, writing],
    [
      'an archive from over 5 minutes before the due time',
      MINUTE,
      { ...writing, archiveAt: dueAt('20260310') - 5 * MINUTE - 1 },
    ],
    ['an empty archive', MINUTE, { ...writing, archiveSize: 0 }],
    ['no archive', MINUTE, { ...writing, archiveAt: null }],
  ])('%s is not one: critical', async (_what, sinceDue, day) => {
    vi.setSystemTime(dueAt('20260310') + sinceDue);
    const health = await checkBackupHealth(bucketOf({ 20260310: day, 20260309: {} }));
    expect(health.status).toBe('critical');
    expect(health.lastBackup?.date).toBe('20260310');
    expect(health).not.toHaveProperty('backupInProgress');
  });

  it('is not assumed when R2 cannot answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.setSystemTime(dueAt('20260310') + MINUTE);
    const health = await checkBackupHealth(
      bucketOf({ 20260310: writing, 20260309: {} }, key => key.includes('20260310')),
    );
    expect(health.status).toBe('critical');
    expect(health).not.toHaveProperty('backupInProgress');
  });
});

describe('an environment without the daily cron', () => {
  const config = { dailyBackupScheduled: false };

  it('has no fault in an empty bucket', async () => {
    const health = await checkBackupHealth(bucketOf({}), config);
    expect(health).toMatchObject({
      status: 'healthy',
      lastBackup: null,
      issues: [],
      dailyBackupScheduled: false,
      checks: { backupExists: false, backupAge: 'ok' },
    });
  });

  it('has none in an old backup with gaps, and still judges its content', async () => {
    const old = { 20260101: {}, 20251201: {} };
    const health = await checkBackupHealth(bucketOf(old), config);
    expect(health).toMatchObject({ status: 'healthy', issues: [], dailyBackupScheduled: false });
    expect(health).not.toHaveProperty('missedBackups');

    const damaged = await checkBackupHealth(bucketOf({ 20260101: { manifestAt: null } }), config);
    expect(damaged.status).toBe('critical');
  });
});

describe('the health endpoint', () => {
  it.each([
    ['production', 'critical'],
    ['development', 'healthy'],
  ])('knows whether a backup is due: an empty bucket in %s is %s', async (name, status) => {
    const { ctx, settled } = createSettlingExecutionContext();
    const response = await worker.fetch(
      new Request('https://bifrost.example.com/api/backups/health', {
        headers: { 'X-Admin-Key': 'test-api-key-12345' },
      }),
      {
        ...env,
        ADMIN_API_DOMAIN: 'bifrost.example.com',
        ENVIRONMENT: name,
        BACKUP_BUCKET: bucketOf({}),
      } as unknown as Bindings,
      ctx,
    );
    await settled();
    expect(await response.json()).toMatchObject({ status, lastBackup: null });
  });
});

describe('the day a run belongs to', () => {
  it('is the day it was due, also when it starts after midnight UTC', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.setSystemTime(new Date('2026-03-11T00:04:00Z'));
    const result = await handleScheduled(env as unknown as Bindings, dueAt('20260310'));
    expect(result.manifest?.date).toBe('20260310');
    expect(await env.BACKUP_BUCKET.head('daily/20260310/manifest.json')).not.toBeNull();
    expect(await env.BACKUP_BUCKET.head('daily/20260311/manifest.json')).toBeNull();
  });

  it('is taken from the cron event', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.setSystemTime(new Date('2026-04-02T00:04:00Z'));
    const { ctx, settled } = createSettlingExecutionContext();
    await worker.scheduled(
      {
        cron: BACKUP_CRON,
        scheduledTime: dueAt('20260401'),
        type: 'scheduled',
      } as unknown as ScheduledEvent,
      env as unknown as Bindings,
      ctx,
    );
    await settled();
    expect(await env.BACKUP_BUCKET.head('daily/20260401/manifest.json')).not.toBeNull();
    expect(await env.BACKUP_BUCKET.head('daily/20260402/manifest.json')).toBeNull();
  });
});
