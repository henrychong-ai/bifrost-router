/**
 * An upload, a details update and a delete meet only the object they were meant
 * for, and its note only. Another writer's step runs inside one storage or
 * database call of the first, so each race happens on every run.
 */
import { env } from 'cloudflare:test';
import type { R2ObjectInfo } from '@bifrost/shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from '../../src/types';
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
  notes,
  notesUnreadable,
  oldNote,
  putJson,
  recorded,
  replace,
  textAt,
  uploadOf,
  versionOf,
} from './storage-harness';

const purges = vi.hoisted(() => vi.fn<(place: string) => void>());
vi.mock('../../src/utils/cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  purgeR2CacheForObject: async (_routes: unknown, bucket: string, key: string) =>
    purges(`${bucket}/${key}`),
}));

/** One part of a hand-written multipart form, with no type of its own. */
const part = (name: string, value: string, file = '') =>
  `--edge\r\nContent-Disposition: form-data; name="${name}"${file}\r\n\r\n${value}\r\n`;

/** Save the type of `a.txt`, or delete it, for one version of it. */
const save = (expectedVersion: string) =>
  call('metadata/a.txt', putJson({ contentType: 'text/plain', expectedVersion }));
const remove = (version: string, bindings?: Partial<Bindings>) =>
  call(`objects/a.txt?expectedVersion=${version}`, { method: 'DELETE' }, bindings);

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

describe('the version of an object', () => {
  it('is in the listing, the details and the answers of writes, and changes with each', async () => {
    const stored = await call('upload', uploadOf('a.txt', 'one'));
    expect(stored.data?.version).toBe(await versionOf('a.txt'));
    expect((await call('meta/a.txt')).data?.version).toBe(stored.data?.version);
    const listed = (await call('objects')) as unknown as { data: { objects: R2ObjectInfo[] } };
    expect(listed.data.objects[0]?.version).toBe(stored.data?.version);

    const saved = await call('metadata/a.txt', putJson({ cacheControl: 'no-cache' }));
    expect(saved.data?.version).toBe(await versionOf('a.txt'));
    expect(saved.data?.version).not.toBe(stored.data?.version);
  });
});

