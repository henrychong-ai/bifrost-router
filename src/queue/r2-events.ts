import { and, eq, gte, inArray, lt, lte, notInArray, sql } from 'drizzle-orm';
import { isBackupRunWrite } from '../backup/attribution';
import { BACKUP_BUCKET_NAME } from '../backup/constants';
import { createDb } from '../db';
import { insertedRowId } from '../db/inserted-row-id';
import { auditLogs, r2EventCorrelations, r2EventSeen } from '../db/schema';
import { type KVRouteConfigWithDomain, scanRoutesByKey } from '../kv/routes';
import {
  defaultImageDomainsUsingObject,
  mayHoldPreviewImage,
  measureStoredImage,
  objectRouteUses,
} from '../routes/route-preview-image';
import { type Bindings, BUCKET_BINDINGS, isValidR2Bucket } from '../types';
import { guard, isOptional, isRecord, isString, readStoredJson } from '../utils/boundary';
import { errorName } from '../utils/error-name';

/**
 * R2 event notification message payload (delivered via Cloudflare Queues).
 * See https://developers.cloudflare.com/r2/buckets/event-notifications/
 */
export interface R2EventMessage {
  account: string;
  action:
    | 'PutObject'
    | 'CompleteMultipartUpload'
    | 'CopyObject'
    | 'DeleteObject'
    | 'LifecycleDeletion';
  bucket: string;
  object: { key: string; size?: number; eTag?: string };
  eventTime: string;
  copySource?: { bucket: string; object: string };
}

/** Event kind derived from the R2 action */
type EventKind = 'create' | 'delete';

const CREATE_ACTIONS = new Set(['PutObject', 'CompleteMultipartUpload', 'CopyObject']);
const DELETE_ACTIONS = new Set(['DeleteObject', 'LifecycleDeletion']);

/**
 * Bifrost audit actions that can legitimately explain an R2 object event on a
 * user-content bucket. A metadata update performs a copy-in-place (fires
 * object-create); a rename or move is a copy + delete pair (one of each).
 * Feedback artifacts are handled separately (see processFeedbackEvent) —
 * their audit rows live under domain='feedback', not 'storage'.
 */
const CREATE_COMPATIBLE_ACTIONS = [
  'r2_upload',
  'r2_replace',
  'r2_rename',
  'r2_move',
  'r2_metadata_update',
];
const DELETE_COMPATIBLE_ACTIONS = ['r2_delete', 'r2_rename', 'r2_move'];

const FEEDBACK_CREATE_ACTIONS = ['feedback_create'];
const FEEDBACK_DELETE_ACTIONS = ['feedback_delete'];

/**
 * Correlation window (seconds) around the event time within which a
 * Bifrost-sourced audit entry can explain the event. The queue's 60s delivery
 * delay guarantees Bifrost's waitUntil audit write has landed by consumption
 * time; ±120s absorbs clock skew and slow multipart completions.
 */
const CORRELATION_WINDOW_SECS = 120;

/** Retention for idempotency fingerprints + correlation claims (dead after the window) */
const MARKER_RETENTION_SECS = 7 * 24 * 60 * 60;

/** Isolated feedback-artifact bucket (see wrangler.toml FEEDBACK_BUCKET) */
const FEEDBACK_BUCKET_NAME = 'bifrost-feedback';

function eventKindOf(action: R2EventMessage['action']): EventKind | null {
  if (CREATE_ACTIONS.has(action)) return 'create';
  if (DELETE_ACTIONS.has(action)) return 'delete';
  return null;
}

/** Stable per-event fingerprint for at-least-once dedup (r2_event_seen PK) */
function eventFingerprint(event: R2EventMessage): string {
  return [
    event.action,
    event.bucket,
    event.object.key,
    event.eventTime,
    event.object.eTag ?? '',
  ].join('|');
}

/** Did this error come from a UNIQUE/PK violation on the given table? */
function isUniqueViolation(error: unknown, table: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique|constraint|primary key/i.test(message) && message.includes(table);
}

interface CandidateRow {
  id: number;
  action: string;
  path: string | null;
  details: string | null;
  createdAt: number;
}

