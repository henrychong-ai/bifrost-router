/**
 * Unit tests for the R2 event-notification audit consumer (v1.28.0).
 *
 * Layer 1 of the external R2 operations audit capture
 * (see README.md "External R2 operations audit capture"). Exercises:
 *  - flag gate (R2_EVENT_AUDIT !== 'on' → ackAll, no rows)
 *  - external events recorded as source='r2_event' with the unattributed actor
 *  - event-level idempotency (redelivered fingerprint → no duplicate row, and
 *    a redelivered CORRELATED event never re-surfaces as a false external row)
 *  - correlation dedup via exact path + structured rename/move detail matching
 *    (substring containment removed — cross-object coincidences must NOT match)
 *  - one-event-per-entry consumption slots (external overwrite not swallowed)
 *  - feedback-bucket events always recorded, attributed to the feedback
 *    pipeline when a domain='feedback' row exists in the window
 *  - daily backup system attribution; malformed events; malformed eventTime
 *    degrading to a best-effort external row
 *
 * Real miniflare D1 harness (env.DB) + hand-authored DDL mirroring
 * drizzle/0010 (audit_logs.source, r2_event_correlations, r2_event_seen).
 * Path matching is exact-only in this deployment because each environment
 * binds its own buckets; no shared-bucket suffix matching is required.
 */

import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dueAt } from '../../src/backup/days';
import { _internal, handleR2EventBatch, type R2EventMessage } from '../../src/queue/r2-events';
import type { Bindings } from '../../src/types';

const AUDIT_DDL = `
  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    domain TEXT NOT NULL,
    action TEXT NOT NULL,
    actor_login TEXT,
    actor_name TEXT,
    path TEXT,
    details TEXT,
    ip_address TEXT,
    source TEXT NOT NULL DEFAULT 'bifrost',
    created_at INTEGER DEFAULT (unixepoch()) NOT NULL
  )`;

const CORRELATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS r2_event_correlations (
    audit_id INTEGER NOT NULL,
    event_kind TEXT NOT NULL,
    event_time INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (audit_id, event_kind)
  )`;

const SEEN_DDL = `
  CREATE TABLE IF NOT EXISTS r2_event_seen (
    fingerprint TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  )`;

interface AuditRow {
  id: number;
  domain: string;
  action: string;
  actor_login: string | null;
  path: string | null;
  details: string | null;
  source: string;
}

function makeEvent(overrides: Partial<R2EventMessage> = {}): R2EventMessage {
  return {
    account: 'test-account',
    action: 'PutObject',
    bucket: 'files',
    object: { key: 'docs/report.pdf', size: 1024, eTag: 'abc123' },
    eventTime: new Date().toISOString(),
    ...overrides,
  };
}

interface FakeMessage {
  body: R2EventMessage;
  acked: boolean;
  retried: boolean;
  ack: () => void;
  retry: () => void;
}

function makeBatch(events: R2EventMessage[]): {
  batch: MessageBatch<R2EventMessage>;
  messages: FakeMessage[];
  ackAllCalled: () => boolean;
} {
  let ackAll = false;
  const messages: FakeMessage[] = events.map(body => {
    const m: FakeMessage = {
      body,
      acked: false,
      retried: false,
      ack: () => {
        m.acked = true;
      },
      retry: () => {
        m.retried = true;
      },
    };
    return m;
  });
  const batch = {
    queue: 'bifrost-r2-events',
    messages,
    ackAll: () => {
      ackAll = true;
    },
    retryAll: () => {},
  } as unknown as MessageBatch<R2EventMessage>;
  return { batch, messages, ackAllCalled: () => ackAll };
}

function envWith(flag: string): Bindings {
  return { ...env, R2_EVENT_AUDIT: flag } as Bindings;
}

async function allAudit(): Promise<AuditRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT id, domain, action, actor_login, path, details, source FROM audit_logs ORDER BY id',
  ).all<AuditRow>();
  return results;
}

/** The consumer's outcome lines for one batch of `events`, parsed. */
async function outcomeLines(events: R2EventMessage[]): Promise<Record<string, unknown>[]> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
  try {
    await handleR2EventBatch(makeBatch(events).batch, envWith('on'));
  } finally {
    spy.mockRestore();
  }
  return lines
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line) as Record<string, unknown>)
    .filter(line => String(line['message']).startsWith('r2-event-'));
}

async function insertBifrostAudit(
  action: string,
  path: string,
  details: Record<string, unknown> | null = null,
  domain = 'storage',
): Promise<number> {
  const result = await env.DB.prepare(
    `INSERT INTO audit_logs (domain, action, actor_login, path, details, source)
     VALUES (?1, ?2, 'admin@example.com', ?3, ?4, 'bifrost') RETURNING id`,
  )
    .bind(domain, action, path, details ? JSON.stringify(details) : null)
    .first<{ id: number }>();
  if (!result) throw new Error('insert failed');
  return result.id;
}

/** So many seconds after the backup of this night was due. */
const after = (night: string, seconds: number) =>
  new Date(dueAt(night) + seconds * 1000).toISOString();

const eventRows = async () => (await allAudit()).filter(row => row.source === 'r2_event');

/** What an event in the backup bucket is credited to. */
const creditOf = async (key: string, eventTime: string, more: Partial<R2EventMessage> = {}) => {
  const object = { key, size: 20, eTag: `${key}${eventTime}` };
  const event = makeEvent({ bucket: 'bifrost-backups', object, eventTime, ...more });
  await handleR2EventBatch(makeBatch([event]).batch, envWith('on'));
  const [row] = await allAudit();
  expect(row).toMatchObject({ source: 'r2_event' });
  return row?.actor_login;
};

describe('handleR2EventBatch', () => {
  beforeAll(async () => {
    await env.DB.prepare(AUDIT_DDL).run();
    await env.DB.prepare(CORRELATIONS_DDL).run();
    await env.DB.prepare(SEEN_DDL).run();
  });

  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM audit_logs').run();
    await env.DB.prepare('DELETE FROM r2_event_correlations').run();
    await env.DB.prepare('DELETE FROM r2_event_seen').run();
  });

  describe('flag gate', () => {
    it('acks and discards the whole batch when the flag is off', async () => {
      const { batch, ackAllCalled } = makeBatch([makeEvent()]);
      await handleR2EventBatch(batch, envWith('off'));
      expect(ackAllCalled()).toBe(true);
      expect(await allAudit()).toHaveLength(0);
    });
  });

  // Each outcome line that wrote a row names it by `auditId` (v1.47.0), never
  // the object key; a redelivery writes no row and names none
  describe('outcome lines', () => {
    it.each([
      [
        'an external event',
        makeEvent({ object: { key: 'docs/outcome-key.pdf', size: 1 } }),
        'r2-event-external',
      ],
      [
        'a backup write',
        makeEvent({
          bucket: 'bifrost-backups',
          object: { key: 'daily/20260101/kv-routes.ndjson.gz', size: 1 },
          eventTime: after('20260101', 30),
        }),
        'r2-event-system-attributed',
      ],
      [
        'a feedback artifact',
        makeEvent({
          bucket: 'bifrost-feedback',
          object: { key: 'feedback/outcome-key.png', size: 1 },
        }),
        'r2-event-feedback',
      ],
      [
        'a malformed event time',
        makeEvent({ eventTime: 'not a time', object: { key: 'outcome-key', size: 1 } }),
        'r2-event-external',
      ],
    ])('%s names the row it wrote', async (_label, event, message) => {
      const lines = await outcomeLines([event]);
      const rows = await allAudit();
      expect(rows).toHaveLength(1);
      expect(lines).toEqual([
        { level: 'info', message, action: 'PutObject', bucket: event.bucket, auditId: rows[0]?.id },
      ]);
      expect(JSON.stringify(lines)).not.toContain('outcome-key');
    });

    it('a redelivery writes no row and names none', async () => {
      const event = makeEvent();
      await outcomeLines([event]);
      const lines = await outcomeLines([event]);
      expect(await allAudit()).toHaveLength(1);
      expect(lines).toEqual([
        { level: 'info', message: 'r2-event-duplicate', action: 'PutObject', bucket: 'files' },
      ]);
    });
  });

  describe('external events', () => {
    it('records an unmatched PutObject as external r2_object_create', async () => {
      const { batch, messages } = makeBatch([makeEvent()]);
      await handleR2EventBatch(batch, envWith('on'));

      expect(messages[0].acked).toBe(true);
      const rows = await allAudit();
      expect(rows).toHaveLength(1);
      expect(rows[0].action).toBe('r2_object_create');
      expect(rows[0].source).toBe('r2_event');
      expect(rows[0].actor_login).toBe('external-unattributed');
      expect(rows[0].path).toBe('files/docs/report.pdf');
      const details = JSON.parse(rows[0].details ?? '{}');
      expect(details.r2Action).toBe('PutObject');
      expect(details.eTag).toBe('abc123');
    });

    it('records an unmatched DeleteObject as external r2_object_delete', async () => {
      const { batch } = makeBatch([makeEvent({ action: 'DeleteObject' })]);
      await handleR2EventBatch(batch, envWith('on'));

      const rows = await allAudit();
      expect(rows).toHaveLength(1);
      expect(rows[0].action).toBe('r2_object_delete');
      expect(rows[0].source).toBe('r2_event');
    });

    it('acks structurally malformed messages without recording rows', async () => {
      const malformed = { account: 'x', action: 'PutObject' } as unknown as R2EventMessage;
      const { batch, messages } = makeBatch([malformed]);
      await handleR2EventBatch(batch, envWith('on'));

      expect(messages[0].acked).toBe(true);
      expect(await allAudit()).toHaveLength(0);
    });

    it('degrades a malformed eventTime to a best-effort external row (no retry burn)', async () => {
      const { batch, messages } = makeBatch([makeEvent({ eventTime: 'not-a-timestamp' })]);
      await handleR2EventBatch(batch, envWith('on'));

      expect(messages[0].acked).toBe(true);
      expect(messages[0].retried).toBe(false);
      const rows = await allAudit();
      expect(rows).toHaveLength(1);
      expect(rows[0].actor_login).toBe('external-unattributed');
      expect(JSON.parse(rows[0].details ?? '{}').malformedEventTime).toBe(true);
    });
  });

  describe('event-level idempotency (at-least-once delivery)', () => {
    it('a redelivered external event does not insert a duplicate row', async () => {
      const event = makeEvent();
      const first = makeBatch([event]);
      await handleR2EventBatch(first.batch, envWith('on'));
      const second = makeBatch([event]); // identical fingerprint = redelivery
      await handleR2EventBatch(second.batch, envWith('on'));

      expect(second.messages[0].acked).toBe(true);
      expect(await allAudit()).toHaveLength(1);
    });

    it('a redelivered CORRELATED event is acked without becoming a false external row', async () => {
      await insertBifrostAudit('r2_upload', 'files/docs/report.pdf', {
        bucket: 'files',
        key: 'docs/report.pdf',
      });
      const event = makeEvent();
      await handleR2EventBatch(makeBatch([event]).batch, envWith('on'));
      // Redelivery: slot already claimed by THIS event — must dedupe on the
      // fingerprint, not fall through to an external insert (the original bug).
      const redelivery = makeBatch([event]);
      await handleR2EventBatch(redelivery.batch, envWith('on'));

      expect(redelivery.messages[0].acked).toBe(true);
      expect(await allAudit()).toHaveLength(1); // just the pre-seeded bifrost row
    });
  });

  describe('correlation dedup', () => {
    it('drops an event explained by a Bifrost upload entry (exact path match)', async () => {
      const auditId = await insertBifrostAudit('r2_upload', 'files/docs/report.pdf', {
        bucket: 'files',
        key: 'docs/report.pdf',
      });

      const { batch, messages } = makeBatch([makeEvent()]);
      await handleR2EventBatch(batch, envWith('on'));

      expect(messages[0].acked).toBe(true);
      expect(await allAudit()).toHaveLength(1);
      const marker = await env.DB.prepare(
        'SELECT audit_id, event_kind FROM r2_event_correlations',
      ).first<{ audit_id: number; event_kind: string }>();
      expect(marker?.audit_id).toBe(auditId);
      expect(marker?.event_kind).toBe('create');
    });

    it('does NOT swallow a distinct second create event for the same key (one slot per entry)', async () => {
      await insertBifrostAudit('r2_upload', 'files/docs/report.pdf', {
        bucket: 'files',
        key: 'docs/report.pdf',
      });

      // Two DISTINCT events on the same key (different eTag — Bifrost's own
      // write + an external overwrite). The second must surface as external.
      const { batch } = makeBatch([
        makeEvent({ object: { key: 'docs/report.pdf', size: 1024, eTag: 'aaa' } }),
        makeEvent({ object: { key: 'docs/report.pdf', size: 2048, eTag: 'bbb' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));

      const rows = await allAudit();
      expect(rows).toHaveLength(2);
      expect(rows[1].action).toBe('r2_object_create');
      expect(rows[1].source).toBe('r2_event');
    });

    it('correlates both halves of a rename via structured detail fields', async () => {
      await insertBifrostAudit('r2_rename', 'files/new-name.pdf', {
        bucket: 'files',
        oldKey: 'old-name.pdf',
        newKey: 'new-name.pdf',
      });

      const { batch } = makeBatch([
        makeEvent({ action: 'CopyObject', object: { key: 'new-name.pdf' } }),
        makeEvent({ action: 'DeleteObject', object: { key: 'old-name.pdf' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));

      expect(await allAudit()).toHaveLength(1);
      const { results: markers } = await env.DB.prepare(
        'SELECT event_kind FROM r2_event_correlations ORDER BY event_kind',
      ).all<{ event_kind: string }>();
      expect(markers.map(m => m.event_kind)).toEqual(['create', 'delete']);
    });

    it('correlates a move pair (create on destination, delete on source)', async () => {
      await insertBifrostAudit('r2_move', 'files/old.txt', {
        sourceBucket: 'files',
        destinationBucket: 'assets',
        key: 'old.txt',
        destinationKey: 'new.txt',
        size: 10,
      });

      const { batch } = makeBatch([
        makeEvent({ action: 'CopyObject', bucket: 'assets', object: { key: 'new.txt' } }),
        makeEvent({ action: 'DeleteObject', bucket: 'files', object: { key: 'old.txt' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));

      expect(await allAudit()).toHaveLength(1);
    });

    // The move's own delete failed, so a delete of the original may be
    // that one applied late or somebody else's. Never dropped: recorded as
    // external, naming the move's row
    it.each(['source-present', 'source-changed', 'copy-changed', 'unconfirmed'])(
      'a move left %s explains its copy, and never a delete of its original',
      async incomplete => {
        const moveId = await insertBifrostAudit('r2_move', 'assets/new.txt', {
          sourceBucket: 'files',
          destinationBucket: 'assets',
          key: 'old.txt',
          destinationKey: 'new.txt',
          incomplete,
        });
        const deleted = makeEvent({
          action: 'DeleteObject',
          bucket: 'files',
          object: { key: 'old.txt' },
        });
        const { batch, messages } = makeBatch([
          makeEvent({ action: 'CopyObject', bucket: 'assets', object: { key: 'new.txt' } }),
          deleted,
        ]);
        await handleR2EventBatch(batch, envWith('on'));
        expect(messages.map(({ acked, retried }) => [acked, retried])).toEqual([
          [true, false],
          [true, false],
        ]);
        const [, row, ...more] = await allAudit();
        expect(more).toEqual([]);
        expect(row).toMatchObject({
          domain: 'storage',
          action: 'r2_object_delete',
          actor_login: 'external-unattributed',
          path: 'files/old.txt',
          source: 'r2_event',
        });
        expect(JSON.parse(row?.details ?? '{}')).toMatchObject({
          r2Action: 'DeleteObject',
          bucket: 'files',
          key: 'old.txt',
          eventTime: deleted.eventTime,
          incompleteMoveAuditId: moveId,
        });
      },
    );

    it.each([
      ['r2_upload', 'PutObject', { bucket: 'files', key: 'a.txt', unconfirmed: true }],
      ['r2_delete', 'DeleteObject', { bucket: 'files', key: 'a.txt', unconfirmed: true }],
      [
        'r2_rename',
        'PutObject',
        { bucket: 'files', oldKey: 'b.txt', newKey: 'a.txt', incomplete: 'copy-unconfirmed' },
      ],
    ] as const)(
      'an %s without a known outcome never explains a %s for certain',
      async (action, r2Action, details) => {
        const writeId = await insertBifrostAudit(action, 'files/a.txt', details);
        const { batch } = makeBatch([
          makeEvent({ action: r2Action, bucket: 'files', object: { key: 'a.txt' } }),
        ]);
        await handleR2EventBatch(batch, envWith('on'));
        const [, row] = await allAudit();
        expect(row).toMatchObject({ actor_login: 'external-unattributed', path: 'files/a.txt' });
        expect(JSON.parse(row?.details ?? '{}')).toMatchObject({ unconfirmedAuditId: writeId });
      },
    );

    it('the row that a copy of a deleted picture may be served explains no delete', async () => {
      const key = 'previews/auto/v2-0123456789abcdef-ffffff-0123456789abcdef.jpg';
      const details = { automatic: true, bucket: 'files', key };
      await insertBifrostAudit('r2_delete', `files/${key}`, { ...details, left: 'cached-copy' });
      const event = makeEvent({ action: 'DeleteObject', bucket: 'files', object: { key } });
      await handleR2EventBatch(makeBatch([event]).batch, envWith('on'));
      const [, row] = await allAudit();
      expect(row).toMatchObject({ actor_login: 'external-unattributed', path: `files/${key}` });
      expect(JSON.parse(row?.details ?? '{}')).not.toHaveProperty('unconfirmedAuditId');
    });

    it("a move that found its original already gone explains nobody else's delete", async () => {
      await insertBifrostAudit('r2_move', 'assets/new.txt', {
        sourceBucket: 'files',
        destinationBucket: 'assets',
        key: 'old.txt',
        destinationKey: 'new.txt',
        originalAlreadyGone: true,
      });
      const { batch } = makeBatch([
        makeEvent({ action: 'DeleteObject', bucket: 'files', object: { key: 'old.txt' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));
      const [, row] = await allAudit();
      expect(row).toMatchObject({
        action: 'r2_object_delete',
        actor_login: 'external-unattributed',
        path: 'files/old.txt',
      });
      expect(JSON.parse(row?.details ?? '{}')).not.toHaveProperty('incompleteMoveAuditId');
    });

    it("the caller's own later delete of the original is still explained by its row", async () => {
      await insertBifrostAudit('r2_rename', 'files/new.txt', {
        bucket: 'files',
        oldKey: 'old.txt',
        newKey: 'new.txt',
        incomplete: 'source-present',
      });
      await insertBifrostAudit('r2_delete', 'files/old.txt', { bucket: 'files', key: 'old.txt' });
      const { batch, messages } = makeBatch([
        makeEvent({ action: 'DeleteObject', bucket: 'files', object: { key: 'old.txt' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));
      expect(messages.map(({ acked, retried }) => [acked, retried])).toEqual([[true, false]]);
      expect(await allAudit()).toHaveLength(2);
    });

    it('does NOT match a cross-pair coincidence (substring containment removed)', async () => {
      // Move row mentions both 'assets' and 'old.txt' in its details JSON, but
      // the move never touched assets/old.txt — an external delete of that
      // object must surface as external, not be absorbed by the move row.
      await insertBifrostAudit('r2_move', 'files/old.txt', {
        sourceBucket: 'files',
        destinationBucket: 'assets',
        key: 'old.txt',
        destinationKey: 'new.txt',
      });

      const { batch } = makeBatch([
        makeEvent({ action: 'DeleteObject', bucket: 'assets', object: { key: 'old.txt' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));

      const rows = await allAudit();
      expect(rows).toHaveLength(2);
      expect(rows[1].action).toBe('r2_object_delete');
      expect(rows[1].actor_login).toBe('external-unattributed');
    });

    it('does not correlate against an entry outside the time window', async () => {
      const staleTime = Math.floor(Date.now() / 1000) - 3600; // 1h ago
      await env.DB.prepare(
        `INSERT INTO audit_logs (domain, action, actor_login, path, source, created_at)
         VALUES ('storage', 'r2_upload', 'admin@example.com', 'files/docs/report.pdf', 'bifrost', ?1)`,
      )
        .bind(staleTime)
        .run();

      const { batch } = makeBatch([makeEvent()]);
      await handleR2EventBatch(batch, envWith('on'));

      const rows = await allAudit();
      expect(rows).toHaveLength(2);
      expect(rows[1].source).toBe('r2_event');
    });
  });

  describe('feedback bucket', () => {
    it('attributes feedback-bucket writes to the pipeline when a feedback row exists', async () => {
      const feedbackId = await insertBifrostAudit(
        'feedback_create',
        '/feedback/F-12',
        { type: 'bug' },
        'feedback',
      );

      const { batch } = makeBatch([
        makeEvent({ bucket: 'bifrost-feedback', object: { key: 'screenshots/f-12-1.png' } }),
        makeEvent({ bucket: 'bifrost-feedback', object: { key: 'screenshots/f-12-2.png' } }),
        makeEvent({ bucket: 'bifrost-feedback', object: { key: 'bundles/f-12.json' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));

      const rows = await allAudit();
      // 1 feedback row + 3 attributed event rows (always recorded, never absorbed)
      expect(rows).toHaveLength(4);
      for (const row of rows.slice(1)) {
        expect(row.actor_login).toBe('bifrost-feedback-pipeline');
        expect(row.source).toBe('r2_event');
        expect(JSON.parse(row.details ?? '{}').correlatedFeedbackAuditId).toBe(feedbackId);
      }
    });

    it('flags feedback-bucket writes as external when no feedback activity exists', async () => {
      const { batch } = makeBatch([
        makeEvent({ bucket: 'bifrost-feedback', object: { key: 'implant.bin' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));

      const rows = await allAudit();
      expect(rows).toHaveLength(1);
      expect(rows[0].actor_login).toBe('external-unattributed');
    });
  });

  describe('system attribution', () => {
    it('attributes daily backup writes to the scheduled-backup system actor', async () => {
      const { batch } = makeBatch([
        makeEvent({
          bucket: 'bifrost-backups',
          object: { key: 'daily/20260610/kv-routes.ndjson.gz', size: 2048 },
          eventTime: after('20260610', 40),
        }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));

      const rows = await allAudit();
      expect(rows).toHaveLength(1);
      expect(rows[0].actor_login).toBe('bifrost-scheduled-backup');
      expect(rows[0].source).toBe('r2_event');
      expect(rows[0].action).toBe('r2_object_create');
    });

    const NIGHT = after('20260610', 12);
    const MANIFEST = 'daily/20260610/manifest.json';

    it.each([
      ['daily/20260610/kv-routes.ndjson.gz', NIGHT],
      [MANIFEST, NIGHT],
      // The clocks differ a little; a run may start an hour late and take 15 minutes
      [MANIFEST, after('20260610', -5 * 60)],
      [MANIFEST, after('20260610', 75 * 60)],
    ])('credits %s, stored at %s, to the backup run (v1.62.0)', async (key, at) => {
      expect(await creditOf(key, at)).toBe('bifrost-scheduled-backup');
    });

    it.each<[string, string, string, Partial<R2EventMessage>?]>([
      ['before the run', MANIFEST, after('20260610', -5 * 60 - 1)],
      ['long after the run', MANIFEST, after('20260610', 75 * 60 + 1)],
      ['for the next night', 'daily/20260611/manifest.json', NIGHT],
      ['for the night before', 'daily/20260609/manifest.json', NIGHT],
      ['under another name', 'daily/20260610/notes.txt', NIGHT],
      ['deeper than the run writes', 'daily/20260610/x/manifest.json', NIGHT],
      ['copied there', MANIFEST, NIGHT, { action: 'CopyObject' }],
      ['uploaded in parts', MANIFEST, NIGHT, { action: 'CompleteMultipartUpload' }],
      ['deleted', MANIFEST, NIGHT, { action: 'DeleteObject' }],
    ])('records a backup file %s as external (v1.62.0)', async (_what, key, at, more) => {
      expect(await creditOf(key, at, more)).toBe('external-unattributed');
    });

    it('names the lifecycle rule for a backup it removed (v1.62.0)', async () => {
      const removal = { action: 'LifecycleDeletion' } as const;
      expect(await creditOf(MANIFEST, '2027-06-11T03:00:00Z', removal)).toBe(
        'cloudflare-lifecycle',
      );
      expect((await allAudit())[0]?.action).toBe('r2_object_delete');
    });

    it('never credits a lifecycle rule’s deletion to a Bifrost row (v1.62.0)', async () => {
      await insertBifrostAudit('r2_delete', 'files/docs/report.pdf');
      await insertBifrostAudit('feedback_delete', '/feedback/F-9', {}, 'feedback');
      const events = [
        makeEvent({ action: 'LifecycleDeletion' }),
        makeEvent({
          action: 'LifecycleDeletion',
          bucket: 'bifrost-feedback',
          object: { key: 'feedback/f-9/screenshot-1.png' },
        }),
      ];
      await handleR2EventBatch(makeBatch(events).batch, envWith('on'));
      expect((await eventRows()).map(row => row.actor_login)).toEqual([
        'cloudflare-lifecycle',
        'cloudflare-lifecycle',
      ]);
      // The row is still there for the deletion it does explain
      const own = makeEvent({ action: 'DeleteObject' });
      await handleR2EventBatch(makeBatch([own]).batch, envWith('on'));
      expect(await eventRows()).toHaveLength(2);
    });

    it('treats non-daily writes to the backups bucket as external', async () => {
      const { batch } = makeBatch([
        makeEvent({ bucket: 'bifrost-backups', object: { key: 'manual-dump.sql' } }),
      ]);
      await handleR2EventBatch(batch, envWith('on'));

      const rows = await allAudit();
      expect(rows).toHaveLength(1);
      expect(rows[0].actor_login).toBe('external-unattributed');
    });
  });
});

// v1.38.0: stored audit details are read as unknown; anything but a JSON
// object matches nothing, and never throws (a throw would retry the batch)
describe('matchRow with stored details that are not an object', () => {
  const event = {
    account: 'a',
    action: 'PutObject',
    bucket: 'files',
    object: { key: 'b.txt' },
    eventTime: '2026-06-10T08:00:00Z',
  } as const;
  it.each(['null', '5', '"text"', '[1]', '{"bucket":', ''])('details %j', details => {
    for (const action of ['r2_rename', 'r2_move']) {
      expect(
        _internal.matchRow(
          { id: 1, action, path: 'files/a.txt', details, createdAt: 0 },
          event,
          'create',
        ),
      ).toBeNull();
    }
  });
});