describe('replacing a file', () => {
  it('stores nothing over a version other than the one named', async () => {
    await files.put('a.txt', 'one');
    const seen = await versionOf('a.txt');
    await files.put('a.txt', 'a newer one');

    expect(await call('upload', replace('a.txt', 'mine', { expectedVersion: seen }))).toMatchObject(
      changed,
    );
    expect(await textAt('a.txt')).toBe('a newer one');

    const current = await versionOf('a.txt');
    expect(
      (await call('upload', replace('a.txt', 'mine', { expectedVersion: current }))).status,
    ).toBe(201);
    expect(await textAt('a.txt')).toBe('mine');
  });

  it('creates nothing when the named version is gone', async () => {
    expect(
      await call('upload', replace('gone.txt', 'mine', { expectedVersion: 'v1' })),
    ).toMatchObject(changed);
    expect(await textAt('gone.txt')).toBeNull();
  });

  it('looks again after the route scan, also for the same bytes with other settings', async () => {
    await files.put('a.txt', 'one');
    let heads = 0;
    const racing = bucketWith({
      head: async key => {
        const found = await files.head(key);
        heads += 1;
        if (heads === 1) {
          await files.put('a.txt', 'one', { httpMetadata: { cacheControl: 'just saved' } });
        }
        return found;
      },
    });
    expect(await call('upload', replace('a.txt', 'mine'), { FILES_BUCKET: racing })).toMatchObject(
      changed,
    );
    expect((await files.head('a.txt'))?.httpMetadata?.cacheControl).toBe('just saved');
  });

  it('takes the key of a named version as it is, never the normalised one', async () => {
    await files.put('report.txt', 'another file');
    const seen = await versionOf('report.txt');
    const sanitize = { R2_KEY_NORMALIZE: 'sanitize' };
    expect(
      await call('upload', replace('Report.txt', 'mine', { expectedVersion: seen }), sanitize),
    ).toMatchObject(changed);
    expect(await textAt('report.txt')).toBe('another file');
  });

  it('creates no second key when the file under the raw name goes meanwhile', async () => {
    await files.put('Report.txt', 'one');
    const racing = bucketWith({
      head: async key => {
        const found = await files.head(key);
        await files.delete('Report.txt');
        return found;
      },
    });
    expect(
      await call('upload', replace('Report.txt', 'mine'), {
        FILES_BUCKET: racing,
        R2_KEY_NORMALIZE: 'sanitize',
      }),
    ).toMatchObject(changed);
    expect((await files.list()).objects).toEqual([]);
  });

  it('refuses expectedVersion sent twice', async () => {
    await files.put('a.txt', 'one');
    const init = replace('a.txt', 'mine', { expectedVersion: await versionOf('a.txt') });
    (init.body as FormData).append('expectedVersion', 'another');
    expect((await call('upload', init)).status).toBe(400);
    expect(await textAt('a.txt')).toBe('one');
  });

  it('refuses expectedVersion without overwrite', async () => {
    const answer = await call('upload', uploadOf('a.txt', 'x', { expectedVersion: 'v1' }));
    expect(answer.status).toBe(400);
    expect(await textAt('a.txt')).toBeNull();
  });

  it.each([
    ['replaced', () => files.put('a.txt', 'a newer one'), 'a newer one'],
    ['deleted', () => files.delete('a.txt'), null],
  ])('without a version, keeps what was %s while it ran', async (_what, other, left) => {
    await files.put('a.txt', 'one');
    let heads = 0;
    const racing = bucketWith({
      head: async key => {
        const found = await files.head(key);
        // After the last read, so only the condition of the put is left
        heads += 1;
        if (heads === 2) await other();
        return found;
      },
    });
    expect(await call('upload', replace('a.txt', 'mine'), { FILES_BUCKET: racing })).toMatchObject(
      changed,
    );
    expect(await textAt('a.txt')).toBe(left);
  });

  it('keeps Cache-Control and Content-Disposition, and the type when none is sent', async () => {
    const stored = {
      contentType: 'text/css',
      cacheControl: 'max-age=5',
      contentDisposition: 'inline; filename="a.css"',
    };
    await files.put('a.css', 'one', {
      httpMetadata: { ...stored, contentEncoding: 'gzip' },
      customMetadata: { of: 'the old bytes' },
    });
    await call('upload', replace('a.css', 'two', { type: 'text/css' }));
    const now = await files.head('a.css');
    expect(now?.httpMetadata).toMatchObject(stored);
    expect(now?.httpMetadata?.contentEncoding).toBeUndefined();
    expect(now?.customMetadata).toEqual({});

    // A part that names no type, as curl or a script may send one: a form built
    // here would name application/octet-stream
    const untyped = await call('upload', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data; boundary=edge' },
      body: new TextEncoder().encode(
        `${part('key', 'a.css')}${part('overwrite', 'true')}${part('file', 'three', '; filename="a.css"')}--edge--\r\n`,
      ),
    });
    expect(untyped.status).toBe(201);
    expect(await textAt('a.css')).toBe('three');
    expect((await files.head('a.css'))?.httpMetadata?.contentType).toBe('text/css');

    await call('upload', replace('a.css', 'four', { type: 'text/plain' }));
    expect((await files.head('a.css'))?.httpMetadata?.contentType).toBe('text/plain');
  });
});

describe('saving file details', () => {
  it.each([
    ['replaced', () => files.put('a.txt', 'a newer one'), 'a newer one'],
    ['deleted', () => files.delete('a.txt'), null],
  ])('never writes old bytes over a file %s meanwhile', async (_what, other, left) => {
    await files.put('a.txt', 'one');
    const racing = bucketWith({
      get: (async (key: string) => {
        const read = await files.get(key);
        await other();
        return read;
      }) as R2Bucket['get'],
    });
    expect(
      await call('metadata/a.txt', putJson({ contentType: 'text/plain' }), {
        FILES_BUCKET: racing,
      }),
    ).toMatchObject(changed);
    expect(await textAt('a.txt')).toBe(left);
  });

  it('changes only the version named', async () => {
    await files.put('a.txt', 'one');
    const seen = await versionOf('a.txt');
    await files.put('a.txt', 'one');
    expect(await save(seen)).toMatchObject(changed);
    expect((await files.head('a.txt'))?.httpMetadata?.contentType).toBeUndefined();
    expect((await save(await versionOf('a.txt'))).status).toBe(200);
    expect(await textAt('a.txt')).toBe('one');
  });

  it('writes nothing when no field is sent', async () => {
    await files.put('a.txt', 'one');
    const before = await versionOf('a.txt');
    const answer = await call('metadata/a.txt', putJson({}));
    expect(answer).toMatchObject({ status: 200, data: { key: 'a.txt', version: before } });
    expect(await versionOf('a.txt')).toBe(before);
  });
});

