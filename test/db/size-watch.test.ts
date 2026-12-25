/**
 * The daily backup cron logs how large the database is and warns from the
 * threshold on. The log line stands by itself; the notice goes the backup alerts' way.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_CRON } from '../../src/backup/constants';
import {
  DATABASE_LIMIT_BYTES,
  DATABASE_WARN_BYTES,
  reportDatabaseSize,
  SIZE_LOG_MESSAGE,
  SIZE_NOTICE_LOG_MESSAGE,
  SIZE_READ_TIMEOUT_MS,
} from '../../src/db/size-watch';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import { SLACK_API, SLACK_CHANNEL, SLACK_TOKEN, slackOk, slackRefused } from '../slack-fixture';

/** A database whose every answer is `answer`. */
const database = (answer: () => Promise<unknown>) =>
  ({ prepare: () => ({ all: answer }) }) as unknown as D1Database;
const ofSize = (size_after: unknown) =>
  database(async () => ({ results: [], meta: { size_after } }));

const bindings = (
  DB: D1Database,
  slack: { [Name in keyof Bindings]?: Bindings[Name] | undefined } = {},
) =>
  ({
    ...env,
    DB,
    ENVIRONMENT: 'production',
    SLACK_BOT_TOKEN: SLACK_TOKEN,
    BACKUP_ALERT_SLACK_CHANNEL: SLACK_CHANNEL,
    ...slack,
  }) as Bindings;

let printed: string[];

/** The size lines of the test so far. */
const lines = () =>
  printed
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line) as Record<string, unknown>)
    .filter(line => line['message'] === SIZE_LOG_MESSAGE)
    .map(({ message: _message, ...rest }) => rest);

/** Why each notice that was not sent was not. */
const unsent = () =>
  printed
    .filter(line => line.includes(SIZE_NOTICE_LOG_MESSAGE))
    .map(line => JSON.parse(line) as unknown);
const notSent = (reason: string) => ({ level: 'warn', message: SIZE_NOTICE_LOG_MESSAGE, reason });

/** The configured limits, in the megabytes that the lines name: an operator may lower them. */
const WARN_MB = DATABASE_WARN_BYTES / 1_000_000;
const LIMIT_MB = DATABASE_LIMIT_BYTES / 1_000_000;
const LARGE = {
  level: 'warn',
  state: 'large',
  warnFromMegabytes: WARN_MB,
  limitMegabytes: LIMIT_MB,
};