/**
 * Does this Bifrost audit row explain the event for this object?
 *
 * Exact, structured matching only (the original substring
 * containment let a crafted key correlate against an unrelated entry and
 * suppress/misattribute audit evidence):
 *  - direct path match (`bucket/key`)
 *  - rename rows: details.newKey explains the create, details.oldKey the delete
 *  - move rows: details.destinationBucket/destinationKey explain the create,
 *    details.sourceBucket/key the delete
 *  - a rename or move whose own delete failed (`details.incomplete`) explains
 *    no delete: `incomplete-move` for a delete of its source. The failed delete
 *    may have been applied late, or someone else deleted the object; nothing
 *    here can tell, so the event is recorded, naming the row
 *  - one that found its original already gone (`details.originalAlreadyGone`)
 *    deleted nothing, so it explains no delete at all
 *  - a write or copy without a known outcome (`details.unconfirmed`,
 *    `copy-unconfirmed`) explains nothing for certain: `unconfirmed`, and the
 *    event is recorded, naming the row
 *  - the row that a copy of a deleted picture may still be served
 *    (`details.left`) is about the edge, and explains no event at all
 */
function matchRow(
  row: CandidateRow,
  event: R2EventMessage,
  kind: EventKind,
): 'explains' | 'incomplete-move' | 'unconfirmed' | null {
  if (!rowNamesObject(row, event, kind)) return null;
  const read = readStoredJson(row.details || null, guard(isRecord));
  if (read.status !== 'ok') return 'explains';
  if (read.value['left'] === 'cached-copy') return null;
  if (read.value['unconfirmed'] === true) return 'unconfirmed';
  if (row.action !== 'r2_rename' && row.action !== 'r2_move') return 'explains';
  if (kind === 'create') {
    return read.value['incomplete'] === 'copy-unconfirmed' ? 'unconfirmed' : 'explains';
  }
  if (read.value['originalAlreadyGone'] === true) return null;
  return read.value['incomplete'] !== undefined ? 'incomplete-move' : 'explains';
}

/** Whether the row names the event's object on the event's side (created or deleted). */
function rowNamesObject(row: CandidateRow, event: R2EventMessage, kind: EventKind): boolean {
  const key = event.object.key;
  const exactPath = `${event.bucket}/${key}`;
  const pathMatches = row.path === exactPath;

  // Rename: audit path carries the NEW key; move: audit path carries the source.
  // For the pair side not covered by path, fall through to structured details.
  if (pathMatches && row.action !== 'r2_rename' && row.action !== 'r2_move') {
    return true;
  }

  if (row.action === 'r2_rename' || row.action === 'r2_move') {
    // Stored details read as unknown (v1.38.0): anything but a JSON object
    // matches nothing (a stored `null` used to throw and retry the batch)
    const read = readStoredJson(row.details || null, guard(isRecord));
    if (read.status !== 'ok') return false;
    const d = read.value;
    if (row.action === 'r2_rename') {
      const bucketOk = d['bucket'] === event.bucket;
      return bucketOk && (kind === 'create' ? d['newKey'] === key : d['oldKey'] === key);
    }
    // r2_move
    if (kind === 'create') {
      const bucketOk = d['destinationBucket'] === event.bucket;
      return bucketOk && (d['destinationKey'] ?? d['key']) === key;
    }
    const bucketOk = d['sourceBucket'] === event.bucket;
    return bucketOk && d['key'] === key;
  }

  return false;
}

/**
 * Build the audit_logs insert values for an event-derived row.
 */
function eventAuditValues(
  event: R2EventMessage,
  kind: EventKind,
  actor: { login: string; name: string },
  extraDetails: Record<string, unknown> = {},
) {
  return {
    domain: 'storage',
    action: kind === 'create' ? 'r2_object_create' : 'r2_object_delete',
    actorLogin: actor.login,
    actorName: actor.name,
    path: `${event.bucket}/${event.object.key}`,
    details: JSON.stringify({
      r2Action: event.action,
      bucket: event.bucket,
      key: event.object.key,
      size: event.object.size,
      eTag: event.object.eTag,
      eventTime: event.eventTime,
      ...(event.copySource && { copySource: event.copySource }),
      ...extraDetails,
    }),
    source: 'r2_event' as const,
  };
}

