import {
  STORE_MOVE_INCOMPLETE,
  STORE_NOTE_CHANGED,
  STORE_NOTE_UNREADABLE,
  STORE_OBJECT_CHANGED,
} from '@bifrost/shared';
import { ApiError, isUncertainAnswer } from './api-error';

const hasCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;

/**
 * Whether `error` is the Worker's refusal to write over or delete a file that
 * was changed or deleted meanwhile (409 `STORE_OBJECT_CHANGED`):
 * nothing was written, and the version on show is no longer the stored one.
 */
export const isObjectChangedError = (error: unknown) => hasCode(error, STORE_OBJECT_CHANGED);

/** Whether the note was changed since the person saw it (409): theirs was not saved. */
export const isNoteChangedError = (error: unknown) => hasCode(error, STORE_NOTE_CHANGED);

/** Whether a rename or move did not finish: its text says what is where, and must be read. */
export const isMoveIncompleteError = (error: unknown) => hasCode(error, STORE_MOVE_INCOMPLETE);

/**
 * Whether a failed storage write may have been carried out: no definite answer
 * (`isUncertainAnswer`), except two 5xx answers that say exactly what happened,
 * a half-finished rename or move and a note that stopped the write.
 */
export function storageWriteMayHaveLanded(error: unknown): boolean {
  if (isMoveIncompleteError(error) || hasCode(error, STORE_NOTE_UNREADABLE)) return false;
  return isUncertainAnswer(error);
}

/**
 * Whether the Storage lists no longer show what is stored after a failed write:
 * it may have been carried out, it copied the file but left the original, or the
 * file had changed. Any other failure is a refusal that changed nothing.
 */
export function storageListsAreStale(error: unknown): boolean {
  return (
    storageWriteMayHaveLanded(error) ||
    isMoveIncompleteError(error) ||
    isNoteChangedError(error) ||
    isObjectChangedError(error)
  );
}

/** The toast for a failed storage write; `action` names it ("Rename"). */
export function storageFailureText(action: string, error: unknown): string {
  if (storageWriteMayHaveLanded(error)) {
    return `${action} could not be confirmed: it may have gone through. The list is reloading; check it before you try again.`;
  }
  const reason = error instanceof Error ? error.message : 'Unknown error';
  // It says itself what was done and what was not
  return isMoveIncompleteError(error) ? reason : `${action} failed: ${reason}`;
}