describe('deleting a file', () => {
  it('deletes only the version named', async () => {
    await files.put('a.txt', 'one');
    const seen = await versionOf('a.txt');
    await files.put('a.txt', 'a newer one');
    expect(await remove(seen)).toMatchObject(changed);
    expect(await textAt('a.txt')).toBe('a newer one');
    expect((await remove(await versionOf('a.txt'))).status).toBe(200);
    expect(await textAt('a.txt')).toBeNull();
    // Gone is changed too, for a caller that named a version
    expect(await remove(seen)).toMatchObject(changed);
  });

  it.each([
    ['that names a version', true],
    ['that names none', false],
  ])('looks again after the route scan, for a call %s', async (_which, named) => {
    await files.put('a.txt', 'one');
    const seen = await versionOf('a.txt');
    let heads = 0;
    const racing = bucketWith({
      head: async key => {
        const found = await files.head(key);
        heads += 1;
        if (heads === 1) await files.put('a.txt', 'a newer one');
        return found;
      },
    });
    const query = named ? `?expectedVersion=${seen}` : '';
    expect(
      await call(`objects/a.txt${query}`, { method: 'DELETE' }, { FILES_BUCKET: racing }),
    ).toMatchObject(changed);
    expect(await textAt('a.txt')).toBe('a newer one');
  });

  it('refuses two versions, and deletes as before without one', async () => {
    await files.put('a.txt', 'one');
    expect((await remove('v1&expectedVersion=v2')).status).toBe(400);
    expect(await textAt('a.txt')).toBe('one');
    expect((await call('objects/a.txt', { method: 'DELETE' })).status).toBe(200);
    expect(await textAt('a.txt')).toBeNull();
  });
});

describe('the note of a file', () => {
  it('of a deleted file never appears on a new file at its key', async () => {
    await oldNote('a.txt', 'of a file deleted outside this API');
    await call('upload', uploadOf('a.txt', 'one'));
    expect((await call('meta/a.txt')).data?.comment).toBeUndefined();
    expect(await notes()).toEqual({});
  });

  it('stays with a replaced file, and is set by an upload that sends one', async () => {
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'kept');
    await call('upload', replace('a.txt', 'two'));
    expect(await notes()).toEqual({ 'files/a.txt': 'kept' });
    await call('upload', uploadOf('b.txt', 'one', { comments: 'sent' }));
    expect(await notes()).toEqual({ 'files/a.txt': 'kept', 'files/b.txt': 'sent' });
  });

  it('goes with a deleted file, but never the note of a new file there', async () => {
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'of the first file');
    const racing = bucketWith({
      delete: (async (key: string) => {
        await files.delete(key);
        // Another writer stores a new file and its note at once
        await files.put('a.txt', 'a new file');
        await env.DB.exec('DELETE FROM file_comments');
        await oldNote('a.txt', 'of the new file');
      }) as R2Bucket['delete'],
    });
    expect(
      (await call('objects/a.txt', { method: 'DELETE' }, { FILES_BUCKET: racing })).status,
    ).toBe(200);
    expect(await notes()).toEqual({ 'files/a.txt': 'of the new file' });

    expect((await call('objects/a.txt', { method: 'DELETE' })).status).toBe(200);
    expect(await notes()).toEqual({});
  });
});

describe('stored header values', () => {
  it.each([
    ['contentType', 'x'.repeat(257)],
    ['cacheControl', 'x'.repeat(257)],
    ['contentDisposition', 'x'.repeat(1025)],
    ['cacheControl', 'no-cache\r\nX-Other: 1'],
    ['contentDisposition', 'inline\u0085'],
  ])('refuses a new %s that is too long or holds a control character', async (name, value) => {
    await files.put('a.txt', 'one');
    const before = await versionOf('a.txt');
    const answer = await call('metadata/a.txt', putJson({ [name]: value }));
    expect(answer.status).toBe(400);
    expect(answer.error).toMatch(new RegExp(`^${name} must be at most \\d+ characters`));
    expect(await versionOf('a.txt')).toBe(before);
  });

  it('takes back a value that is already stored, whatever it is', async () => {
    const cacheControl = 'x'.repeat(300);
    await files.put('a.txt', 'one', { httpMetadata: { cacheControl } });
    const answer = await call('metadata/a.txt', putJson({ cacheControl, contentType: 'text/css' }));
    expect(answer.data?.httpMetadata).toMatchObject({ cacheControl, contentType: 'text/css' });
  });

  it('an upload may set the two settings, clear them, and send each only once', async () => {
    await call('upload', uploadOf('a.txt', 'one', { cacheControl: 'no-cache' }));
    expect((await files.head('a.txt'))?.httpMetadata?.cacheControl).toBe('no-cache');
    await call(
      'upload',
      replace('a.txt', 'two', { cacheControl: '', contentDisposition: 'inline' }),
    );
    const now = (await files.head('a.txt'))?.httpMetadata;
    expect([now?.cacheControl, now?.contentDisposition]).toEqual([undefined, 'inline']);

    const twice = replace('a.txt', 'three', { cacheControl: 'a' });
    (twice.body as FormData).append('cacheControl', 'b');
    expect((await call('upload', twice)).status).toBe(400);
    expect((await call('upload', replace('a.txt', 'three', { cacheControl: 'a\nb' }))).status).toBe(
      400,
    );
    expect(await textAt('a.txt')).toBe('two');
  });
});