const EXTERNAL_ACTOR = { login: 'external-unattributed', name: 'External (unattributed)' };
/** A lifecycle rule of the bucket removed the object: nobody did (v1.62.0). */
const LIFECYCLE_ACTOR = { login: 'cloudflare-lifecycle', name: 'Cloudflare Lifecycle Rule' };
/** Who an event that no Bifrost row explains is recorded for. */
const outsideActor = ({ action }: R2EventMessage) =>
  action === 'LifecycleDeletion' ? LIFECYCLE_ACTOR : EXTERNAL_ACTOR;
const BACKUP_ACTOR = { login: 'bifrost-scheduled-backup', name: 'Bifrost Scheduled Backup' };
const FEEDBACK_ACTOR = { login: 'bifrost-feedback-pipeline', name: 'Bifrost Feedback Pipeline' };

/**
 * What {@link recordEventRow} did: wrote the audit row (with its id, v1.47.0,
 * when D1 reports one) or found the event already recorded.
 */
type RecordedRow = { recorded: true; auditId: number | undefined } | { recorded: false };

/**
 * Atomically record the event: fingerprint + audit row in one D1 batch (both
 * or neither — a redelivered event can neither double-insert nor be lost).
 *
 * @returns `{ recorded: true, auditId }` when it wrote the row (`auditId` the
 *          row's id when D1 reports one), or `{ recorded: false }` when the
 *          fingerprint already existed (duplicate delivery — safe to ack).
 *          Other errors propagate.
 */
async function recordEventRow(
  db: ReturnType<typeof createDb>,
  fingerprint: string,
  values: ReturnType<typeof eventAuditValues>,
): Promise<RecordedRow> {
  try {
    const [, inserted] = await db.batch([
      db.insert(r2EventSeen).values({ fingerprint }),
      db.insert(auditLogs).values(values),
    ]);
    return { recorded: true, auditId: insertedRowId(inserted) };
  } catch (error) {
    if (isUniqueViolation(error, 'r2_event_seen')) return { recorded: false };
    throw error;
  }
}

/**
 * Try to claim a Bifrost-sourced audit entry that explains this event.
 * The claim (and the event fingerprint) are inserted in one atomic batch so a
 * redelivery cannot re-surface a correlated event as a false external row.
 *
 * @returns 'claimed' (event explained — drop), 'duplicate' (redelivery — ack),
 *          or 'unmatched' (record as external), with the id of the nearest
 *          incomplete rename or move of the deleted object, if any
 */
async function claimCorrelation(
  db: ReturnType<typeof createDb>,
  event: R2EventMessage,
  kind: EventKind,
  eventTimeSecs: number,
  fingerprint: string,
): Promise<{
  outcome: 'claimed' | 'duplicate' | 'unmatched';
  incompleteMoveAuditId?: number;
  unconfirmedAuditId?: number;
}> {
  // A lifecycle rule deletes on its own, never for a Bifrost action (v1.62.0)
  if (event.action === 'LifecycleDeletion') return { outcome: 'unmatched' };
  const compatible = kind === 'create' ? CREATE_COMPATIBLE_ACTIONS : DELETE_COMPATIBLE_ACTIONS;

  // Slots already claimed for this kind within the relevant window (bounded —
  // the claims table is pruned, but never scan beyond the window regardless).
  const claimed = db
    .select({ auditId: r2EventCorrelations.auditId })
    .from(r2EventCorrelations)
    .where(
      and(
        eq(r2EventCorrelations.eventKind, kind),
        gte(r2EventCorrelations.eventTime, eventTimeSecs - 2 * CORRELATION_WINDOW_SECS),
      ),
    );

  const candidates = await db
    .select({
      id: auditLogs.id,
      action: auditLogs.action,
      path: auditLogs.path,
      details: auditLogs.details,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.source, 'bifrost'),
        eq(auditLogs.domain, 'storage'),
        inArray(auditLogs.action, compatible),
        gte(auditLogs.createdAt, eventTimeSecs - CORRELATION_WINDOW_SECS),
        lte(auditLogs.createdAt, eventTimeSecs + CORRELATION_WINDOW_SECS),
        notInArray(auditLogs.id, claimed),
      ),
    )
    // Nearest-in-time first IN SQL — without ORDER BY, the limit() truncation
    // is arbitrary and could exclude the true match under bulk load (>200
    // in-window rows), misreporting a Bifrost op as external.
    .orderBy(sql`abs(${auditLogs.createdAt} - ${eventTimeSecs})`)
    .limit(200);

  const named = candidates
    .map(row => ({ row, match: matchRow(row, event, kind) }))
    // Nearest-in-time first — under bulk load the true match is the closest one.
    .toSorted(
      (a, b) =>
        Math.abs(a.row.createdAt - eventTimeSecs) - Math.abs(b.row.createdAt - eventTimeSecs),
    );

  for (const { row: match } of named.filter(candidate => candidate.match === 'explains')) {
    try {
      await db.batch([
        db.insert(r2EventSeen).values({ fingerprint }),
        db.insert(r2EventCorrelations).values({
          auditId: match.id,
          eventKind: kind,
          eventTime: eventTimeSecs,
        }),
      ]);
      console.log(
        JSON.stringify({
          level: 'info',
          message: 'r2-event-correlated',
          ...eventLogFields(event),
          auditId: match.id,
        }),
      );
      return { outcome: 'claimed' };
    } catch (error) {
      if (isUniqueViolation(error, 'r2_event_seen')) return { outcome: 'duplicate' };
      if (isUniqueViolation(error, 'r2_event_correlations')) continue; // slot taken — next candidate
      throw error; // transient D1 failure — retry the message, do NOT mislabel as external
    }
  }
  const incomplete = named.find(candidate => candidate.match === 'incomplete-move');
  const unconfirmed = named.find(candidate => candidate.match === 'unconfirmed');
  return {
    outcome: 'unmatched',
    ...(incomplete && { incompleteMoveAuditId: incomplete.row.id }),
    ...(unconfirmed && { unconfirmedAuditId: unconfirmed.row.id }),
  };
}

