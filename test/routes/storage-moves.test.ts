/**
 * A rename and a move copy the file they were asked for, with its note, and say
 * what is there when they did not finish. Another writer's step runs inside one
 * storage or database call of the first, so each race happens on every run.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import { clearAllRoutes, clearR2, createAuditLogsTable, createFileCommentsTable } from '../helpers';
import {
  afterDelete,
  afterRead,
  answerLost,
  beforeNote,
  bucketWith,
  call,
  copies,
  down,
  editNote,
  failingDelete,
  failingNote,
  files,
  notes,
  notesUnreadable,
  oldNote,
  putJson,
  recorded,
  textAt,
  uploadOf,
} from './storage-harness';

const purges = vi.hoisted(() => vi.fn<(place: string) => void>());
vi.mock('../../src/utils/cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  purgeR2CacheForObject: async (_routes: unknown, bucket: string, key: string) =>
    purges(`${bucket}/${key}`),
}));

const changed = { status: 409, success: false, code: 'STORE_OBJECT_CHANGED' };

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
  purges.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(copies)('a $write', ({ path, body, target, names: [from, to] }) => {
  const run = (methods: Partial<R2Bucket> = {}) =>
    call(
      path,
      { method: 'POST', body: JSON.stringify(body) },
      { FILES_BUCKET: bucketWith(methods) },
    );
  const copied = async () => (await target.get('b.txt'))?.text() ?? null;
  beforeEach(async () => {
    await env.DB.exec('DELETE FROM audit_logs');
    await target.delete('b.txt');
    await files.put('a.txt', 'one');
  });

  it('refuses an expectedVersion instead of ignoring it', async () => {
    const asked = { ...body, expectedVersion: 'v1' };
    const answer = await call(path, { method: 'POST', body: JSON.stringify(asked) });
    expect(answer.status).toBe(400);
    expect(answer.code).toBe('UNKNOWN_FIELD');
    expect([await textAt('a.txt'), await copied()]).toEqual(['one', null]);
  });

  it('leaves the copy and removes the original', async () => {
    const answer = await run();
    expect(answer).toMatchObject({ status: 200, data: { key: 'b.txt' } });
    expect([await textAt('a.txt'), await copied()]).toEqual([null, 'one']);
    expect(await recorded()).not.toHaveProperty('incomplete');
  });

  it('copies nothing when the file changed after it was checked', async () => {
    let read = 0;
    const answer = await run({
      get: (async (key: string) => {
        read += 1;
        await files.put('a.txt', 'a newer one');
        return files.get(key);
      }) as R2Bucket['get'],
    });
    expect(read).toBe(1);
    expect(answer).toMatchObject(changed);
    expect([await textAt('a.txt'), await copied()]).toEqual(['a newer one', null]);
    expect(await recorded()).toBeNull();
  });

  it('never deletes an original that changed after it was copied', async () => {
    let heads = 0;
    const answer = await run({
      head: async key => {
        if (key === 'a.txt') {
          heads += 1;
          // The second look at the original is the one before its delete
          if (heads === 2) await files.put('a.txt', 'a newer one');
        }
        return files.head(key);
      },
    });
    expect(answer).toMatchObject({ status: 500, code: 'STORE_MOVE_INCOMPLETE' });
    expect(answer.error).toBe(
      `The file was copied to ${to}, but the original ${from} has changed since it was copied and was not deleted. Do not repeat the ${path} and do not delete anything: keep what is at both places, and look at it.`,
    );
    expect([await textAt('a.txt'), await copied()]).toEqual(['a newer one', 'one']);
    expect(await recorded()).toMatchObject({ incomplete: 'source-changed' });
  });

  it('says that both files exist when the delete fails', async () => {
    const answer = await run({ delete: failingDelete(false) });
    expect(answer).toMatchObject({ status: 500, code: 'STORE_MOVE_INCOMPLETE' });
    expect(answer.error).toBe(
      `The file was copied to ${to}, but the original ${from} could not be deleted, so both exist. Do not repeat the ${path}: look at both files, then decide which to keep.`,
    );
    expect([await textAt('a.txt'), await copied()]).toEqual(['one', 'one']);
    expect(await recorded()).toMatchObject({ incomplete: 'source-present' });
  });

  it('says so when the original changed while its delete failed', async () => {
    const answer = await run({
      delete: (async () => {
        await files.put('a.txt', 'a newer one');
        throw new Error('down');
      }) as R2Bucket['delete'],
    });
    expect(answer).toMatchObject({ status: 500, code: 'STORE_MOVE_INCOMPLETE' });
    expect(await textAt('a.txt')).toBe('a newer one');
    expect(await recorded()).toMatchObject({ incomplete: 'source-changed' });
  });

  it('gives the copy the note of the file that was copied, while the original stays', async () => {
    await env.DB.exec('DELETE FROM file_comments');
    await oldNote('a.txt', 'of the copied file');
    await run({
      get: (async (key: string) => {
        const found = await files.get(key);
        // A new file and its note take the original's place
        await files.put('a.txt', 'a newer one');
        await env.DB.exec("UPDATE file_comments SET comment = 'of the newer file'");
        return found;
      }) as R2Bucket['get'],
    });
    const place = target === files ? 'files/b.txt' : 'assets/b.txt';
    expect(await notes()).toEqual({
      'files/a.txt': 'of the newer file',
      [place]: 'of the copied file',
    });
  });

  it('is a success when the failed delete had been applied', async () => {
    expect((await run({ delete: failingDelete(true) })).status).toBe(200);
    expect([await textAt('a.txt'), await copied()]).toEqual([null, 'one']);
  });

  it('says so when it cannot tell what is there', async () => {
    let failed = false;
    const answer = await run({
      delete: (async () => {
        failed = true;
        throw new Error('down');
      }) as R2Bucket['delete'],
      head: async key => {
        if (failed) throw new Error('down');
        return files.head(key);
      },
    });
    expect(answer).toMatchObject({ status: 500, code: 'STORE_MOVE_INCOMPLETE' });
    expect(answer.error).toContain(
      `what is there and at the original ${from} now could not be confirmed`,
    );
    expect(await recorded()).toMatchObject({ incomplete: 'unconfirmed' });
  });
});

describe.each(copies)('a $write beside another writer', ({ write, path, body, target, names }) => {
  const [from, to] = names;
  const place = write === 'move' ? to : `files/${to}`;
  const run = (methods: Partial<R2Bucket> = {}, DB: D1Database = env.DB) =>
    call(
      path,
      { method: 'POST', body: JSON.stringify(body) },
      { DB, FILES_BUCKET: bucketWith(methods) },
    );
  /** The bindings of a write whose copy goes to `target`, with its methods replaced. */
  const runTo = (methods: Partial<R2Bucket>) =>
    call(
      path,
      { method: 'POST', body: JSON.stringify(body) },
      { [write === 'move' ? 'ASSETS_BUCKET' : 'FILES_BUCKET']: bucketWith(methods, target) },
    );
  const copied = async () => (await target.get('b.txt'))?.text() ?? null;
  beforeEach(async () => {
    await files.put('a.txt', 'one');
  });

  it('takes along a note edited meanwhile', async () => {
    await oldNote('a.txt', 'first');
    expect((await run(afterRead(() => editNote('a.txt', 'corrected')))).status).toBe(200);
    expect(await notes()).toEqual({ [place]: 'corrected' });
  });

  it('gives the copy that note also when the original stays', async () => {
    await oldNote('a.txt', 'first');
    await run({
      ...afterRead(() => editNote('a.txt', 'corrected')),
      delete: down as unknown as R2Bucket['delete'],
    });
    expect(await notes()).toEqual({ 'files/a.txt': 'corrected', [place]: 'corrected' });
  });

  it('brings back no note cleared meanwhile', async () => {
    await oldNote('a.txt', 'to be cleared');
    expect((await run(afterRead(() => editNote('a.txt', null)))).status).toBe(200);
    expect(await notes()).toEqual({});
  });

  it.each([
    ['with a note', { comments: 'of the new file' }, { 'files/a.txt': 'of the new file' }],
    ['without one', {}, {}],
  ])('leaves a new file at the old place alone, %s', async (_what, fields, itsNote) => {
    await oldNote('a.txt', 'mine');
    const answer = await run(
      afterDelete(() => call('upload', uploadOf('a.txt', 'a new file', fields))),
    );
    expect(answer.status).toBe(200);
    expect(await textAt('a.txt')).toBe('a new file');
    // Its file has the note, and the new one its own or none
    expect(await notes()).toEqual({ ...itsNote, [place]: 'mine' });
    expect(answer.data?.noteWarning).toContain('The note was changed or removed at the old place');
  });

  it('keeps its note when a new file came and went at the old place', async () => {
    await oldNote('a.txt', 'mine');
    await run(
      afterDelete(async () => {
        await call('upload', uploadOf('a.txt', 'a new file'));
        await call('objects/a.txt', { method: 'DELETE' });
      }),
    );
    expect(await notes()).toEqual({ [place]: 'mine' });
  });

  it('gives back a note edited in the last moment, and leaves it where it is', async () => {
    await oldNote('a.txt', 'first');
    // The edit has found the file, and reaches the database once the file is gone
    const answer = await run(
      afterDelete(() =>
        env.DB.exec("UPDATE file_comments SET comment = 'late' WHERE key = 'a.txt'"),
      ),
    );
    expect(answer.status).toBe(200);
    expect(answer.data?.noteWarning).toContain('The note was: "late"');
    expect(await notes()).toEqual({ 'files/a.txt': 'late', [place]: 'first' });
  });

  it.each([
    ['deleted or renamed', async () => target.delete('b.txt')],
    ['replaced', async () => target.put('b.txt', 'another file')],
  ])('takes the note back when the copy is %s before the note is written', async (_how, act) => {
    await oldNote('a.txt', 'mine');
    const DB = beforeNote(/^never/, act);
    const answer = await run({}, DB);
    expect(answer).toMatchObject({ status: 500, code: 'STORE_MOVE_INCOMPLETE' });
    expect(await recorded()).toMatchObject({ incomplete: 'copy-changed' });
    expect(await textAt('a.txt')).toBe('one');
    expect(await notes()).toEqual({ 'files/a.txt': 'mine' });
  });

  it('says so when the note could not be taken back', async () => {
    await oldNote('a.txt', 'mine');
    const answer = await run(
      {},
      failingNote(
        /^DELETE/,
        beforeNote(/^never/, async () => target.delete('b.txt')),
      ),
    );
    expect(answer.error).toContain('The new place may still show the note of the original');
    expect(answer.error).toContain('The note was: "mine"');
  });

  it('is content when the note was written and only the answer was lost', async () => {
    await oldNote('a.txt', 'mine');
    const answer = await run({}, answerLost(/^never/));
    expect(answer.status).toBe(200);
    expect(answer.data).not.toHaveProperty('noteWarning');
    expect(await notes()).toEqual({ [place]: 'mine' });
  });

  it('replaces a leftover from this very second', async () => {
    await oldNote('a.txt', 'mine');
    await oldNote('b.txt', 'a leftover', target === files ? 'files' : 'assets');
    await env.DB.exec("UPDATE file_comments SET updated_at = unixepoch() WHERE key = 'b.txt'");
    expect((await run()).status).toBe(200);
    expect(await notes()).toEqual({ [place]: 'mine' });
  });

  it('says that the note was not carried, with its text, when the database fails', async () => {
    await oldNote('a.txt', 'precious');
    const answer = await run({}, beforeNote(/^never/, down));
    expect(answer).toMatchObject({ status: 200, data: { key: 'b.txt' } });
    expect(answer.data?.noteWarning).toBe(
      'Its note was not carried to the new file; save it there again. The note was: "precious"',
    );
    expect(await recorded()).toMatchObject({ noteNotCarried: true });
    // Nothing lost: it is still where it was
    expect(await notes()).toEqual({ 'files/a.txt': 'precious' });
  });

  it.each([
    ['deleted', async () => target.delete('b.txt'), null],
    ['replaced', async () => target.put('b.txt', 'another file'), 'another file'],
  ])('keeps the original when its copy was %s meanwhile', async (_how, act, there) => {
    await oldNote('a.txt', 'mine');
    let stored = false;
    const answer = await runTo({
      put: (async (...args: Parameters<R2Bucket['put']>) => {
        const result = await target.put(...args);
        if (!stored) await act();
        stored = true;
        return result;
      }) as R2Bucket['put'],
    });
    expect(answer).toMatchObject({ status: 500, code: 'STORE_MOVE_INCOMPLETE' });
    expect(answer.error).toBe(
      `The file was copied to ${to}, but that copy was changed or deleted meanwhile, so the original ${from} was kept. Look at both places before you repeat the ${write}.`,
    );
    expect([await textAt('a.txt'), await copied()]).toEqual(['one', there]);
    expect(await notes()).toEqual({ 'files/a.txt': 'mine' });
    expect(await recorded()).toMatchObject({ incomplete: 'copy-changed' });
  });

  it('is unconfirmed when the delete failed and the copy is gone', async () => {
    await oldNote('a.txt', 'mine');
    const answer = await run({
      delete: (async (key: string) => {
        await target.delete('b.txt');
        await files.delete(key);
        return down();
      }) as R2Bucket['delete'],
    });
    expect(answer).toMatchObject({ status: 500, code: 'STORE_MOVE_INCOMPLETE' });
    expect(answer.error).toContain('The note was: "mine"');
    expect(await recorded()).toMatchObject({ incomplete: 'unconfirmed' });
  });

  it('does not claim the delete of an original that somebody else deleted', async () => {
    const answer = await run(afterRead(async () => files.delete('a.txt')));
    expect(answer.status).toBe(200);
    expect(await recorded()).toMatchObject({ originalAlreadyGone: true });
  });

  it.each([
    [true, 'there is a file at that place now'],
    [false, 'nothing is there at the moment'],
  ])('touches nothing after a copy without an answer (stored: %s)', async (applied, seen) => {
    await oldNote('a.txt', 'mine');
    await oldNote('b.txt', 'a leftover', target === files ? 'files' : 'assets');
    const answer = await runTo({
      put: (async (...args: Parameters<R2Bucket['put']>) => {
        if (applied) await target.put(...args);
        return down();
      }) as R2Bucket['put'],
    });
    expect(answer).toMatchObject({ status: 500, code: 'STORE_MOVE_INCOMPLETE' });
    expect(answer.error).toBe(
      `Storage reported a failure while the file was copied to ${to}, and ${seen}. The original ${from} was not touched. Look at ${to} before you repeat the ${write}. Its note is still at the old place only. The note was: "mine" The new place may show the note of an earlier file: check it.`,
    );
    expect([await textAt('a.txt'), await copied()]).toEqual(['one', applied ? 'one' : null]);
    expect(await notes()).toEqual({ 'files/a.txt': 'mine', [place]: 'a leftover' });
    expect(await recorded()).toMatchObject({
      incomplete: 'copy-unconfirmed',
      noteNotCarried: true,
    });
    expect(purges.mock.calls).toEqual([['files/a.txt'], [place]]);
  });

  it('says nothing of a note after such a copy when there is none', async () => {
    const answer = await runTo({ put: down as unknown as R2Bucket['put'] });
    expect(answer.error).toMatch(/before you repeat the \w+\.$/);
    expect(await recorded()).not.toHaveProperty('noteNotCarried');
  });

  it('says so when the last read of the note failed, with an edit it did not carry', async () => {
    await oldNote('a.txt', 'first');
    let gone = false;
    const DB = new Proxy(env.DB, {
      get(db, property) {
        if (property === 'prepare') {
          return (query: string) => {
            if (gone && /^select .*file_comments/i.test(query)) throw new Error('D1_ERROR: down');
            return db.prepare(query);
          };
        }
        const value: unknown = Reflect.get(db, property);
        return typeof value === 'function' ? value.bind(db) : value;
      },
    });
    const answer = await run(
      afterDelete(async () => {
        await env.DB.exec("UPDATE file_comments SET comment = 'second' WHERE key = 'a.txt'");
        gone = true;
      }),
      DB,
    );
    expect(answer.status).toBe(200);
    expect(answer.data?.noteWarning).toContain('check the note of the new file');
    expect(await notes()).toEqual({ 'files/a.txt': 'second', [place]: 'first' });
  });

  it('names a note that may show on another file when nothing is certain', async () => {
    await oldNote('a.txt', 'mine');
    const answer = await run({
      delete: (async () => {
        await target.put('b.txt', 'another file');
        return down();
      }) as R2Bucket['delete'],
    });
    expect(answer.error).toContain(
      'The new place may show the note of the original, also on another',
    );
  });

  it('is held by the runtime from before its copy until its audit row is written', async () => {
    const held: Promise<unknown>[] = [];
    let heldAtCopy = 0;
    const bucket = bucketWith(
      {
        put: (async (...args: Parameters<R2Bucket['put']>) => {
          heldAtCopy = held.length;
          return target.put(...args);
        }) as R2Bucket['put'],
      },
      target,
    );
    // The answer is never waited for, as when the caller has gone away
    void worker.fetch(
      new Request(`https://bifrost.example.com/api/storage/files/${path}`, {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-api-key-12345', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      {
        ...env,
        ADMIN_API_DOMAIN: 'bifrost.example.com',
        [write === 'move' ? 'ASSETS_BUCKET' : 'FILES_BUCKET']: bucket,
      } as unknown as Bindings,
      {
        waitUntil: (task: Promise<unknown>) => void held.push(task),
        passThroughOnException: () => {},
        props: {},
      } as unknown as ExecutionContext,
    );
    await vi.waitFor(() => expect(heldAtCopy).toBe(1));
    await held[0];
    // What the move itself handed over: its audit row, one purge of both places, and the look for
    // pictures of the file where they do not fit its copy
    await Promise.all(held);
    expect(held).toHaveLength(write === 'move' ? 4 : 3);
    expect(await recorded()).not.toBeNull();
  });

  it('purges both places, also when the original stays', async () => {
    await run({ delete: down as unknown as R2Bucket['delete'] });
    expect(purges.mock.calls).toEqual([['files/a.txt'], [place]]);
  });
});

