/**
 * Feedback DB helpers (v1.26.0).
 *
 * Error policy: a read that fails throws {@link FeedbackUnreadableError} (a
 * 503), never an empty list or a missing item, which would read as "nothing
 * was reported"; that includes a database without the 0009 migration. Writes
 * throw the database's own error. The `F-<n>` short-id is allocated atomically from
 * the `counters` table (D1 serialises writes).
 *
 * Auth model: single ADMIN_API_KEY → one admin sees ALL feedback. There is no
 * submitter-scoping and no actor roles; `submitter_*` are optional free-text
 * metadata only.
 */

import {
  FEEDBACK_PRIORITY_DEFAULT,
  type FeedbackContext,
  FeedbackContextSchema,
  type FeedbackItem,
  type FeedbackSort,
  type FeedbackStatus,
  FeedbackStringListSchema,
  type FeedbackType,
  formatFeedbackShortId,
  type TriageFeedbackInput,
} from '@bifrost/shared';
import { and, asc, desc, eq, gte } from 'drizzle-orm';
import { logInvalidBoundary, readStoredJson, type Validator } from '../utils/boundary';
import { CodedHTTPException } from '../utils/coded-http-exception';
import { errorName } from '../utils/error-name';
import { createDb } from './index';
import { type FeedbackRow, feedback } from './schema';

/**
 * A JSON column read as unknown and validated (v1.38.0): absent or empty
 * gives `fallback`, and so does a value that is not JSON or not the expected
 * shape, with one fixed log line (`category`), never the value.
 */
function storedJson<T>(
  raw: string | null | undefined,
  schema: Validator<T>,
  fallback: T,
  category: string,
): T {
  const read = readStoredJson(raw || null, schema);
  if (read.status === 'ok') return read.value;
  if (read.status === 'invalid') logInvalidBoundary(category);
  return fallback;
}

/** Map a raw DB row to the camelCase API/MCP shape (context + arrays parsed). */
export function rowToFeedbackItem(row: FeedbackRow): FeedbackItem {
  return {
    id: row.id,
    shortId: row.shortId,
    type: row.type as FeedbackType,
    priority: row.priority,
    status: row.status as FeedbackStatus,
    title: row.title,
    description: row.description,
    steps: row.steps ?? null,
    expected: row.expected ?? null,
    actual: row.actual ?? null,
    context: storedJson<FeedbackContext | null>(
      row.contextJson,
      FeedbackContextSchema,
      null,
      'feedback-context',
    ),
    screenshotKeys: storedJson(row.screenshotKeys, FeedbackStringListSchema, [], 'feedback-keys'),
    captureKey: row.captureKey ?? null,
    labels: row.labels ?? null,
    area: row.area ?? null,
    assignee: row.assignee ?? null,
    triageNotes: row.triageNotes ?? null,
    linkedPr: row.linkedPr ?? null,
    externalRef: row.externalRef ?? null,
    submitterEmail: row.submitterEmail ?? null,
    submitterName: row.submitterName ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    resolvedAt: row.resolvedAt ?? null,
  };
}

/**
 * Atomically allocate the next `F-<n>` sequence value. A single
 * `INSERT … ON CONFLICT DO UPDATE … RETURNING` is atomic under D1's serialised
 * writes and works whether or not the seed row exists. Gaps are acceptable (a
 * failed row-insert after this increment skips that n — same as GitHub/Linear).
 */
export async function allocateFeedbackShortId(db: D1Database): Promise<number> {
  const row = await db
    .prepare(
      "INSERT INTO counters (name, value) VALUES ('feedback', 1) " +
        'ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value',
    )
    .first<{ value: number }>();
  return row?.value ?? 1;
}

/** Fields the route handler supplies to create a feedback row. */
export interface CreateFeedbackData {
  /** Pre-generated UUIDv7 (the handler needs it first to build the R2 object keys). */
  id: string;
  type: FeedbackType;
  /** Reporter-set starting level on the P0-P3 scale; absent means P3 - Routine. */
  priority?: number;
  title: string;
  description: string;
  steps?: string | null;
  expected?: string | null;
  actual?: string | null;
  context: FeedbackContext;
  screenshotKeys: string[];
  captureKey: string | null;
  /** Optional free-text submitter metadata (NOT an identity claim). */
  submitterEmail?: string | null;
  submitterName?: string | null;
}

/** Insert a new feedback row. WRITE — throws on failure. */
export async function createFeedback(
  db: D1Database,
  data: CreateFeedbackData,
): Promise<FeedbackItem> {
  const drizzleDb = createDb(db);
  const n = await allocateFeedbackShortId(db);
  const now = new Date().toISOString();
  const row: FeedbackRow = {
    id: data.id,
    shortId: formatFeedbackShortId(n),
    type: data.type,
    // Written EXPLICITLY rather than left to the column default. A new item
    // starts at the BOTTOM of the P0-P3 scale (0 is the TOP level, so the
    // pre-0012 stored default of 0 would now read "Mission-critical"), and on a
    // deployment where migration 0012 has not been applied yet the stored
    // default is still 0 — a new item must never come out P0 by accident.
    priority: data.priority ?? FEEDBACK_PRIORITY_DEFAULT,
    status: 'new',
    title: data.title,
    description: data.description,
    steps: data.steps ?? null,
    expected: data.expected ?? null,
    actual: data.actual ?? null,
    contextJson: JSON.stringify(data.context),
    screenshotKeys: data.screenshotKeys.length ? JSON.stringify(data.screenshotKeys) : null,
    captureKey: data.captureKey,
    labels: null,
    area: null,
    assignee: null,
    triageNotes: null,
    linkedPr: null,
    externalRef: null,
    submitterEmail: data.submitterEmail ?? null,
    submitterName: data.submitterName ?? null,
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
  };
  await drizzleDb.insert(feedback).values(row);
  return rowToFeedbackItem(row);
}

