import { FEEDBACK_SAVED_UNREAD, MAX_JSON_ANSWER_BYTES } from '@bifrost/shared';
import type { Route } from './schemas';

/**
 * The dashboard's API error.
 *
 * Its own module so callers that need only the error shape do not pull in
 * `api-client.ts`, which validates the runtime environment at import time.
 */
export class ApiError extends Error {
  status: number;
  /**
   * The refusal's `details` object, verbatim. The route-target credential
   * guard answers `error: 'ROUTE_TARGET_CREDENTIAL'` with
   * `details: { parameters: [...] }`, and the dashboard needs those NAMES to
   * write its confirmation. Values are never sent.
   */
  details?: unknown;
  /**
   * The refusal's machine-readable code when the server sent one beside a
   * message (`{ error: 'QR_NOT_FOUND', message }`, v1.38.0).
   */
  code?: string | undefined;

  constructor(
    status: number,
    message: string,
    details?: unknown,
    extra: { code?: string | undefined } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.code = extra.code;
  }
}

/**
 * A storage upload answered 2xx with a body the dashboard cannot read as the
 * stored object (v1.49.0): not `{ success: true, data: { key } }`. Treated as
 * an error, never as a success, so nothing is filled in from an answer that
 * does not name the stored object; whether the bytes were stored is unknown.
 * A fixed message.
 */
export class MalformedAnswerError extends Error {
  constructor() {
    super("The upload's answer could not be read.");
    this.name = 'MalformedAnswerError';
  }
}

/** The fixed text of each {@link DownloadStoppedError} reason. */
const DOWNLOAD_STOPPED_TEXT = {
  refused: 'The download was refused.',
  'too-large': 'The download passed its size limit.',
  'wrong-length': 'The download did not match its stated length.',
} as const;

/**
 * A download stopped by the dashboard itself (v1.49.0): its answer was
 * refused before the body was read (`DownloadOptions.check`), the body
 * passed `maxBytes` and was cancelled, or (v1.51.2) the bytes counted did
 * not match the answer's own stated length. `reason` says which; the
 * message is a fixed text.
 */
export class DownloadStoppedError extends Error {
  readonly reason: keyof typeof DOWNLOAD_STOPPED_TEXT;
  constructor(reason: keyof typeof DOWNLOAD_STOPPED_TEXT) {
    super(DOWNLOAD_STOPPED_TEXT[reason]);
    this.name = 'DownloadStoppedError';
    this.reason = reason;
  }
}

/**
 * The status of an {@link ApiError} the dashboard builds itself from an answer
 * that says nothing definite (v1.41.2): a route write the server answered 2xx
 * with `success: false` or no route. A 2xx means the request was not refused,
 * so whether the write landed is unknown; status 0, like no answer at all,
 * reads as uncertain ({@link isUncertainAnswer}), never as a 4xx refusal.
 */
export const UNCONFIRMED_ANSWER_STATUS = 0;

/**
 * A successful answer over the client's limit, given up unread. Whether a write was
 * carried out is unknown; a read asked for again would be as large, so it is not retried.
 */
export class AnswerTooLargeError extends ApiError {
  constructor() {
    super(
      UNCONFIRMED_ANSWER_STATUS,
      `The answer was over ${MAX_JSON_ANSWER_BYTES / 1024 ** 2} MiB, so it was not read.`,
    );
    this.name = 'AnswerTooLargeError';
  }
}

/**
 * A route write the dashboard refused itself, before any request was sent
 * (v1.41.2): the one marker for "nothing went out", so nothing changed. Every
 * such client-side refusal extends it (another write of this session holds
 * the route, `RouteWritePendingError`; the write names no domain,
 * `RouteWriteDomainError`; the browser is offline, `OfflineWriteError`), and
 * {@link isUncertainAnswer} reads it as definite.
 */
export class RouteWriteRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RouteWriteRefusedError';
  }
}

/**
 * Any write (route, QR code, file or feedback) refused because the browser is
 * offline (v1.51.7): thrown by the API client before the request, so nothing
 * went out and nothing is sent later. A fixed message.
 */
export class OfflineWriteError extends RouteWriteRefusedError {
  constructor() {
    super('You are offline, so this change was not sent. Connect, then try again.');
    this.name = 'OfflineWriteError';
  }
}

