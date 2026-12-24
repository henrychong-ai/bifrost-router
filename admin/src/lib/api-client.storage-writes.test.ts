import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({
  env: { API_ORIGIN: 'https://api.example.test' },
}));

import { storageApi } from './api-client';
import { storageWriteMayHaveLanded } from './storage-write-outcome';

/** What the storage writes send, and what they take as a success. */
const note = { bucket: 'files', key: 'a.txt', commentUpdatedBy: 'u', commentUpdatedAt: 1 };
function answer(body: object) {
  const sent = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(body));
  vi.stubGlobal('fetch', sent);
  return sent;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const writes: [string, () => Promise<unknown>][] = [
  ['delete', () => storageApi.deleteObject('files', 'a.txt', 'v1')],
  ['rename', () => storageApi.renameObject('files', 'a.txt', 'b.txt')],
  ['move', () => storageApi.moveObject('files', 'a.txt', 'assets')],
  ['details update', () => storageApi.updateObjectMetadata('files', 'a.txt', {})],
  ['note', () => storageApi.setComment('files', 'a.txt', 'mine', 'theirs')],
];

describe('storage writes of the dashboard', () => {
  it.each(writes)(
    'a %s answered 2xx without success is an unclear outcome',
    async (_what, write) => {
      answer({ success: false, data: { ...note, comment: 'mine' } });
      const failed = await write().then(
        () => 'taken as a success',
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(Error);
      expect(storageWriteMayHaveLanded(failed)).toBe(true);
    },
  );

  it('a delete names the version', async () => {
    const sent = answer({ success: true });
    await storageApi.deleteObject('files', 'a.txt', 'v 1');
    expect(String(sent.mock.lastCall?.[0])).toMatch(
      /\/objects\/a\.txt\?expectedVersion=v(\+|%20)1$/,
    );
  });

  it('a note names the one it replaces, null for none', async () => {
    const sent = answer({ success: true, data: { ...note, comment: 'mine' } });
    await storageApi.setComment('files', 'a.txt', 'mine', null);
    expect(sent.mock.lastCall?.[1]?.body).toBe('{"comment":"mine","expectedComment":null}');
  });

  it('passes on the version, an unreadable note and a warning', async () => {
    const object = { key: 'a.txt', size: 1, etag: 'e', uploaded: '2026-12-01T00:00:00.000Z' };
    const extra = { version: 'v1', commentUnreadable: true };
    answer({ success: true, data: { ...object, ...extra } });
    expect(await storageApi.getObjectMeta('files', 'a.txt')).toMatchObject(extra);
    answer({ success: true, data: { key: 'b.txt', noteWarning: 'Its note was not carried.' } });
    expect((await storageApi.renameObject('files', 'a.txt', 'b.txt')).noteWarning).toBe(
      'Its note was not carried.',
    );
  });
});