/**
 * Feedback-bucket events: every legitimate write goes through Bifrost's
 * feedback endpoint, whose audit rows live under domain='feedback' and cover
 * up to four R2 objects per submission. Rather than slot-claiming (which
 * starves multi-attachment submissions and could absorb evidence), these
 * events are ALWAYS recorded — attributed to the feedback pipeline when a
 * feedback_* row exists in the window, external otherwise.
 */
async function processFeedbackEvent(
  db: ReturnType<typeof createDb>,
  event: R2EventMessage,
  kind: EventKind,
  eventTimeSecs: number,
  fingerprint: string,
): Promise<RecordedRow> {
  const compatible = kind === 'create' ? FEEDBACK_CREATE_ACTIONS : FEEDBACK_DELETE_ACTIONS;
  const feedbackRows = await db
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.source, 'bifrost'),
        eq(auditLogs.domain, 'feedback'),
        inArray(auditLogs.action, compatible),
        gte(auditLogs.createdAt, eventTimeSecs - CORRELATION_WINDOW_SECS),
        lte(auditLogs.createdAt, eventTimeSecs + CORRELATION_WINDOW_SECS),
      ),
    )
    .limit(1);

  const matched = feedbackRows.length > 0 && event.action !== 'LifecycleDeletion';
  return recordEventRow(
    db,
    fingerprint,
    eventAuditValues(
      event,
      kind,
      matched ? FEEDBACK_ACTOR : outsideActor(event),
      matched ? { correlatedFeedbackAuditId: feedbackRows[0].id } : {},
    ),
  );
}

/** The route namespace, scanned at most once per batch (v1.48.0). */
type RouteScan = () => Promise<KVRouteConfigWithDomain[]>;

/** A scan made on first use and shared by every later use (a failure too). */
function lazyRouteScan(kv: KVNamespace): RouteScan {
  let scan: Promise<KVRouteConfigWithDomain[]> | undefined;
  return () => {
    scan ??= scanRoutesByKey(kv);
    return scan;
  };
}