/**
 * Whether `error` leaves it unknown if the server applied the write: anything
 * but an `ApiError` with a 4xx status, the server's own refusal, after which
 * nothing was written, or a {@link RouteWriteRefusedError}, refused before any
 * request. So no HTTP answer (a network failure, an aborted request, an
 * unreadable body), a 5xx (an edge or a Worker can send one after the write
 * landed), and a 2xx the dashboard could not read as a success (status
 * {@link UNCONFIRMED_ANSWER_STATUS}) are all uncertain. The one predicate the
 * route writes, the Routes page and the QR page share (v1.41.2; each carried
 * its own copy of the 4xx check before).
 */
export function isUncertainAnswer(error: unknown): boolean {
  if (error instanceof RouteWriteRefusedError) return false;
  return !(error instanceof ApiError && error.status >= 400 && error.status < 500);
}

/**
 * Whether an error is the server's own answer that a QR code does not exist
 * (v1.38.0): a 404 whose body names `QR_NOT_FOUND`. Any other 404 (a wrong
 * base URL, a proxy in front of the API) says nothing about the code.
 */
export function isQrNotFoundError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 404 && error.code === 'QR_NOT_FOUND';
}

/**
 * Whether an error is the server's answer that a create's id is already taken
 * (v1.38.0): a 409 whose body names `QR_ALREADY_EXISTS`. Not `QR_RECORD_INVALID`
 * (the id holds an unreadable record), which is another 409.
 */
export function isQrAlreadyExistsError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 409 && error.code === 'QR_ALREADY_EXISTS';
}

/**
 * Whether an error is the server's answer that a route create's path is
 * already taken (v1.38.0): a 409 with no code whose text is `Route already
 * exists: …`. Not `ROUTE_RECORD_INVALID` (the path holds an unreadable
 * record), which is a coded 409.
 */
export function isRouteAlreadyExistsError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === undefined &&
    error.message.startsWith('Route already exists')
  );
}

/**
 * A route create retried after an uncertain answer that met a route at its
 * path holding other values (v1.38.0): not this create's own route. Carries
 * the existing route, so the page can offer to view it.
 */
export class RouteExistsError extends ApiError {
  /** The route stored at the path. */
  readonly route: Route;

  constructor(route: Route) {
    super(409, `Route ${route.path} already exists with other values.`);
    this.name = 'RouteExistsError';
    this.route = route;
  }
}

/**
 * The Worker's own sentence for a move that stopped half-way (500
 * `ROUTE_MOVE_INCOMPLETE`), which says what is at each address; null for any other error.
 */
export const unfinishedMoveText = (error: unknown): string | null =>
  error instanceof ApiError && error.code === 'ROUTE_MOVE_INCOMPLETE' ? error.message : null;

/**
 * Whether an error is the Worker's 409 `ROUTE_SOURCE_CHANGED` (v1.40.0 for
 * the edit precondition): the route changed since the dashboard loaded it, so
 * nothing was saved or moved. The caller reloads the route before any retry,
 * which would otherwise send the same stale `expectedUpdatedAt`.
 */
export function isRouteSourceChanged(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    (error.code === 'ROUTE_SOURCE_CHANGED' || error.message === 'ROUTE_SOURCE_CHANGED')
  );
}

/**
 * Whether an error is the server's answer that a feedback change was saved and
 * only reading the item back failed: the change is not to be sent again.
 */
export function isFeedbackSavedUnread(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === FEEDBACK_SAVED_UNREAD;
}

/**
 * Whether an error is a 404 answer (v1.41.1). The Worker answers a missing
 * route ("Route not found: …", on an update, toggle, delete, migration or
 * transfer) as a bare text with no code, and an unknown endpoint, the admin
 * API hidden on another host or a proxy in front of the API answer 404 too,
 * so it never says the route is gone: a route write answered this way only
 * refetches the listings. (A QR code's own absence has a code,
 * {@link isQrNotFoundError}.) It narrows to a 404 `ApiError` only, so a
 * `false` answer never narrows an `ApiError` away (v1.41.1 review).
 */
export function isNotFoundError(error: unknown): error is ApiError & { status: 404 } {
  return error instanceof ApiError && error.status === 404;
}
