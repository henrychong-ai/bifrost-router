import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupArchiveKey } from '../src/backup/constants';
import { DAY_MS, dayOf, dueAt } from '../src/backup/days';
import { SIZE_LOG_MESSAGE } from '../src/db/size-watch';
import worker from '../src/index';
import type { Bindings } from '../src/types';
import { BACKUP_SLACK, SLACK_API, SLACK_TOKEN, slackOk } from './slack-fixture';

/** When the last backup was due: a run for a night to come refuses (v1.62.0). */
const lastDue = (): number => {
  const due = dueAt(dayOf(Date.now()));
  return due <= Date.now() ? due : due - DAY_MS;
};

// A night has one backup, and each test here makes it anew
beforeEach(async () => {
  const { objects } = await env.BACKUP_BUCKET.list();
  await env.BACKUP_BUCKET.delete(objects.map(({ key }) => key));
});

/**
 * The Worker's scheduled() entry point: the daily backup cron runs the KV
 * backup inside waitUntil and logs its outcome, success or failure; a failure
 * also rejects the backup's waitUntil promise (v1.37.1).
 *
 * Returns how each waitUntil promise settled, in registration order.
 */
async function runCron(cron: string, bindings: Bindings): Promise<PromiseSettledResult<unknown>[]> {
  const pending: Promise<unknown>[] = [];
  await worker.scheduled(
    { cron, scheduledTime: lastDue(), type: 'scheduled' } as unknown as ScheduledEvent,
    bindings,
    {
      waitUntil: (p: Promise<unknown>) => {
        pending.push(p);
      },
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext,
  );
  return Promise.allSettled(pending);
}

/** A D1 stand-in that records whether the unified-traffic prune ran. */
function pruneDb(): { db: D1Database; pruned: () => boolean } {
  let pruned = false;
  const db = {
    prepare: () => ({
      bind: () => ({
        run: async () => {
          pruned = true;
          return { meta: { changes: 0 } };
        },
      }),
    }),
  } as unknown as D1Database;
  return { db, pruned: () => pruned };
}

describe('scheduled backup cron', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs a completed backup with its route count', async () => {
    await env.ROUTES.put(
      'links.example.com:/scheduled-dispatch',
      JSON.stringify({
        path: '/scheduled-dispatch',
        type: 'redirect',
        target: 'https://example.com',
      }),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    const settled = await runCron('0 20 * * *', env as unknown as Bindings);

    const lines = log.mock.calls.map(args => String(args[0]));
    expect(
      lines.some(line => /^\[Scheduled\] Backup completed in \d+ms - \d+ routes$/.test(line)),
    ).toBe(true);
    expect(settled).toEqual([{ status: 'fulfilled', value: undefined }]);
  });

  it('logs a failed backup with its error, then rejects its waitUntil (v1.37.1)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const settled = await runCron('0 20 * * *', {
      ...env,
      BACKUP_BUCKET: undefined,
    } as unknown as Bindings);

    // One log line per failure, fixed text
    expect(error.mock.calls.map(args => String(args[0]))).toEqual([
      '[Scheduled] Backup failed: BACKUP_BUCKET not configured',
    ]);
    // The rejection is the invocation outcome the runtime records
    expect(settled).toHaveLength(1);
    const [backup] = settled;
    expect(backup.status).toBe('rejected');
    expect((backup as PromiseRejectedResult).reason).toBeInstanceOf(Error);
    expect(((backup as PromiseRejectedResult).reason as Error).message).toBe(
      'Backup failed: BACKUP_BUCKET not configured',
    );
  });

  it('says at error level that a record with a number too large was left out (v1.62.0)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.ROUTES.put('links.example.com:/large', '{"a":1e999}');
    const [backup] = await runCron('0 20 * * *', env as unknown as Bindings);
    await env.ROUTES.delete('links.example.com:/large');
    expect(backup.status).toBe('fulfilled');
    expect(error.mock.calls.map(args => String(args[0]))).toEqual([
      '[Scheduled] Backup skipped 1 record(s): 0 not JSON, 0 over the record line limit, 1 with a number too large to keep',
    ]);
  });

  // v1.37.1: every log line carries fixed text only; a stored value that is
  // not JSON used to reach them through the parse error. v1.38.0: such a value
  // is skipped and counted, logged by its key only, and the backup succeeds
  // (it used to fail every nightly run until someone deleted the record).
  it('keeps a malformed stored value out of every log line, and backs up past it', async () => {
    // Short and bare: V8's parse error quotes the first ten characters
    const secret = 'zq7f3a91x';
    await env.ROUTES.put('links.example.com:/malformed', secret);
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map(level =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    try {
      const [backup] = await runCron('0 20 * * *', env as unknown as Bindings);
      expect(backup.status).toBe('fulfilled');
      const logged = spies.flatMap(spy =>
        spy.mock.calls
          .flat()
          .map(arg =>
            arg instanceof Error
              ? `${arg.message} ${arg.stack ?? ''} ${String(arg.cause)}`
              : String(arg),
          ),
      );
      // Named by its key, never its value
      expect(logged).toContain(
        '[Backup] Skipped a KV record that is not JSON: links.example.com:/malformed',
      );
      // v1.40.0: the completed run says at error level that it skipped records
      expect(spies[2]?.mock.calls.map(args => String(args[0]))).toContain(
        '[Scheduled] Backup skipped 1 record(s): 1 not JSON, 0 over the record line limit, 0 with a number too large to keep',
      );
      expect(logged.join('\n')).not.toContain(secret);
    } finally {
      await env.ROUTES.delete('links.example.com:/malformed');
    }
  });

  it('rejects a platform error with the generic text and logs its class once', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failingKv = {
      list: async () => {
        throw new Error('KV list unavailable: internal detail');
      },
    } as unknown as KVNamespace;

    const [backup] = await runCron('0 20 * * *', {
      ...env,
      ROUTES: failingKv,
    } as unknown as Bindings);

    expect(((backup as PromiseRejectedResult).reason as Error).message).toBe(
      'Backup failed: Storage or platform error',
    );
    // The platform error is logged once, by its class only (v1.39.0): a
    // message can quote a key or a stored value
    expect(errorLog.mock.calls).toEqual([
      ['[Backup] Platform error at step list: Error'],
      ['[Scheduled] Backup failed: Storage or platform error'],
    ]);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('internal detail');
  });

  // A SyntaxError's message can quote the text it failed to parse, so a
  // non-fixed one is logged by name only.
  it('logs a stray SyntaxError by name only, never its message', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failingKv = {
      list: async () => {
        throw new SyntaxError('Unexpected token, "zq7f3a91x" is not valid JSON');
      },
    } as unknown as KVNamespace;

    const [backup] = await runCron('0 20 * * *', {
      ...env,
      ROUTES: failingKv,
    } as unknown as Bindings);

    expect(((backup as PromiseRejectedResult).reason as Error).message).toBe(
      'Backup failed: Storage or platform error',
    );
    expect(errorLog.mock.calls).toEqual([
      ['[Backup] Platform error at step list: SyntaxError'],
      ['[Scheduled] Backup failed: Storage or platform error'],
    ]);
  });

  it('keeps the unified-traffic prune tracked and running when the backup fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, pruned } = pruneDb();

    const settled = await runCron('0 20 * * *', {
      ...env,
      BACKUP_BUCKET: undefined,
      DB: db,
      UNIFIED_TRAFFIC_CUTOVER_AT: '2026-01-01T00:00:00Z',
      UNIFIED_TRAFFIC_RETENTION_DAYS: '30',
    } as unknown as Bindings);

    // Two promises: the backup's rejection does not stand in for the prune's
    expect(settled.map(result => result.status)).toEqual(['rejected', 'fulfilled']);
    expect(pruned()).toBe(true);
  });

  it('registers no prune before the unified-traffic cutover', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { db, pruned } = pruneDb();

    const settled = await runCron('0 20 * * *', {
      ...env,
      DB: db,
      UNIFIED_TRAFFIC_CUTOVER_AT: '2999-01-01T00:00:00Z',
      UNIFIED_TRAFFIC_RETENTION_DAYS: '30',
    } as unknown as Bindings);

    expect(settled).toHaveLength(1);
    expect(pruned()).toBe(false);
  });
});

