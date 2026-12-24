/**
 * The machine codes of storage answers a client acts on, written once for the
 * Worker, the dashboard and the MCP server. An answer holds its code in `error`
 * and its sentence in `message`; only `STORE_OBJECT_EXISTS` is in `code`, with
 * the sentence in `error`.
 */

/**
 * 503: the note of a file could not be read, so a write that would lose it did
 * nothing. Try again.
 */
export const STORE_NOTE_UNREADABLE = 'STORE_NOTE_UNREADABLE';

/** 409: an upload without `overwrite` met an object at the key. */
export const STORE_OBJECT_EXISTS = 'STORE_OBJECT_EXISTS';

/**
 * 409: the object is not the version the write was meant for, or was changed or
 * deleted while the write ran. Nothing was written: look at what is there, then try
 * again.
 */
export const STORE_OBJECT_CHANGED = 'STORE_OBJECT_CHANGED';

/**
 * 409: the note of a file is not the one the edit was made on. Nothing was written:
 * look at the current note.
 */
export const STORE_NOTE_CHANGED = 'STORE_NOTE_CHANGED';

/**
 * 500: an upload, a delete or a details update that storage reported as failed,
 * but may have carried out; or an edit of a note that the database did not answer,
 * or whose file is gone or could not be looked at afterwards. Look at what is
 * stored before repeating it.
 */
export const STORE_WRITE_UNCONFIRMED = 'STORE_WRITE_UNCONFIRMED';

/**
 * 500: a rename or move did not finish: the original is still there, or may be, or the
 * copy may not be. The message says what is known of both places and what to do.
 */
export const STORE_MOVE_INCOMPLETE = 'STORE_MOVE_INCOMPLETE';