describe('the note of a file that is renamed or moved', () => {
  it('that cannot be read stops a rename, a move and an edit of the note', async () => {
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'precious');
    const bindings = { DB: notesUnreadable };
    for (const { path, body } of copies) {
      expect(
        await call(path, { method: 'POST', body: JSON.stringify(body) }, bindings),
      ).toMatchObject({ status: 503, code: 'STORE_NOTE_UNREADABLE' });
    }
    expect(await call('comment/a.txt', putJson({ comment: 'instead' }), bindings)).toMatchObject({
      status: 503,
      code: 'STORE_NOTE_UNREADABLE',
    });
    expect(await notes()).toEqual({ 'files/a.txt': 'precious' });
    expect(await textAt('a.txt')).toBe('one');
    expect(await textAt('b.txt')).toBeNull();
    // A delete goes on: the file is what the caller wants gone
    expect((await call('objects/a.txt', { method: 'DELETE' }, bindings)).status).toBe(200);
  });

  it('follows a rename and a move, and stays with an original that stays', async () => {
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'mine');
    await oldNote('b.txt', 'a leftover');
    await call('rename', { method: 'POST', body: JSON.stringify(copies[0].body) });
    expect(await notes()).toEqual({ 'files/b.txt': 'mine' });

    await env.DB.exec('DELETE FROM file_comments');
    await env.ASSETS_BUCKET.delete('b.txt');
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'mine');
    const stuck = bucketWith({
      delete: (async () => {
        throw new Error('down');
      }) as R2Bucket['delete'],
    });
    await call(
      'move',
      { method: 'POST', body: JSON.stringify(copies[1].body) },
      { FILES_BUCKET: stuck },
    );
    expect(await notes()).toEqual({ 'assets/b.txt': 'mine', 'files/a.txt': 'mine' });
  });
});
