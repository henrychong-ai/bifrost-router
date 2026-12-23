/**
 * D1 unit tests for the feedback work-queue helpers (v1.26.0).
 */

import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  allocateFeedbackShortId,
  type CreateFeedbackData,
  createFeedback,
  deleteFeedback,
  FEEDBACK_UNREADABLE_MESSAGE,
  FeedbackUnreadableError,
  getFeedbackById,
  listFeedback,
  triageFeedback,
} from '../../src/db/feedback';

// Post-0012 shape: `severity` is gone and `priority` is INTEGER NOT NULL
// DEFAULT 3, landing LAST because the migration drops and re-adds the column
// (see drizzle/0012_feedback_priority_scale.sql). The fixture mirrors what a
// migrated environment actually has.
const FEEDBACK_DDL = `
  CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY NOT NULL,
    short_id TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new',
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    steps TEXT, expected TEXT, actual TEXT,
    context_json TEXT NOT NULL,
    screenshot_keys TEXT, capture_key TEXT,
    labels TEXT, area TEXT, assignee TEXT,
    triage_notes TEXT, linked_pr TEXT, external_ref TEXT,
    submitter_email TEXT, submitter_name TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT,
    priority INTEGER NOT NULL DEFAULT 3
  )`;
const COUNTERS_DDL = `CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY NOT NULL, value INTEGER NOT NULL DEFAULT 0)`;

function data(overrides: Partial<CreateFeedbackData> = {}): CreateFeedbackData {
  return {
    id: crypto.randomUUID(),
    type: 'bug',
    title: 'Title',
    description: 'Description',
    context: { url: 'https://x.example', timestamp: '2026-05-30T00:00:00Z' },
    screenshotKeys: [],
    captureKey: null,
    submitterEmail: 'a@example.com',
    submitterName: 'A',
    ...overrides,
  };
}

describe('db/feedback', () => {
  beforeAll(async () => {
    await env.DB.prepare(FEEDBACK_DDL).run();
    await env.DB.prepare(COUNTERS_DDL).run();
  });

  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM feedback').run();
    await env.DB.prepare('DELETE FROM counters').run();
  });

  it('allocates F-<n> monotonically (atomic counter)', async () => {
    expect(await allocateFeedbackShortId(env.DB)).toBe(1);
    expect(await allocateFeedbackShortId(env.DB)).toBe(2);
    expect(await allocateFeedbackShortId(env.DB)).toBe(3);
  });

  it('creates rows with sequential short ids + defaults', async () => {
    const a = await createFeedback(env.DB, data());
    const b = await createFeedback(env.DB, data());
    expect(a.shortId).toBe('F-1');
    expect(b.shortId).toBe('F-2');
    expect(a.status).toBe('new');
    // A new item starts at the BOTTOM of the P0-P3 scale, never at P0.
    expect(a.priority).toBe(3);
    expect(a.resolvedAt).toBeNull();
  });

  it('honours a reporter-set priority and rejects nothing the route already bounded', async () => {
    const top = await createFeedback(env.DB, data({ priority: 0 }));
    expect(top.priority).toBe(0);
    expect((await getFeedbackById(env.DB, top.id))?.priority).toBe(0);
  });

  it('filters by priority level', async () => {
    await createFeedback(env.DB, data({ priority: 0 }));
    await createFeedback(env.DB, data());
    expect(await listFeedback(env.DB, { priority: 0 })).toHaveLength(1);
    expect(await listFeedback(env.DB, { priority: 3 })).toHaveLength(1);
    expect(await listFeedback(env.DB, { priority: 1 })).toHaveLength(0);
  });

  it('round-trips context + array fields', async () => {
    const created = await createFeedback(env.DB, data({ screenshotKeys: ['feedback/x/s-0.png'] }));
    const got = await getFeedbackById(env.DB, created.id);
    expect(got?.context?.url).toBe('https://x.example');
    expect(got?.screenshotKeys).toEqual(['feedback/x/s-0.png']);
    expect(got?.submitterEmail).toBe('a@example.com');
  });

  it('accepts a submission with no submitter metadata', async () => {
    const created = await createFeedback(
      env.DB,
      data({ submitterEmail: null, submitterName: null }),
    );
    const got = await getFeedbackById(env.DB, created.id);
    expect(got?.submitterEmail).toBeNull();
    expect(got?.submitterName).toBeNull();
  });

  it('lists with type/status filters (admin sees all)', async () => {
    await createFeedback(env.DB, data({ type: 'bug' }));
    await createFeedback(env.DB, data({ type: 'feature' }));
    expect(await listFeedback(env.DB, {})).toHaveLength(2);
    expect(await listFeedback(env.DB, { type: 'feature' })).toHaveLength(1);
    expect(await listFeedback(env.DB, { type: 'bug' })).toHaveLength(1);
  });

  it('triages (resolved sets resolvedAt) and deletes', async () => {
    const item = await createFeedback(env.DB, data());
    const triaged = await triageFeedback(env.DB, item.id, {
      status: 'resolved',
      priority: 1,
      linkedPr: 'PR#9',
      area: 'routes',
    });
    expect(triaged?.status).toBe('resolved');
    expect(triaged?.resolvedAt).not.toBeNull();
    expect(triaged?.priority).toBe(1);
    expect(triaged?.linkedPr).toBe('PR#9');
    expect(triaged?.area).toBe('routes');

    await deleteFeedback(env.DB, item.id);
    expect(await getFeedbackById(env.DB, item.id)).toBeNull();
  });

  it('throws a 503 when the table cannot be read, never an empty list or a missing item', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare('DROP TABLE IF EXISTS feedback').run();
    try {
      await expect(listFeedback(env.DB, {})).rejects.toThrow(FeedbackUnreadableError);
      await expect(getFeedbackById(env.DB, 'any')).rejects.toMatchObject({
        status: 503,
        code: 'FEEDBACK_UNREADABLE',
        message: FEEDBACK_UNREADABLE_MESSAGE,
      });
      // The class only: a database's text can quote what it was asked
      expect(error.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
        { level: 'error', message: 'listFeedback failed', errorName: 'Error' },
        { level: 'error', message: 'getFeedbackById failed', errorName: 'Error' },
      ]);
    } finally {
      error.mockRestore();
      await env.DB.prepare(FEEDBACK_DDL).run(); // restore for isolation
    }
  });

  // v1.38.0: JSON columns are read as unknown and validated; a bad stored
  // value reads as its fallback with one fixed log line, never the value
  it('reads an invalid context or screenshot-key column as its fallback, quoting nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const created = await createFeedback(env.DB, data());
      await env.DB.prepare('UPDATE feedback SET context_json = ?, screenshot_keys = ? WHERE id = ?')
        .bind('{"url": "secret-context-value"', JSON.stringify([1, 'secret-key-value']), created.id)
        .run();
      const read = await getFeedbackById(env.DB, created.id);
      expect(read?.context).toBeNull();
      expect(read?.screenshotKeys).toEqual([]);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain('feedback-context');
      expect(logged).toContain('feedback-keys');
      expect(logged).not.toContain('secret-context-value');
      expect(logged).not.toContain('secret-key-value');
    } finally {
      warn.mockRestore();
    }
  });
});