/** Filters for listing feedback. The single admin sees all — no submitter scope. */
export interface ListFeedbackFilters {
  status?: FeedbackStatus;
  type?: FeedbackType;
  /** One P0-P3 level (0..3); validated by the caller. */
  priority?: number;
  since?: string;
  limit?: number;
  offset?: number;
  /**
   * Queue order: `newest` (the default) or `oldest`, so the longest-waiting
   * item can be worked first. Applied in SQL before limit and offset, so it
   * holds across pages. Ties break on the id in the same direction, so a page
   * boundary never repeats or skips a row with the same timestamp.
   */
  sort?: FeedbackSort;
}

/** The code and the fixed message of {@link FeedbackUnreadableError}. */
export const FEEDBACK_UNREADABLE = 'FEEDBACK_UNREADABLE';
export const FEEDBACK_UNREADABLE_MESSAGE =
  'The feedback could not be read from the database, so nothing is known about it. Try again; if it stays, check that the database migrations are applied.';

/** A feedback read the database failed: a fixed 503, its text never logged or answered. */
export class FeedbackUnreadableError extends CodedHTTPException {
  constructor(message: string = FEEDBACK_UNREADABLE_MESSAGE) {
    super(503, FEEDBACK_UNREADABLE, message);
    this.name = 'FeedbackUnreadableError';
  }
}

/** Log a failed read by its class only and give the error to throw. */
function unreadable(read: string, error: unknown): FeedbackUnreadableError {
  console.error(
    JSON.stringify({ level: 'error', message: `${read} failed`, errorName: errorName(error) }),
  );
  return new FeedbackUnreadableError();
}

/** List feedback rows (filtered). READ — throws FeedbackUnreadableError. */
export async function listFeedback(
  db: D1Database,
  filters: ListFeedbackFilters = {},
): Promise<FeedbackItem[]> {
  try {
    const drizzleDb = createDb(db);
    const conditions = [];
    if (filters.status) conditions.push(eq(feedback.status, filters.status));
    if (filters.type) conditions.push(eq(feedback.type, filters.type));
    if (typeof filters.priority === 'number') {
      conditions.push(eq(feedback.priority, filters.priority));
    }
    if (filters.since) conditions.push(gte(feedback.createdAt, filters.since));

    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 200);
    const offset = Math.max(filters.offset ?? 0, 0);

    const rows = await drizzleDb
      .select()
      .from(feedback)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(
        ...(filters.sort === 'oldest'
          ? [asc(feedback.createdAt), asc(feedback.id)]
          : [desc(feedback.createdAt), desc(feedback.id)]),
      )
      .limit(limit)
      .offset(offset);
    return rows.map(rowToFeedbackItem);
  } catch (error) {
    throw unreadable('listFeedback', error);
  }
}

/** Get a single feedback row by id, null when there is none. READ — throws FeedbackUnreadableError. */
export async function getFeedbackById(db: D1Database, id: string): Promise<FeedbackItem | null> {
  try {
    const drizzleDb = createDb(db);
    const rows = await drizzleDb.select().from(feedback).where(eq(feedback.id, id)).limit(1);
    return rows[0] ? rowToFeedbackItem(rows[0]) : null;
  } catch (error) {
    throw unreadable('getFeedbackById', error);
  }
}

/**
 * Apply a triage patch and return the updated row. WRITE — throws on failure:
 * a FeedbackUnreadableError means the patch was applied and only reading the
 * row back failed.
 */
export async function triageFeedback(
  db: D1Database,
  id: string,
  patch: TriageFeedbackInput,
): Promise<FeedbackItem | null> {
  const drizzleDb = createDb(db);
  const now = new Date().toISOString();
  const set: Partial<FeedbackRow> = { updatedAt: now };

  if (patch.status !== undefined) {
    set.status = patch.status;
    set.resolvedAt = patch.status === 'resolved' ? now : null;
  }
  if (patch.priority !== undefined) set.priority = patch.priority;
  if (patch.type !== undefined) set.type = patch.type;
  if (patch.labels !== undefined) set.labels = patch.labels;
  if (patch.area !== undefined) set.area = patch.area;
  if (patch.assignee !== undefined) set.assignee = patch.assignee;
  if (patch.triageNotes !== undefined) set.triageNotes = patch.triageNotes;
  if (patch.linkedPr !== undefined) set.linkedPr = patch.linkedPr;
  if (patch.externalRef !== undefined) set.externalRef = patch.externalRef;

  await drizzleDb.update(feedback).set(set).where(eq(feedback.id, id));
  return getFeedbackById(db, id);
}

/** Delete a feedback row by id. WRITE — throws on failure. (R2 cleanup is the handler's job.) */
export async function deleteFeedback(db: D1Database, id: string): Promise<void> {
  const drizzleDb = createDb(db);
  await drizzleDb.delete(feedback).where(eq(feedback.id, id));
}
