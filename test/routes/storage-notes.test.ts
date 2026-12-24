/**
 * The note of a file is changed only as its author saw it, and one that cannot
 * be read is never taken for none. Another writer's step runs inside one storage
 * or database call of the first, so each race happens on every run.
 */
import { env } from 'cloudflare:test';
import type { R2ObjectInfo } from '@bifrost/shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllRoutes, clearR2, createAuditLogsTable, createFileCommentsTable } from '../helpers';
import {
  answerLost,
  beforeNote,
  bucketWith,
  call,
  down,
  editNote,
  failingNote,
  files,
  heldDelete,
  notes,
  notesUnreadable,
  oldNote,
  putJson,
  recorded,
  uploadOf,
} from './storage-harness';

beforeAll(async () => {
  await createAuditLogsTable();
  await createFileCommentsTable();
});

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await clearAllRoutes();
  await clearR2();
  await env.ASSETS_BUCKET.delete('b.txt');
  await env.DB.exec('DELETE FROM file_comments');
  await env.DB.exec('DELETE FROM audit_logs');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('an edit of a note beside another', () => {
  const changed = { status: 409, code: 'STORE_NOTE_CHANGED' };
  beforeEach(async () => {
    await files.put('a.txt', 'one');
  });

  it('changes only the note its author saw', async () => {
    await oldNote('a.txt', 'first');
    expect((await editNote('a.txt', 'by one', { expectedComment: 'first' })).status).toBe(200);
    expect(await editNote('a.txt', 'by another', { expectedComment: 'first' })).toMatchObject(
      changed,
    );
    expect(await editNote('a.txt', null, { expectedComment: null })).toMatchObject(changed);
    expect(await notes()).toEqual({ 'files/a.txt': 'by one' });
  });

  it('that names no note writes only over the one it read', async () => {
    await oldNote('a.txt', 'first');
    const DB = beforeNote(/^UPDATE/, () => editNote('a.txt', 'theirs'));
    expect(await call('comment/a.txt', putJson({ comment: 'mine' }), { DB })).toMatchObject(
      changed,
    );
    expect(await notes()).toEqual({ 'files/a.txt': 'theirs' });
  });

  it.each([
    ['gone', async () => files.delete('a.txt'), 500, 'STORE_WRITE_UNCONFIRMED'],
    ['another', async () => files.put('a.txt', 'another file'), 409, 'STORE_OBJECT_CHANGED'],
  ])('is taken back when its file is %s by then', async (_what, act, status, code) => {
    const DB = beforeNote(/^INSERT/, act);
    expect(await call('comment/a.txt', putJson({ comment: 'mine' }), { DB })).toMatchObject({
      status,
      code,
    });
    expect(await notes()).toEqual({});
  });

  it('is not called unsaved when a rename has taken it along already', async () => {
    await oldNote('a.txt', 'first');
    const { bindings, reached, release } = heldDelete();
    let other: ReturnType<typeof call> | undefined;
    let looks = 0;
    const answer = await call('comment/a.txt', putJson({ comment: 'mine' }), {
      FILES_BUCKET: bucketWith({
        head: async key => {
          looks += 1;
          if (looks === 2) {
            // The rename reads the new note, copies it and the file, and deletes the original
            other = call(
              'rename',
              { method: 'POST', body: JSON.stringify({ oldKey: 'a.txt', newKey: 'b.txt' }) },
              bindings,
            );
            await reached;
          }
          return files.head(key);
        },
      }),
    });
    release();
    expect((await other)?.status).toBe(200);
    expect(answer).toMatchObject({ status: 500, code: 'STORE_WRITE_UNCONFIRMED' });
    expect(answer.error).toContain('Look where the note is before you save it again.');
    expect((await notes())['files/b.txt']).toBe('mine');
  });

  it('that the database did not answer is said to be unknown, and recorded', async () => {
    await oldNote('a.txt', 'first');
    let failed = false;
    const lost = answerLost(/^UPDATE/);
    const DB = new Proxy(lost, {
      get(db, property) {
        if (property === 'prepare') {
          return (query: string) => {
            if (failed && /^select .*file_comments/i.test(query)) throw new Error('D1_ERROR: down');
            if (query.startsWith('UPDATE')) failed = true;
            return db.prepare(query);
          };
        }
        const value: unknown = Reflect.get(db, property);
        return typeof value === 'function' ? value.bind(db) : value;
      },
    });
    const answer = await call('comment/a.txt', putJson({ comment: 'mine' }), { DB });
    expect(answer).toMatchObject({ status: 500, code: 'STORE_WRITE_UNCONFIRMED' });
    expect(answer.error).toContain('The note was: "mine"');
    expect(await notes()).toEqual({ 'files/a.txt': 'mine' });
    expect(await recorded()).toMatchObject({
      unconfirmed: true,
      comment: { before: 'first', after: 'mine' },
    });
  });

  it.each([
    [
      'the note cannot be taken back',
      () =>
        failingNote(
          /^DELETE/,
          beforeNote(/^INSERT/, async () => files.delete('a.txt')),
        ),
      {},
    ],
    [
      'a rename took it along',
      () => env.DB,
      {
        head: (() => {
          let looks = 0;
          return async (key: string) => {
            looks += 1;
            if (looks > 1) {
              await files.delete('a.txt');
              await env.DB.exec("UPDATE file_comments SET key = 'b.txt'");
            }
            return files.head(key);
          };
        })(),
      },
    ],
    [
      'the file cannot be looked at',
      () => env.DB,
      {
        head: (() => {
          let looks = 0;
          return async (key: string) => {
            looks += 1;
            return looks > 1 ? down() : files.head(key);
          };
        })(),
      },
    ],
  ])('is never called unsaved for certain when %s', async (_why, DB, methods) => {
    expect(
      await call('comment/a.txt', putJson({ comment: 'mine' }), {
        DB: DB(),
        FILES_BUCKET: bucketWith(methods as Partial<R2Bucket>),
      }),
    ).toMatchObject({ status: 500, code: 'STORE_WRITE_UNCONFIRMED' });
    expect(Object.values(await notes())).toEqual(['mine']);
    expect(await recorded()).toMatchObject({ unconfirmed: true });
  });

  describe.each([
    ['changed', 'mine'],
    ['cleared', null],
  ])('that is %s over an earlier one', (_what, comment) => {
    const verb = comment === null ? /^DELETE/ : /^UPDATE/;
    const save = (DB: D1Database, extra: object = { expectedComment: 'first' }) =>
      call('comment/a.txt', putJson({ comment, ...extra }), { DB });
    const refused = { status: 409, code: 'STORE_OBJECT_CHANGED' };
    beforeEach(async () => {
      await oldNote('a.txt', 'first');
    });

    it.each([
      ['deletes', 'objects/a.txt', { method: 'DELETE' }, {}],
      [
        'renames',
        'rename',
        { method: 'POST', body: JSON.stringify({ oldKey: 'a.txt', newKey: 'b.txt' }) },
        { 'files/b.txt': 'first' },
      ],
    ])('is not called saved while somebody %s the file', async (_how, path, init, left) => {
      const { bindings, reached, release } = heldDelete();
      let other: ReturnType<typeof call> | undefined;
      const answer = await save(
        beforeNote(verb, async () => {
          other = call(path, init, bindings);
          await reached;
        }),
      );
      release();
      expect(answer).toMatchObject({ status: 500, code: 'STORE_WRITE_UNCONFIRMED' });
      expect(answer.error?.includes('The note was: "mine"')).toBe(comment !== null);
      expect((await other)?.status).toBe(200);
      // The other writer finds the note it read, and nothing stays at the empty key
      expect(await notes()).toEqual(left);
      await call('upload', uploadOf('a.txt', 'a new file'));
      expect((await call('meta/a.txt')).data).not.toHaveProperty('comment');
    });

    it.each([
      ['with the note it saw', { expectedComment: 'first' }],
      ['without one', {}],
    ])('leaves the note of a replacement as it was, %s', async (_which, extra) => {
      const DB = beforeNote(verb, async () => files.put('a.txt', 'another file'));
      expect(await save(DB, extra)).toMatchObject(refused);
      expect(await notes()).toEqual({ 'files/a.txt': 'first' });
      const { results } = await env.DB.prepare('SELECT updated_at FROM file_comments').all();
      expect(results).toEqual([{ updated_at: 1 }]);
    });

    it('is unconfirmed when it cannot be undone', async () => {
      // The undo is an UPDATE for a changed note and an INSERT for a cleared one
      const DB = failingNote(
        comment === null ? /^INSERT/ : /^UPDATE .* updated_at = \?/,
        beforeNote(verb, async () => files.delete('a.txt')),
      );
      expect(await save(DB)).toMatchObject({ status: 500, code: 'STORE_WRITE_UNCONFIRMED' });
      expect(await recorded()).toMatchObject({ unconfirmed: true });
    });
  });

  it.each([
    ['set', 'mine'],
    ['cleared', null],
  ])('that was %s and lost its answer is a success on the next try', async (_what, comment) => {
    await oldNote('a.txt', 'first');
    // Lost on the way back from the Worker
    await editNote('a.txt', comment, { expectedComment: 'first' });
    const again = await editNote('a.txt', comment, { expectedComment: 'first' });
    expect(again).toMatchObject({ status: 200, data: { comment } });
    // Or between the Worker and the database
    await env.DB.exec('DELETE FROM file_comments');
    await oldNote('a.txt', 'first');
    const DB = answerLost(comment === null ? /^DELETE/ : /^UPDATE/);
    expect((await call('comment/a.txt', putJson({ comment }), { DB })).status).toBe(200);
  });

  it('expects none where there was none', async () => {
    expect((await editNote('a.txt', 'mine', { expectedComment: null })).status).toBe(200);
    expect(await editNote('a.txt', 'again', { expectedComment: null })).toMatchObject(changed);
  });
});

describe('a note', () => {
  it('that cannot be read is said so in the details and the listing', async () => {
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'precious');
    const bindings = { DB: notesUnreadable };
    const details = await call('meta/a.txt', {}, bindings);
    expect(details).toMatchObject({ status: 200, data: { commentUnreadable: true } });
    expect(details.data).not.toHaveProperty('comment');
    const listed = (await call('objects?offset=0', {}, bindings)) as unknown as {
      data: { objects: R2ObjectInfo[] };
    };
    expect(listed.data.objects[0]).toMatchObject({ key: 'a.txt', commentUnreadable: true });
    expect((await call('meta/a.txt')).data).not.toHaveProperty('commentUnreadable');
  });
});
