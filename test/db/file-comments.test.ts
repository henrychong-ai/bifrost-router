import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  copyFileComment,
  deleteFileCommentAsRead,
  type FileCommentRecord,
  getFileComment,
  getFileCommentOrUnreadable,
  listFileComments,
  restoreFileComment,
  sameNote,
  setFileComment,
} from '../../src/db/file-comments';

/**
 * Create the file_comments table (mirrors drizzle/0008_file_comments.sql).
 */
async function createTable(db: D1Database) {
  await db
    .prepare(`
    CREATE TABLE IF NOT EXISTS file_comments (
      bucket TEXT NOT NULL,
      key TEXT NOT NULL,
      comment TEXT NOT NULL,
      updated_by TEXT,
      updated_at INTEGER DEFAULT (unixepoch()) NOT NULL,
      PRIMARY KEY (bucket, key)
    )
  `)
    .run();
}

async function clearTable(db: D1Database) {
  await db.prepare('DELETE FROM file_comments').run();
}

/** A note last edited at `updatedAt` (seconds since the epoch). */
async function note(key: string, comment: string, updatedAt: number, bucket = 'files') {
  await env.DB.prepare(
    'INSERT INTO file_comments (bucket, key, comment, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(bucket, key, comment, 'u', updatedAt)
    .run();
}
const noteAt = async (key: string, bucket = 'files') =>
  (await getFileComment(env.DB, bucket, key))?.comment ?? null;
/** A database whose every statement fails. */
const down = {
  prepare: () => {
    throw new Error('D1_ERROR: no such table');
  },
} as unknown as D1Database;

const read = (key: string, bucket = 'files') => getFileComment(env.DB, bucket, key);
/** Save the note of a file, over the one read now or the one named. */
const save = async (
  key: string,
  comment: string | null,
  options: { bucket?: string; updatedBy?: string; over?: FileCommentRecord | null } = {},
) => {
  const { bucket = 'files', updatedBy } = options;
  return setFileComment(env.DB, {
    bucket,
    key,
    comment,
    ...(updatedBy !== undefined && { updatedBy }),
    read: options.over === undefined ? await read(key, bucket) : options.over,
  });
};
/** Save `text` over what is there, and answer what the write stored. */
const written = async (text: string | null) => {
  const saved = await save('a.pdf', text, { updatedBy: 'me' });
  if (saved === 'changed') throw new Error('not saved');
  return saved.stored;
};

describe('file-comments helper', () => {
  beforeAll(async () => {
    await createTable(env.DB);
  });

  beforeEach(async () => {
    await clearTable(env.DB);
  });

  describe('setFileComment + getFileComment', () => {
    it('stores a trimmed note with its author, and reads it back', async () => {
      const saved = await save('a.pdf', '  hello note  ', { updatedBy: 'someone' });
      const got = await read('a.pdf');
      expect(saved).toEqual({ stored: got });
      expect(got).toMatchObject({ comment: 'hello note', updatedBy: 'someone' });
      expect(got?.updatedAt).toBeGreaterThan(0);
    });

    it('changes the note that was read, author and time included', async () => {
      await note('a.pdf', 'first', 50);
      const saved = await save('a.pdf', 'second', { updatedBy: 'b' });
      const got = await read('a.pdf');
      expect(saved).toEqual({ stored: got });
      expect(got).toMatchObject({ comment: 'second', updatedBy: 'b' });
      expect(got?.updatedAt).toBeGreaterThan(50);
      expect((await listFileComments(env.DB, 'files', ['a.pdf']))?.size).toBe(1);
    });

    it.each(['   ', null])('clears the note for %j, and is content with none', async empty => {
      await note('a.pdf', 'x', 50);
      expect(await save('a.pdf', empty)).toEqual({ stored: null });
      expect(await noteAt('a.pdf')).toBeNull();
      expect(await save('a.pdf', empty)).toEqual({ stored: null });
    });

    it.each(['mine', null])('never touches another note than the one read, for %j', async text => {
      await note('a.pdf', 'seen', 50);
      const seen = await read('a.pdf');
      await save('a.pdf', 'written since');
      expect(await save('a.pdf', text, { over: seen })).toBe('changed');
      expect(await noteAt('a.pdf')).toBe('written since');
    });

    it('never touches a note that appeared where there was none, nor brings back a cleared one', async () => {
      await note('a.pdf', 'written since', 50);
      expect(await save('a.pdf', 'mine', { over: null })).toBe('changed');
      expect(await noteAt('a.pdf')).toBe('written since');

      const seen = await read('a.pdf');
      await save('a.pdf', null);
      expect(await save('a.pdf', 'mine', { over: seen })).toBe('changed');
      expect(await noteAt('a.pdf')).toBeNull();
    });

    it.each([
      ['author', { updatedBy: 'somebody else' }],
      ['time', { updatedAt: 49 }],
    ])('tells two notes with one text apart by their %s', async (_what, other) => {
      await note('a.pdf', 'same text', 50);
      const seen = { comment: 'same text', updatedBy: 'u', updatedAt: 50, ...other };
      expect(await save('a.pdf', 'mine', { over: seen })).toBe('changed');
    });

    it('returns null for a key with no comment', async () => {
      expect(await getFileComment(env.DB, 'files', 'missing.pdf')).toBeNull();
    });
  });

  describe('listFileComments', () => {
    it('returns an empty map for an empty key list (no query)', async () => {
      const map = await listFileComments(env.DB, 'files', []);
      expect(map?.size).toBe(0);
    });

    it('batch-fetches only matching keys within the bucket', async () => {
      await note('a.pdf', 'A', 50);
      await note('b.pdf', 'B', 50);
      await note('a.pdf', 'OTHER', 50, 'assets');

      const map = await listFileComments(env.DB, 'files', ['a.pdf', 'b.pdf', 'c.pdf']);
      expect(map?.size).toBe(2);
      expect(map?.get('a.pdf')?.comment).toBe('A');
      expect(map?.get('b.pdf')?.comment).toBe('B');
      expect(map?.has('c.pdf')).toBe(false);
      // Same key in a different bucket is not returned.
      expect(map?.get('a.pdf')?.comment).not.toBe('OTHER');
    });
  });

  describe('a database that does not answer', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('a note that cannot be read is refused, never read as none', async () => {
      await expect(getFileComment(down, 'files', 'a.pdf')).rejects.toMatchObject({
        status: 503,
        code: 'STORE_NOTE_UNREADABLE',
      });
      expect(await getFileCommentOrUnreadable(down, 'files', 'a.pdf')).toBe('unreadable');
      expect(await listFileComments(down, 'files', ['a.pdf'])).toBeNull();
    });
  });

  describe('deleteFileCommentAsRead', () => {
    it('removes the note that was read, and only while it still says the same', async () => {
      await note('a.pdf', 'x', 99);
      const seen = await read('a.pdf');
      await save('a.pdf', 'of a new file');
      expect(await deleteFileCommentAsRead(env.DB, 'files', 'a.pdf', seen)).toBe('other');
      expect(await noteAt('a.pdf')).toBe('of a new file');
      expect(await deleteFileCommentAsRead(env.DB, 'files', 'a.pdf', await read('a.pdf'))).toBe(
        'removed',
      );
      expect(await noteAt('a.pdf')).toBeNull();
    });

    it('matches a note without an author, and does nothing when none was read', async () => {
      await save('a.pdf', 'x');
      await deleteFileCommentAsRead(env.DB, 'files', 'a.pdf', null);
      expect(await noteAt('a.pdf')).toBe('x');
      const seen = await read('a.pdf');
      expect(seen?.updatedBy).toBeNull();
      await deleteFileCommentAsRead(env.DB, 'files', 'a.pdf', seen);
      expect(await noteAt('a.pdf')).toBeNull();
    });
  });

  describe('copyFileComment', () => {
    const to = { bucket: 'files', key: 'dst.pdf' };
    const mine = { comment: 'mine', updatedBy: 'u', updatedAt: 50 };

    it('gives the copy the note, over the leftover only', async () => {
      await note('dst.pdf', 'leftover', 60);
      expect(await copyFileComment(env.DB, to, mine, await read('dst.pdf'))).toBe(true);
      expect(await read('dst.pdf')).toEqual(mine);
      expect(await copyFileComment(env.DB, to, { ...mine, comment: 'x' }, null)).toBe(false);
      expect(await noteAt('dst.pdf')).toBe('mine');
    });

    it('clears the leftover of a file without a note, and asks nothing without either', async () => {
      await note('dst.pdf', 'leftover', 60);
      expect(await copyFileComment(env.DB, to, null, await read('dst.pdf'))).toBe(true);
      expect(await noteAt('dst.pdf')).toBeNull();
      expect(await copyFileComment(down, to, null, null)).toBe(true);
    });
  });

  describe('restoreFileComment', () => {
    const place = { bucket: 'files', key: 'a.pdf' };
    const first = { comment: 'first', updatedBy: 'u', updatedAt: 50 };
    it.each([
      ['a change', 'mine', first],
      ['a clearing', null, first],
      ['a first note', 'mine', null],
    ])('undoes %s, author and time included', async (_what, text, before) => {
      if (before) await note('a.pdf', before.comment, before.updatedAt);
      const stored = await written(text);
      expect(await restoreFileComment(env.DB, place, stored, before)).toBe('restored');
      expect(await read('a.pdf')).toEqual(before);
    });

    it.each([
      ['a change', 'mine', first],
      ['a clearing', null, first],
      ['a first note', 'mine', null],
    ])('never touches what was written after %s', async (_what, text, before) => {
      if (before) await note('a.pdf', before.comment, before.updatedAt);
      const stored = await written(text);
      await save('a.pdf', 'theirs');
      expect(await restoreFileComment(env.DB, place, stored, before)).toBe('other');
      expect(await noteAt('a.pdf')).toBe('theirs');
    });

    it('has nothing to do when nothing was written, and says when the database fails', async () => {
      expect(await restoreFileComment(down, place, null, null)).toBe('restored');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await restoreFileComment(down, place, first, null)).toBe('failed');
    });
  });

  it('tells two notes apart by text, author and time, and none from one', () => {
    const one = { comment: 'x', updatedBy: 'u', updatedAt: 1 };
    expect(sameNote(one, { ...one })).toBe(true);
    expect(sameNote(null, null)).toBe(true);
    for (const other of [
      null,
      { ...one, comment: 'y' },
      { ...one, updatedBy: null },
      { ...one, updatedAt: 2 },
    ]) {
      expect(sameNote(one, other)).toBe(false);
      expect(sameNote(other, one)).toBe(false);
    }
  });

  it('says that the note is not there when the database fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const place = { bucket: 'files', key: 'a.pdf' };
    const seen = { comment: 'x', updatedBy: null, updatedAt: 1 };
    expect(await deleteFileCommentAsRead(down, 'files', 'a.pdf', seen)).toBe('failed');
    expect(await copyFileComment(down, place, seen, null)).toBe(false);
  });
});