/** The environment with the backup alerts switched on. */
const configured = (extra: Partial<Bindings> = {}) =>
  ({ ...env, ...BACKUP_SLACK, ...extra }) as unknown as Bindings;

// The alert step runs inside the backup's waitUntil, after handleScheduled.
// The test environment sets no BACKUP_ALERT_SLACK_CHANNEL, so every test above
// also runs with alerting unconfigured.
describe('scheduled backup alerting', () => {
  const unbound = { BACKUP_BUCKET: undefined } as unknown as Partial<Bindings>;

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => slackOk()),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends nothing and logs nothing about alerting while the channel is unset', async () => {
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map(level =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );

    const [backup] = await runCron('0 20 * * *', {
      ...env,
      BACKUP_BUCKET: undefined,
    } as unknown as Bindings);

    expect(backup?.status).toBe('rejected');
    expect(fetch).not.toHaveBeenCalled();
    const lines = spies
      .flatMap(spy => spy.mock.calls.map(args => String(args[0])))
      // The size of the database, logged after every daily backup
      .filter(line => !line.includes(SIZE_LOG_MESSAGE));
    expect(lines).toEqual(['[Scheduled] Backup failed: BACKUP_BUCKET not configured']);
  });

  it('alerts on a failed backup, and the invocation still fails', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const [backup] = await runCron('0 20 * * *', configured(unbound));

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(url).toBe(SLACK_API);
    const payload = JSON.parse(String(init?.body));
    expect(payload.text).toMatch(/^Bifrost backup FAILED/);
    expect(payload.attachments[0].blocks[1].fields[1].text).toBe(
      '*Reason:*\nBACKUP_BUCKET not configured',
    );
    expect(((backup as PromiseRejectedResult).reason as Error).message).toBe(
      'Backup failed: BACKUP_BUCKET not configured',
    );
    expect(log).toHaveBeenCalledWith('[Backup] Alert sent');
  });

  it('checks health after a successful backup and alerts when it is not healthy', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const [backup] = await runCron('0 20 * * *', configured());

    expect(backup).toEqual({ status: 'fulfilled', value: undefined });
    // The test store holds far fewer routes than the default minimum (100),
    // so the real health check of the backup just written warns
    expect(fetch).toHaveBeenCalledOnce();
    const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(payload.text).toMatch(/^Bifrost backup WARNING/);
    expect(payload.attachments[0].blocks[2].text.text).toMatch(
      /Route count \(\d+\) below minimum expected \(100\)/,
    );
  });

  it('fails and alerts when what is stored for the night cannot be its backup (v1.62.0)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const key = backupArchiveKey(dayOf(lastDue()));
    await env.BACKUP_BUCKET.put(key, 'x', { customMetadata: { routeCount: '1' } });

    const [backup] = await runCron('0 20 * * *', configured());

    const reason =
      'The archive already stored for this night does not verify: nothing was replaced';
    expect(((backup as PromiseRejectedResult).reason as Error).message).toBe(
      `Backup failed: ${reason}`,
    );
    const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(payload.attachments[0].blocks[1].fields[1].text).toBe(`*Reason:*\n${reason}`);
    expect(await (await env.BACKUP_BUCKET.get(key))?.text()).toBe('x');
  });

  it('awaits the alert before the invocation settles (not fire-and-forget)', async () => {
    const order: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      if (line === '[Backup] Alert sent') order.push('alert sent');
    });
    vi.mocked(fetch).mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      return slackOk();
    });

    const [backup] = await runCron('0 20 * * *', configured(unbound)).then(settled => {
      order.push('invocation settled');
      return settled;
    });

    expect(backup?.status).toBe('rejected');
    expect(order).toEqual(['alert sent', 'invocation settled']);
  });

  it('a failed delivery never changes the cron outcome', async () => {
    vi.mocked(fetch).mockRejectedValue(new Error(`offline ${SLACK_TOKEN}`));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const [succeeded] = await runCron('0 20 * * *', configured());
    const [failed] = await runCron('0 20 * * *', configured(unbound));

    expect(succeeded).toEqual({ status: 'fulfilled', value: undefined });
    expect(((failed as PromiseRejectedResult).reason as Error).message).toBe(
      'Backup failed: BACKUP_BUCKET not configured',
    );
    expect(warn.mock.calls).toEqual([
      ['[Backup] Alert failed (network)'],
      ['[Backup] Alert failed (network)'],
    ]);
  });
});