/**
 * What an external event's audit row says about the preview-image check
 * (v1.48.0), fixed fields and counts only, never a key or a route path:
 * - `{ checked: false }`: the check could not run (a KV, R2 or D1 failure, or
 *   an unbound bucket); the row is recorded all the same;
 * - every `checked: true` row carries `defaults`: how many domains' default
 *   card images (`PREVIEW_DEFAULT_IMAGES`) are the object;
 * - `{ checked: true, routes: 0, defaults }`: no route shows the object as
 *   its link-preview image;
 * - a delete, `{ checked: true, routes }`: `routes` routes now show a missing
 *   image (nothing to measure);
 * - a create, `{ checked: true, routes, measured: true, sizeDiffers, unsized }`:
 *   of the `routes` routes that show it, `sizeDiffers` stored a pixel size
 *   other than the new object's and `unsized` stored none (not counted in
 *   `sizeDiffers`);
 * - a create, `{ checked: true, routes, measured: false }`: routes show it,
 *   but the new object cannot be measured as a preview image (gone, over
 *   600,000 bytes, or not a JPEG or PNG): every such route's card is stale;
 * - a create, `{ checked: true, routes, measured: false, superseded: true }`:
 *   the key now holds a later object than the event's (its ETag differs), so
 *   this row cannot say; the later event's row does. An event with no ETag
 *   records `measured: false` with no `superseded` field.
 */
type PreviewImageCheck =
  | { checked: false }
  | {
      checked: true;
      routes: number;
      defaults: number;
      measured?: boolean;
      sizeDiffers?: number;
      unsized?: number;
      superseded?: true;
    };

/** Whether this event's fingerprint is already recorded (a redelivery). */
async function alreadyRecorded(
  db: ReturnType<typeof createDb>,
  fingerprint: string,
): Promise<boolean> {
  const rows = await db
    .select({ fingerprint: r2EventSeen.fingerprint })
    .from(r2EventSeen)
    .where(eq(r2EventSeen.fingerprint, fingerprint))
    .limit(1);
  return rows.length > 0;
}

/**
 * The preview-image check of an external event (v1.48.0): an object written
 * or deleted directly in Cloudflare bypasses the refusal of an overwrite or a
 * delete, so the row records whether a route shows it as its link-preview
 * image and, for a create, whether the route's stored pixel size still
 * matches. Only for a bucket that can hold a preview image (`undefined`
 * elsewhere: no field), and not for a redelivery (its fingerprint is already
 * recorded, so the row is a duplicate: `undefined`, no scan). It never
 * throws: a failure is recorded as `{ checked: false }`, so the event's row
 * is never lost or delayed by it.
 *
 * The event names the bucket R2 holds; route records name the binding's
 * bucket name, so the check runs where the two agree (production's names in
 * `wrangler.toml`). A development environment whose buckets are named
 * differently (`files-dev`) gets no field.
 *
 * Cost, external events in preview-capable buckets only (Bifrost's own writes
 * are correlated first and never reach this): one D1 read of the
 * fingerprint; the route scan (one KV list per 1,000 keys and one bulk read
 * per 100 route keys), made at most once per batch and shared by its events;
 * and, for a create a route names, one R2 `get` of at most 600,000 bytes (a
 * larger body is cancelled unread).
 */
async function externalPreviewImageCheck(
  env: Bindings,
  db: ReturnType<typeof createDb>,
  fingerprint: string,
  event: R2EventMessage,
  kind: EventKind,
  routeScan: RouteScan,
): Promise<PreviewImageCheck | undefined> {
  const bucket = event.bucket;
  if (!isValidR2Bucket(bucket) || !mayHoldPreviewImage(bucket)) return undefined;
  try {
    if (await alreadyRecorded(db, fingerprint)) return undefined;
    const routes = objectRouteUses(await routeScan(), bucket, event.object.key).previewImage;
    // Domains whose default card image is the object: counted, never named
    const defaults = defaultImageDomainsUsingObject(bucket, event.object.key).length;
    if (routes.length === 0) return { checked: true, routes: 0, defaults };
    if (kind === 'delete') return { checked: true, routes: routes.length, defaults };
    const binding = env[BUCKET_BINDINGS[bucket]];
    if (!binding) return { checked: false };
    // The object the event names, by its ETag: a later write to the key
    // before this event was consumed answers `superseded`, and this row's
    // size check cannot be made (a later event's row carries it). With no
    // ETag the stored object cannot be tied to the event: `measured: false`,
    // and no `superseded` field (unknown, not claimed)
    const eTag = event.object.eTag;
    if (!eTag) return { checked: true, routes: routes.length, defaults, measured: false };
    const size = await measureStoredImage(binding, event.object.key, eTag);
    if (size === 'superseded') {
      return { checked: true, routes: routes.length, defaults, measured: false, superseded: true };
    }
    if (typeof size === 'string' || 'reason' in size) {
      return { checked: true, routes: routes.length, defaults, measured: false };
    }
    const sized = routes.filter(
      route =>
        typeof route.previewImageWidth === 'number' && typeof route.previewImageHeight === 'number',
    );
    const sizeDiffers = sized.filter(
      route => route.previewImageWidth !== size.width || route.previewImageHeight !== size.height,
    ).length;
    return {
      checked: true,
      routes: routes.length,
      defaults,
      measured: true,
      sizeDiffers,
      unsized: routes.length - sized.length,
    };
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'r2-event-preview-check-not-run',
        // The class only, never the message (a KV error names a route key)
        errorName: errorName(error),
        bucket,
      }),
    );
    return { checked: false };
  }
}