beforeEach(() => {
  printed = [];
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => slackOk());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The size the runtime gives for the real database of the test. */
const localSize = async () => (await env.DB.prepare('SELECT 1').all()).meta.size_after;

describe('reportDatabaseSize', () => {
  it('below the threshold: one short line, no notice', async () => {
    await reportDatabaseSize(bindings(ofSize(DATABASE_WARN_BYTES / 4)));
    await reportDatabaseSize(bindings(ofSize(DATABASE_WARN_BYTES - 1)));
    expect(lines()).toEqual([
      { level: 'info', state: 'ok', megabytes: Math.round(WARN_MB / 4) },
      { level: 'info', state: 'ok', megabytes: WARN_MB },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['at', DATABASE_WARN_BYTES, WARN_MB],
    ['above', DATABASE_LIMIT_BYTES - 1, LIMIT_MB],
  ])('%s the threshold: one line and one notice', async (_where, bytes, megabytes) => {
    await reportDatabaseSize(bindings(ofSize(bytes)));
    expect(lines()).toEqual([{ ...LARGE, megabytes }]);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe(SLACK_API);
    const { channel, text } = JSON.parse(String(init?.body)) as { channel: string; text: string };
    expect(channel).toBe(SLACK_CHANNEL);
    expect(text).toContain(`Bifrost database is large (production): ${megabytes} MB`);
    expect(text).toContain(`Cloudflare stops it at ${LIMIT_MB} MB`);
    expect(text).toContain('visits and audit rows are lost silently, and feedback fails');
  });

  it('without a channel the line stands by itself, whatever the token', async () => {
    for (const channel of ['', undefined]) {
      await reportDatabaseSize(
        bindings(ofSize(DATABASE_WARN_BYTES), { BACKUP_ALERT_SLACK_CHANNEL: channel }),
      );
    }
    expect(lines()).toEqual([
      { ...LARGE, megabytes: WARN_MB },
      { ...LARGE, megabytes: WARN_MB },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { BACKUP_ALERT_SLACK_CHANNEL: '#planted' },
    { SLACK_BOT_TOKEN: undefined },
    { SLACK_BOT_TOKEN: 'planted' },
  ])('says that the channel or the token cannot be used, and sends nothing: %j', async slack => {
    await reportDatabaseSize(bindings(ofSize(DATABASE_WARN_BYTES), slack));
    expect(lines()).toEqual([{ ...LARGE, megabytes: WARN_MB }]);
    expect(unsent()).toEqual([notSent('config_invalid')]);
    expect(fetch).not.toHaveBeenCalled();
    expect(printed.join('\n')).not.toContain('planted');
  });

  it('a notice that fails is one more line and nothing else', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('PLANTED', { status: 500 }));
    await reportDatabaseSize(bindings(ofSize(DATABASE_WARN_BYTES)));
    vi.mocked(fetch).mockRejectedValueOnce(new Error(`PLANTED ${SLACK_TOKEN}`));
    await reportDatabaseSize(bindings(ofSize(DATABASE_WARN_BYTES)));
    // Slack refuses with HTTP 200
    vi.mocked(fetch).mockResolvedValueOnce(slackRefused('not_in_channel'));
    await reportDatabaseSize(bindings(ofSize(DATABASE_WARN_BYTES)));
    const large = { ...LARGE, megabytes: WARN_MB };
    expect(lines()).toEqual([large, large, large]);
    expect(unsent()).toEqual(['http_status', 'network', 'not_in_channel'].map(notSent));
    const all = printed.join('\n');
    for (const secret of ['PLANTED', SLACK_TOKEN, SLACK_CHANNEL]) expect(all).not.toContain(secret);
  });

  it.each([undefined, null, '377', 0, -1, 1.5, Number.NaN, 2 ** 60])(
    'a size of %s is not assessed',
    async size => {
      await reportDatabaseSize(bindings(ofSize(size)));
      expect(lines()).toEqual([{ level: 'warn', state: 'not_assessed', reason: 'no_size' }]);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('an answer without meta, a failed read and no database are not assessed', async () => {
    await reportDatabaseSize(bindings(database(async () => null)));
    await reportDatabaseSize(
      bindings(
        database(async () => {
          throw new Error('D1_ERROR: unavailable PLANTED');
        }),
      ),
    );
    await reportDatabaseSize({ ...bindings(ofSize(1)), DB: undefined } as unknown as Bindings);
    expect(lines()).toMatchObject([
      { state: 'not_assessed', reason: 'no_size' },
      { state: 'not_assessed', reason: 'read_failed' },
      { state: 'not_assessed', reason: 'read_failed' },
    ]);
    expect(printed.join('\n')).not.toContain('PLANTED');
  });

  it('a database that never answers does not hold the cron', async () => {
    vi.useFakeTimers();
    const report = reportDatabaseSize(bindings(database(() => new Promise(() => {}))));
    await vi.advanceTimersByTimeAsync(SIZE_READ_TIMEOUT_MS);
    await report;
    expect(lines()).toMatchObject([{ state: 'not_assessed', reason: 'read_failed' }]);
  });

  it('the runtime gives the size in bytes with every result', async () => {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS size_probe (text TEXT)').run();
    const before = await localSize();
    await env.DB.prepare('INSERT INTO size_probe VALUES (?)').bind('x'.repeat(1_000_000)).run();
    const grown = (await localSize()) - before;
    // A little less than the text: SQLite fills pages that were free before
    expect(grown).toBeGreaterThan(950_000);
    expect(grown).toBeLessThan(1_100_000);
    await env.DB.prepare('DROP TABLE size_probe').run();
  });
});

/** One scheduled run without a backup bucket, so its backup fails at once. */
async function run(cron: string, DB: D1Database): Promise<PromiseSettledResult<unknown>[]> {
  const waits: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => waits.push(promise),
  } as unknown as ExecutionContext;
  const event = { cron, scheduledTime: 0 } as unknown as ScheduledEvent;
  const quiet = { BACKUP_ALERT_SLACK_CHANNEL: '', BACKUP_BUCKET: undefined };
  await worker.scheduled(event, bindings(DB, quiet), ctx);
  return Promise.allSettled(waits);
}

describe('the cron it runs in', () => {
  it('is the daily backup, whose own outcome stays, also after a failed backup', async () => {
    for (const DB of [ofSize(DATABASE_WARN_BYTES), ofSize(undefined)]) {
      expect(await run(BACKUP_CRON, DB)).toMatchObject([
        { status: 'rejected', reason: { message: 'Backup failed: BACKUP_BUCKET not configured' } },
      ]);
    }
    expect(lines()).toEqual([
      { ...LARGE, megabytes: WARN_MB },
      { level: 'warn', state: 'not_assessed', reason: 'no_size' },
    ]);
  });

  it('is no other run of the day', async () => {
    await run('', ofSize(DATABASE_WARN_BYTES));
    await run('*/30 * * * *', ofSize(DATABASE_WARN_BYTES));
    expect(lines()).toEqual([]);
  });
});