describe('an upload beside another writer', () => {
  it('never clears the note that a rename brought to the key meanwhile', async () => {
    await files.put('c.txt', 'c');
    await oldNote('c.txt', 'about c');
    // The upload of a.txt is stored; before its answer, a.txt goes and c.txt takes its place
    await oldNote('a.txt', 'a leftover');
    const racing = beforeNote(/^DELETE/, async () => {
      await call('objects/a.txt', { method: 'DELETE' });
      await call('rename', {
        method: 'POST',
        body: JSON.stringify({ oldKey: 'c.txt', newKey: 'a.txt' }),
      });
    });
    expect((await call('upload', uploadOf('a.txt', 'one'), { DB: racing })).status).toBe(201);
    expect(await textAt('a.txt')).toBe('c');
    expect(await notes()).toEqual({ 'files/a.txt': 'about c' });
  });

  it('says that its note was not saved, with its text, and keeps the file', async () => {
    const answer = await call('upload', uploadOf('a.txt', 'one', { comments: 'typed' }), {
      DB: beforeNote(/^INSERT/, down),
    });
    expect(answer.status).toBe(201);
    expect(answer.data?.noteWarning).toBe(
      'The file was stored, but whether its note was saved is not known: check it. The note was: "typed"',
    );
    expect(await recorded()).toMatchObject({ noteNotSaved: true, comment: null });
    expect(await textAt('a.txt')).toBe('one');
  });

  it.each([
    [
      'deleted',
      async () => files.delete('a.txt'),
      'The file was stored, but it may have been changed, renamed or deleted since: look where its note is.',
    ],
    [
      'replaced',
      async () => files.put('a.txt', 'another file'),
      'The file was stored, but its note was not saved.',
    ],
  ])('takes its note back when the file is %s before it is written', async (_how, act, said) => {
    const answer = await call('upload', uploadOf('a.txt', 'one', { comments: 'typed' }), {
      DB: beforeNote(/^INSERT/, act),
    });
    expect(answer.status).toBe(201);
    expect(answer.data?.noteWarning).toBe(`${said} The note was: "typed"`);
    expect(await notes()).toEqual({});
  });

  it('gives a replaced file its earlier note back when it is replaced again', async () => {
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'first');
    const answer = await call('upload', replace('a.txt', 'two', { comments: 'mine' }), {
      DB: beforeNote(/^UPDATE/, async () => files.put('a.txt', 'three')),
    });
    expect(answer.data?.noteWarning).toContain('its note was not saved. The note was: "mine"');
    expect(await notes()).toEqual({ 'files/a.txt': 'first' });
  });

  it('says that an earlier note may show when the key could not be looked at', async () => {
    await oldNote('a.txt', 'a leftover');
    const answer = await call('upload', uploadOf('a.txt', 'one'), {
      DB: notesUnreadable,
    });
    expect(answer.status).toBe(201);
    expect(answer.data?.noteWarning).toContain('may show the note of an earlier file');
  });

  it('says that its note may be elsewhere when it cannot be taken back', async () => {
    const answer = await call('upload', uploadOf('a.txt', 'one', { comments: 'typed' }), {
      DB: failingNote(
        /^DELETE/,
        beforeNote(/^INSERT/, async () => files.delete('a.txt')),
      ),
    });
    expect(answer.data?.noteWarning).toContain('look where its note is');
    expect(await recorded()).toMatchObject({ noteNotSaved: true, comment: 'typed' });
  });

  it('is content when its note was written and only the answer was lost', async () => {
    const answer = await call('upload', uploadOf('a.txt', 'one', { comments: 'typed' }), {
      DB: answerLost(/^INSERT/),
    });
    expect(answer.data).not.toHaveProperty('noteWarning');
    expect(await notes()).toEqual({ 'files/a.txt': 'typed' });
  });

  it('does not write its note over one saved meanwhile', async () => {
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'first');
    const answer = await call('upload', replace('a.txt', 'two', { comments: 'mine' }), {
      DB: beforeNote(/^UPDATE/, () => editNote('a.txt', 'theirs')),
    });
    expect(answer.data?.noteWarning).toContain('The note was: "mine"');
    expect(await notes()).toEqual({ 'files/a.txt': 'theirs' });
  });

  it('says that an earlier note may show when it could not be cleared', async () => {
    await oldNote('a.txt', 'a leftover');
    const answer = await call('upload', uploadOf('a.txt', 'one'), {
      DB: beforeNote(/^DELETE/, down),
    });
    expect(answer.status).toBe(201);
    expect(answer.data?.noteWarning).toContain('may show the note of an earlier file');
  });

  it('answers without a warning when there is none', async () => {
    const answer = await call('upload', uploadOf('a.txt', 'one', { comments: 'mine' }));
    expect(answer.data).not.toHaveProperty('noteWarning');
  });
});