/**
 * Process one R2 event. Throws on transient failures (D1 errors) so the queue
 * retries and eventually dead-letters — a swallowed failure here would
 * permanently lose an audit event.
 */
async function processEvent(
  env: Bindings,
  event: R2EventMessage,
  /** The batch's one route scan (`lazyRouteScan`, v1.48.0) */
  routeScan: RouteScan = lazyRouteScan(env.ROUTES),
): Promise<void> {
  const kind = event?.action ? eventKindOf(event.action) : null;
  // One gate for every later line (v1.39.0): a known action, a valid bucket
  // name and a string key within R2's limit, or the message is malformed
  if (!kind || !isWellFormedEvent(event)) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'r2-event-skipped-malformed',
        ...eventLogFields(event),
      }),
    );
    return;
  }

  const db = createDb(env.DB);
  const fingerprint = eventFingerprint(event);

  // Malformed eventTime: degrade to a best-effort external row (correlation is
  // meaningless without a timestamp) instead of burning retries on NaN params.
  const eventTimeMs = Date.parse(event.eventTime ?? '');
  if (Number.isNaN(eventTimeMs)) {
    const previewImage = await externalPreviewImageCheck(
      env,
      db,
      fingerprint,
      event,
      kind,
      routeScan,
    );
    const row = await recordEventRow(db, fingerprint, {
      ...eventAuditValues(event, kind, outsideActor(event), {
        malformedEventTime: true,
        ...(previewImage && { previewImage }),
      }),
    });
    logOutcome(event, 'r2-event-external', row);
    return;
  }
  const eventTimeSecs = Math.floor(eventTimeMs / 1000);

  // System attribution: daily backup writes (no per-object Bifrost audit entry). Only what
  // the run itself stores, when it runs (v1.62.0): any other write is somebody else's.
  const isBackupWrite =
    event.bucket === BACKUP_BUCKET_NAME &&
    isBackupRunWrite(event.action, event.object.key, eventTimeMs);
  if (isBackupWrite) {
    const row = await recordEventRow(db, fingerprint, eventAuditValues(event, kind, BACKUP_ACTOR));
    logOutcome(event, 'r2-event-system-attributed', row);
    return;
  }

  // Feedback artifacts.
  if (event.bucket === FEEDBACK_BUCKET_NAME) {
    const row = await processFeedbackEvent(db, event, kind, eventTimeSecs, fingerprint);
    logOutcome(event, 'r2-event-feedback', row);
    return;
  }

  const { outcome, incompleteMoveAuditId, unconfirmedAuditId } = await claimCorrelation(
    db,
    event,
    kind,
    eventTimeSecs,
    fingerprint,
  );
  if (outcome !== 'unmatched') {
    if (outcome === 'duplicate') logOutcome(event, 'r2-event-duplicate', { recorded: false });
    return;
  }

  // An external create or delete (v1.48.0): does a route show the object as
  // its link-preview image?
  const previewImage = await externalPreviewImageCheck(
    env,
    db,
    fingerprint,
    event,
    kind,
    routeScan,
  );
  const row = await recordEventRow(
    db,
    fingerprint,
    eventAuditValues(event, kind, outsideActor(event), {
      ...(incompleteMoveAuditId !== undefined && { incompleteMoveAuditId }),
      ...(unconfirmedAuditId !== undefined && { unconfirmedAuditId }),
      ...(previewImage && { previewImage }),
    }),
  );
  logOutcome(event, 'r2-event-external', row);
}

