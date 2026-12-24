import { describe, expect, it } from 'vitest';
import { ApiError, OfflineWriteError } from './api-error';
import {
  isObjectChangedError,
  storageFailureText,
  storageListsAreStale,
  storageWriteMayHaveLanded,
} from './storage-write-outcome';

const answer = (status: number, code: string) =>
  new ApiError(status, 'its own text', undefined, { code });
const unconfirmed =
  'Move could not be confirmed: it may have gone through. The list is reloading; check it before you try again.';

describe('how a failed storage write is told', () => {
  it.each<[string, Error, boolean, boolean, string]>([
    ['no answer', new TypeError('Failed to fetch'), true, true, unconfirmed],
    ['a 5xx', new ApiError(502, 'Bad gateway'), true, true, unconfirmed],
    [
      'a changed file',
      answer(409, 'STORE_OBJECT_CHANGED'),
      false,
      true,
      'Move failed: its own text',
    ],
    ['a half-finished move', answer(500, 'STORE_MOVE_INCOMPLETE'), false, true, 'its own text'],
    [
      'an unreadable note',
      answer(503, 'STORE_NOTE_UNREADABLE'),
      false,
      false,
      'Move failed: its own text',
    ],
    ['a changed note', answer(409, 'STORE_NOTE_CHANGED'), false, true, 'Move failed: its own text'],
    [
      'a write without a known outcome',
      answer(500, 'STORE_WRITE_UNCONFIRMED'),
      true,
      true,
      unconfirmed,
    ],
    ['a refusal', answer(403, 'FORBIDDEN'), false, false, 'Move failed: its own text'],
    [
      'an offline refusal',
      new OfflineWriteError(),
      false,
      false,
      'Move failed: You are offline, so this change was not sent. Connect, then try again.',
    ],
  ])('%s', (_what, error, landed, stale, text) => {
    expect(storageWriteMayHaveLanded(error)).toBe(landed);
    expect(storageListsAreStale(error)).toBe(stale);
    expect(storageFailureText('Move', error)).toBe(text);
  });

  it('only the code says that a file changed, not the status', () => {
    expect(isObjectChangedError(answer(409, 'STORE_OBJECT_CHANGED'))).toBe(true);
    expect(isObjectChangedError(answer(409, 'STORE_OBJECT_EXISTS'))).toBe(false);
  });
});