describe('a write that storage reports as failed', () => {
  beforeEach(async () => {
    await files.put('a.txt', 'one');
    await oldNote('a.txt', 'mine');
  });
  const unconfirmed = { status: 500, code: 'STORE_WRITE_UNCONFIRMED' };

  it('is a delete when the file is gone', async () => {
    const answer = await call(
      'objects/a.txt',
      { method: 'DELETE' },
      {
        FILES_BUCKET: bucketWith({
          delete: (async (key: string) => {
            await files.delete(key);
            return down();
          }) as R2Bucket['delete'],
        }),
      },
    );
    expect(answer.status).toBe(200);
    expect(await notes()).toEqual({});
    expect(await recorded()).not.toHaveProperty('unconfirmed');
    expect(purges).toHaveBeenCalledOnce();
  });

  it.each([
    ['delete', 'objects/a.txt', { method: 'DELETE' } as RequestInit, { delete: down }],
    ['upload', 'upload', () => replace('a.txt', 'two'), { put: down }],
    ['details update', 'metadata/a.txt', putJson({ cacheControl: 'no-cache' }), { put: down }],
  ])('is a %s without a known outcome otherwise', async (what, path, init, methods) => {
    const answer = await call(path, typeof init === 'function' ? init() : init, {
      FILES_BUCKET: bucketWith(methods as unknown as Partial<R2Bucket>),
    });
    expect(answer).toMatchObject(unconfirmed);
    expect(answer.error).toBe(
      `Storage reported a failure for the ${what} of a.txt, but it may have been carried out. Look at what is stored there before you repeat it.`,
    );
    expect(await notes()).toEqual({ 'files/a.txt': 'mine' });
    expect(await recorded()).toMatchObject({ unconfirmed: true });
    expect(purges).toHaveBeenCalledOnce();
  });

  it('says what that means for a note: one sent with a new file, and one of an earlier file', async () => {
    const lost = { FILES_BUCKET: bucketWith({ put: down as unknown as R2Bucket['put'] }) };
    await oldNote('new.txt', 'a leftover');
    const sent = await call('upload', uploadOf('new.txt', 'two', { comments: 'typed' }), lost);
    expect(sent.error).toMatch(
      /before you repeat it\. Its note was not saved\. The note was: "typed" If the file is there, it may show the note of an earlier file: check it\.$/,
    );
    const plain = await call('upload', uploadOf('other.txt', 'two'), lost);
    expect(plain.error).toMatch(/before you repeat it\.$/);
  });

  it('purges a new key too', async () => {
    await call('upload', uploadOf('new.txt', 'two'), {
      FILES_BUCKET: bucketWith({ put: down as unknown as R2Bucket['put'] }),
    });
    expect(purges).toHaveBeenCalledOnce();
  });
});

describe('a key with a line or paragraph separator', () => {
  it.each(['\u2028', '\u2029'])('%j can be read, changed and deleted', async separator => {
    const key = `docs/a${separator}b.txt`;
    const path = `docs/a${encodeURIComponent(separator)}b.txt`;
    await files.put(key, 'one');
    expect((await call(`meta/${path}`)).data?.key).toBe(key);
    expect((await call(`metadata/${path}`, putJson({ cacheControl: 'no-cache' }))).status).toBe(
      200,
    );
    expect((await editNote(path, 'a note')).status).toBe(200);
    expect((await call(`objects/${path}`, { method: 'DELETE' })).status).toBe(200);
    expect(await files.head(key)).toBeNull();
  });
});