/** An R2 bucket name as R2 allows one: 3–63 lower-case letters, digits and hyphens. */
const R2_BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/**
 * The validated fields of an event a log line may carry (v1.39.0), never the
 * whole message body, whose other fields (the account, a copy source,
 * whatever a malformed message holds) no line needs: the action only when it
 * is one this consumer knows and the bucket only when it is a valid bucket
 * name. Never the object key (v1.47.0): the audit row in D1 records it, and a
 * correlated line names that row by `auditId`.
 */
function eventLogFields(event: unknown): {
  action?: string | undefined;
  bucket?: string | undefined;
} {
  if (!isRecord(event)) return {};
  const { action, bucket } = event;
  return {
    action:
      typeof action === 'string' && (CREATE_ACTIONS.has(action) || DELETE_ACTIONS.has(action))
        ? action
        : undefined,
    bucket: typeof bucket === 'string' && R2_BUCKET_NAME.test(bucket) ? bucket : undefined,
  };
}

/**
 * Whether an event has every field the consumer reads in the type it reads it
 * as (v1.39.0): the log-line fields passed {@link eventLogFields} unchanged,
 * and the event time, the object's ETag and size and any copy source are
 * absent or of their types. Anything else is malformed and skipped, never
 * retried (a field that cannot be read would fail the same way every time).
 */
function isWellFormedEvent(event: unknown): boolean {
  if (!isRecord(event) || !isRecord(event['object'])) return false;
  const object = event['object'];
  const key = object['key'];
  const copySource = event['copySource'];
  const fields = eventLogFields(event);
  return (
    fields.action !== undefined &&
    fields.bucket !== undefined &&
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= 1024 &&
    isOptional(event['eventTime'], isString) &&
    isOptional(object['eTag'], isString) &&
    isOptional(object['size'], value => typeof value === 'number') &&
    (copySource === undefined ||
      (isRecord(copySource) &&
        isOptional(copySource['bucket'], isString) &&
        isOptional(copySource['object'], isString)))
  );
}

/**
 * The outcome line: `written` when the event's audit row was written, with
 * its `auditId` (v1.47.0), else `r2-event-duplicate` (a redelivery: no row).
 */
function logOutcome(event: R2EventMessage, written: string, row: RecordedRow): void {
  console.log(
    JSON.stringify({
      level: 'info',
      message: row.recorded ? written : 'r2-event-duplicate',
      ...eventLogFields(event),
      ...(row.recorded && row.auditId !== undefined ? { auditId: row.auditId } : {}),
    }),
  );
}

/** Opportunistic per-batch prune: markers older than the retention are dead. */
async function pruneMarkers(db: ReturnType<typeof createDb>): Promise<void> {
  const cutoff = Math.floor(Date.now() / 1000) - MARKER_RETENTION_SECS;
  try {
    await db.batch([
      db.delete(r2EventSeen).where(lt(r2EventSeen.createdAt, cutoff)),
      db.delete(r2EventCorrelations).where(lt(r2EventCorrelations.createdAt, cutoff)),
    ]);
  } catch (error) {
    // Prune is best-effort housekeeping — never block event processing on it.
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'r2-event-prune-failed',
        errorName: errorName(error),
      }),
    );
  }
}

/**
 * Queue consumer entrypoint for R2 event notifications (v1.28.0).
 *
 * Flag-gated by R2_EVENT_AUDIT: any value other than "on" acks and discards the
 * batch (90s rollback — notification rules can stay attached). Per-message
 * failures retry individually (then DLQ); one bad message never blocks a batch.
 */
export async function handleR2EventBatch(
  batch: MessageBatch<R2EventMessage>,
  env: Bindings,
): Promise<void> {
  if (env.R2_EVENT_AUDIT !== 'on') {
    batch.ackAll();
    return;
  }

  const db = createDb(env.DB);
  await pruneMarkers(db);
  // One route scan for the whole batch, made only if an event needs it
  const routeScan = lazyRouteScan(env.ROUTES);

  for (const message of batch.messages) {
    try {
      await processEvent(env, message.body, routeScan);
      message.ack();
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'r2-event-processing-failed',
          ...eventLogFields(message.body),
          errorName: errorName(error),
        }),
      );
      message.retry();
    }
  }
}

// Internal exports for unit tests
export const _internal = {
  eventKindOf,
  eventFingerprint,
  matchRow,
  claimCorrelation,
  processEvent,
  externalPreviewImageCheck,
  lazyRouteScan,
  CORRELATION_WINDOW_SECS,
};
