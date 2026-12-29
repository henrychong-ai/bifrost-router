/**
 * The pictures the dashboard makes of a file: how one is stored, and how it goes with its
 * file, which is deleted, replaced by other bytes, or moved away, above all to a bucket
 * without a public address. Through the real storage routes; nothing about it can fail
 * the write itself, and no link is ever written.
 */
import { env } from 'cloudflare:test';
import {
  AUTOMATIC_PICTURE_DOMAINS,
  automaticPictureKey,
  PREVIEW_IMAGE_MAX_BYTES,
} from '@bifrost/shared';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminRoutes } from '../../src/routes/admin';
import {
  IN_DOUBT_PAUSE_MS,
  type PictureLeft,
  REMOVAL_RETRIES_MS,
} from '../../src/routes/automatic-pictures';
import type { AppEnv } from '../../src/types';
import { CLOUDFLARE_ZONE_IDS } from '../../src/types';
import {
  clearAllRoutes,
  clearR2,
  createAuditLogsTable,
  createSettlingExecutionContext,
  seedRoute,
} from '../helpers';
import { useAutomaticPictures, usePreviewBuckets } from '../link-preview-config';

/** What a console spy was given, as text. */
const consoleLines = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map(args => args.map(String).join(' '));

usePreviewBuckets();
const allow = useAutomaticPictures();

const DOMAIN = 'links.example.com';
/** `files-user1` has no custom domain; the test pool does not bind it, so another stands in. */
const PRIVATE = env.FEEDBACK_BUCKET as R2Bucket;
const FILE = 'docs/planted-report.pdf';
const app = new Hono<AppEnv>().route('/api', adminRoutes);

let overrides: Record<string, unknown> = {};
async function call(method: string, path: string, body?: Record<string, unknown> | FormData) {
  const json = body !== undefined && !(body instanceof FormData);
  const { ctx, settled } = createSettlingExecutionContext();
  leftToItself = [];
  const keep = ctx.waitUntil.bind(ctx);
  ctx.waitUntil = work => {
    leftToItself.push(work);
    keep(work);
  };
  const response = await app.fetch(
    new Request(`https://bifrost.example.com/api/storage${path}`, {
      method,
      headers: {
        'X-Admin-Key': 'test-api-key-12345', // gitleaks:allow
        'CF-Connecting-IP': '203.0.113.7',
        ...(json && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: json ? JSON.stringify(body) : (body as FormData) }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com', FILES_USER1_BUCKET: PRIVATE, ...overrides },
    ctx,
  );
  await settled();
  // A plain refusal is text here: the app's error handler is not part of this app
  const text = await response.text();
  lastBody = text.startsWith('{') ? JSON.parse(text) : { error: text };
  return response.status;
}
let lastBody: unknown;
/** What the last request left to `waitUntil`. */
let leftToItself: Promise<unknown>[] = [];
let waited: number[] = [];
const remove = (key = FILE) => call('DELETE', `/files/objects/${encodeURIComponent(key)}`);
const replace = (bytes: string) => {
  const form = new FormData();
  form.append('file', new File([bytes], 'a.pdf', { type: 'application/pdf' }));
  form.append('key', FILE);
  form.append('overwrite', 'true');
  return call('POST', '/files/upload', form);
};
const move = (destinationBucket: string) =>
  call('POST', '/files/move', { key: FILE, destinationBucket, destinationKey: FILE });

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
/** The name of `JPEG` as the picture of a file. */
const nameOf = (etag: string, background = '#FAFAFA', image = JPEG) =>
  automaticPictureKey(etag, background, image.slice().buffer);

/** `bytes` at `key`, and the pictures of it on two backgrounds. */
async function store(key = FILE, bytes = 'report') {
  const etag = (await env.FILES_BUCKET.put(key, bytes))?.etag ?? '';
  const pictures = await Promise.all(
    ['#FAFAFA', '#F4F2ED'].map(background => nameOf(etag, background)),
  );
  for (const picture of pictures) await env.FILES_BUCKET.put(picture, JPEG);
  return pictures;
}
const link = (path: string, target: string, picture: string, change: object = {}) =>
  seedRoute(
    {
      path,
      type: 'r2',
      target,
      previewImageBucket: 'files',
      previewImageKey: picture,
      createdAt: 1,
      updatedAt: 1,
      ...change,
    },
    DOMAIN,
  );
/** What the dashboard is told is left. */
const left = async (): Promise<PictureLeft[]> => {
  expect(await call('GET', '/pictures-left')).toBe(200);
  const { pictures: found } = (lastBody as { data: { pictures: PictureLeft[] } }).data;
  return found.toSorted((a, b) => a.key.localeCompare(b.key));
};
let ownPictures: string[] = [];
const pictures = async () =>
  (await env.FILES_BUCKET.list({ prefix: 'previews/' })).objects.map(({ key }) => key).toSorted();
const removals = async () =>
  (
    await env.DB.prepare(
      "SELECT path, details FROM audit_logs WHERE action = 'r2_delete' ORDER BY id",
    ).all<{ path: string; details: string }>()
  ).results
    .map(row => ({ path: row.path, details: JSON.parse(row.details) as Record<string, unknown> }))
    .filter(row => row.details['automatic'] === true);

/** Purges of a picture's address fail, the given number of times; how many were tried. */
const failPurges = (times: number) => {
  overrides = { CLOUDFLARE_API_TOKEN: 'test-token' };
  const seen = { purges: 0 };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = String(init?.body);
    if (!body.includes('previews/auto/')) return Response.json({ success: true });
    seen.purges += 1;
    return Response.json({ success: seen.purges > times });
  });
  return seen;
};

const failing = (what: 'head' | 'delete', on: R2Bucket, when: () => boolean, applied = false) => {
  const real = on[what].bind(on) as (key: string) => Promise<never>;
  vi.spyOn(on, what as 'head').mockImplementation(async (key: string) => {
    if (key !== FILE || !when()) return real(key);
    if (applied) await real(key);
    throw new Error('R2 is away');
  });
};

const storedOnes = (keys: readonly string[]) =>
  keys.toSorted().map(key => ({ bucket: 'files', key, left: 'stored' }));

/** A file in `files`, and the name its picture has. */
const file = async (bytes = 'report', contentType = 'application/pdf') => {
  const object = await env.FILES_BUCKET.put(FILE, bytes, { httpMetadata: { contentType } });
  return nameOf(object?.etag ?? '');
};

/** Deletes of these keys fail, the given number of times each. */
const failDeletes = (keys: readonly string[], times = Number.POSITIVE_INFINITY) => {
  const real = env.FILES_BUCKET.delete.bind(env.FILES_BUCKET);
  const remaining = new Map(keys.map(key => [key, times]));
  vi.spyOn(env.FILES_BUCKET, 'delete').mockImplementation(async key => {
    const more = remaining.get(String(key)) ?? 0;
    remaining.set(String(key), more - 1);
    if (more > 0) throw new Error(`cannot delete ${String(key)}`);
    await real(key);
  });
};

/** The addresses purged, once the pictures are gone. */
const recordPurges = () => {
  overrides = { CLOUDFLARE_API_TOKEN: 'test-token' };
  const seen: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    seen.push(...(JSON.parse(String(init?.body)) as { files: string[] }).files);
    return Response.json({ success: true });
  });
  return seen;
};

const privately = () => move('files-user1');
const settings = (body: Record<string, unknown>) =>
  call('PUT', `/files/metadata/${encodeURIComponent(FILE)}`, body);
const replaceVersion = (expectedVersion: string) => {
  const form = new FormData();
  form.append('file', new File(['another report'], 'a.pdf', { type: 'application/pdf' }));
  form.append('key', FILE);
  form.append('overwrite', 'true');
  form.append('expectedVersion', expectedVersion);
  return call('POST', '/files/upload', form);
};

/** The next replacement fails, `applied` or not. */
const failPut = (applied: boolean) => {
  const real = env.FILES_BUCKET.put.bind(env.FILES_BUCKET);
  vi.spyOn(env.FILES_BUCKET, 'put').mockImplementationOnce((async (
    ...args: Parameters<R2Bucket['put']>
  ) => {
    if (applied) await real(...args);
    throw new Error('R2 is away');
  }) as unknown as R2Bucket['put']);
};

/** A row of the audit log, as a removal or a delete in Storage writes it. */
const record = (path: string, details: string) =>
  env.DB.prepare(
    "INSERT INTO audit_logs (domain, action, path, details) VALUES ('storage', 'r2_delete', ?1, ?2)",
  )
    .bind(path, details)
    .run();

describe('the automatic pictures of a file that is gone', () => {
  beforeAll(async () => {
    await createAuditLogsTable();
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS file_comments (bucket TEXT NOT NULL, key TEXT NOT NULL,
        comment TEXT NOT NULL, updated_by TEXT, updated_at INTEGER, PRIMARY KEY (bucket, key))`,
    ).run();
  });
  beforeEach(async () => {
    allow(DOMAIN);
    // With a token, whose purges work
    overrides = { CLOUDFLARE_API_TOKEN: 'test-token' };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ success: true }));
    await clearAllRoutes();
    await clearR2();
    await PRIVATE.delete(FILE);
    await env.ASSETS_BUCKET.delete(FILE);
    // The pauses between two tries of a removal
    waited = [];
    vi.spyOn(scheduler, 'wait').mockImplementation(async ms => void waited.push(ms));
    await env.DB.prepare('DELETE FROM audit_logs').run();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    overrides = {};
  });

  it.each<[string, () => Promise<number>]>([
    ['deleted', remove],
    ['replaced by other bytes', () => replace('another report')],
    ['moved to a private bucket', () => move('files-user1')],
    ['moved to another bucket', () => move('assets')],
  ])('%s: both go, though a link to it names one, each with its own row', async (_label, write) => {
    const own = await store();
    await link('/report', FILE, own[0] ?? '');
    const other = await store('docs/other.pdf', 'other');
    await env.FILES_BUCKET.put('previews/chosen.jpg', 'jpeg');
    expect(await write()).toBeLessThan(300);
    expect(await pictures()).toEqual([...other, 'previews/chosen.jpg'].toSorted());
    expect(await removals()).toEqual(
      own.toSorted().map(key => ({
        path: `files/${key}`,
        details: { automatic: true, bucket: 'files', fileGone: true, file: FILE, key },
      })),
    );
  });

  it('they are removed side by side', async () => {
    const own = await store();
    const real = env.FILES_BUCKET.delete.bind(env.FILES_BUCKET);
    let open = 0;
    let most = 0;
    vi.spyOn(env.FILES_BUCKET, 'delete').mockImplementation(async key => {
      if (own.includes(String(key))) most = Math.max(most, (open += 1));
      await new Promise(resolve => setTimeout(resolve, 5));
      await real(key);
      if (own.includes(String(key))) open -= 1;
    });
    expect(await remove()).toBe(200);
    expect(most).toBe(2);
  });

  it('the same bytes again, or a new name, keep them', async () => {
    const own = (await store()).toSorted();
    expect(await replace('report')).toBe(201);
    expect(await pictures()).toEqual(own);
    expect(await call('POST', '/files/rename', { oldKey: FILE, newKey: 'docs/new.pdf' })).toBe(200);
    expect(await pictures()).toEqual(own);
    expect(await removals()).toEqual([]);
  });

  it('one a link to an equal copy names stays; one only a link to the gone file names goes', async () => {
    const [light = '', warm = ''] = await store();
    await env.FILES_BUCKET.put('docs/copy.pdf', 'report');
    await link('/copy', 'docs/copy.pdf', light);
    await link('/report', FILE, warm);
    expect(await remove()).toBe(200);
    expect(await pictures()).toEqual([light]);
  });

  it('a removal that fails is tried again, and then done', async () => {
    const own = await store();
    failDeletes(own.slice(0, 1), REMOVAL_RETRIES_MS.length);
    expect(await remove()).toBe(200);
    expect(await pictures()).toEqual([]);
    expect(waited).toEqual(REMOVAL_RETRIES_MS);
    expect((await removals()).map(row => row.details['unconfirmed'])).toEqual([
      undefined,
      undefined,
    ]);
  });

  it.each<[string, () => void, (own: string[]) => string]>([
    ['the delete', () => failDeletes([...ownPictures]), ([first = '']) => first],
    [
      'reading which there are',
      () => vi.spyOn(env.FILES_BUCKET, 'list').mockRejectedValue(new Error('R2 is away')),
      ([first = '']) => first.replace(/fafafa-.*$/, ''),
    ],
    [
      'reading who names them',
      () => vi.spyOn(env.ROUTES, 'list').mockRejectedValue(new Error('KV is away')),
      ([first = '']) => first,
    ],
  ])(
    'a removal that fails for good (%s) fails nothing else, and is in the audit log',
    async (_l, fail, named) => {
      ownPictures = await store();
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      // The write's own look at the links comes first
      const binding = env.FILES_BUCKET;
      const real = binding.delete.bind(binding);
      const write = vi.spyOn(binding, 'delete').mockImplementationOnce(async key => {
        await real(key);
        write.mockRestore();
        fail();
      });
      expect(await remove()).toBe(200);
      expect(await env.FILES_BUCKET.head(FILE)).toBeNull();
      const failed = (await removals()).filter(row => row.details['unconfirmed'] === true);
      expect(failed).toContainEqual({
        path: `files/${named(ownPictures)}`,
        details: expect.objectContaining({ bucket: 'files', key: named(ownPictures) }),
      });
      const line = consoleLines(log).find(text => text.includes('may still be there'));
      expect(line).toContain('"bucket":"files"');
      expect(line).not.toContain('previews/');
      expect(line).not.toContain('planted');
    },
  );

  it('one that is used by the time of the next try stays', async () => {
    const [light = '', warm = ''] = await store();
    failDeletes([light, warm], 1);
    vi.mocked(scheduler.wait).mockImplementationOnce(async () => {
      await env.FILES_BUCKET.put('docs/copy.pdf', 'report');
      await link('/copy', 'docs/copy.pdf', light);
    });
    expect(await remove()).toBe(200);
    expect(await pictures()).toEqual([light]);
    expect((await removals()).map(({ path }) => path)).toEqual([`files/${warm}`]);
  });

  it('a step that never ends is given up in time, and said', async () => {
    const own = await store();
    const real = env.FILES_BUCKET.delete.bind(env.FILES_BUCKET);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Its limit is the only long timer here
    const timer = globalThis.setTimeout;
    const limits: number[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms = 0) => {
      if (ms > 10_000) limits.push(ms);
      return timer(run, ms > 10_000 ? 1_000 : ms);
    }) as never);
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.spyOn(env.FILES_BUCKET, 'delete').mockImplementation(async key => {
      if (!own.includes(String(key))) return real(key);
      clock += 18_000;
      return new Promise(() => {});
    });
    expect(await remove()).toBe(200);
    expect(Math.max(...limits)).toBeLessThan(20_000);
    expect(waited).toEqual([]);
    expect((await removals()).map(({ details }) => details['unconfirmed'])).toEqual([true, true]);
  });

  it('a write that was refused leaves them', async () => {
    const own = (await store()).toSorted();
    await PRIVATE.put(FILE, 'there already');
    expect(await move('files-user1')).toBe(409);
    expect(await remove('docs/not-there.pdf')).toBe(404);
    expect(await pictures()).toEqual(own);
  });

  it('a link pointed at another file since, which still names it, keeps nothing', async () => {
    const [light = ''] = await store();
    await env.FILES_BUCKET.put('docs/new.pdf', 'other bytes');
    await link('/report', 'docs/new.pdf', light);
    expect(await remove()).toBe(200);
    expect(await pictures()).toEqual([]);
  });

  it('one a link serves as its own file stays', async () => {
    const [light = ''] = await store();
    await link('/picture', light, 'previews/chosen.jpg');
    expect(await remove()).toBe(200);
    expect(await pictures()).toEqual([light]);
  });

  it('only what a picture is named counts, and only its own bucket', async () => {
    const [light = '', warm = ''] = await store();
    const beside = light.replace(/fafafa-.*$/, 'notes.txt');
    await env.FILES_BUCKET.put(beside, 'x');
    // Named in another bucket: not this picture
    await env.FILES_BUCKET.put('docs/copy.pdf', 'report');
    await link('/elsewhere', 'docs/copy.pdf', light, { previewImageBucket: 'assets' });
    // The same key in another bucket is another file, here an equal one
    await env.ASSETS_BUCKET.put(FILE, 'report');
    await link('/equal', FILE, warm, { bucket: 'assets' });
    expect(await remove()).toBe(200);
    expect(await pictures()).toEqual([beside, warm].toSorted());
  });

  it('a file in a private bucket has none, and nothing named so there is touched', async () => {
    const own = await store();
    await PRIVATE.put(FILE, 'report');
    await PRIVATE.put(own[0] ?? '', 'x');
    expect(await call('DELETE', `/files-user1/objects/${encodeURIComponent(FILE)}`)).toBe(200);
    expect(await PRIVATE.head(own[0] ?? '')).not.toBeNull();
    expect(await pictures()).toEqual(own.toSorted());
  });

  it('its public address is purged', async () => {
    overrides = { CLOUDFLARE_API_TOKEN: 'test-token' };
    const own = await store();
    const sent = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json({ success: true }));
    expect(await remove()).toBe(200);
    const purged = sent.mock.calls.map(([, init]) => String(init?.body)).join();
    for (const key of own) expect(purged).toContain(`https://files.example.com/${key}`);
  });

  describe('a public address that is not purged', () => {
    it('is tried again, and the picture deleted once', async () => {
      const [light = '', warm = ''] = await store();
      await env.FILES_BUCKET.delete(warm);
      const seen = failPurges(2);
      const deletes = vi.spyOn(env.FILES_BUCKET, 'delete');
      expect(await remove()).toBe(200);
      expect(seen.purges).toBe(3);
      expect(deletes.mock.calls.filter(([key]) => key === light)).toHaveLength(1);
      expect((await removals()).map(({ details }) => details['unconfirmed'])).toEqual([undefined]);
    });

    it('for good: a copy may be left, and the dashboard is told for a day', async () => {
      const [light = '', warm = ''] = await store();
      await env.FILES_BUCKET.delete(warm);
      const seen = failPurges(Number.POSITIVE_INFINITY);
      expect(await move('files-user1')).toBe(200);
      expect(await pictures()).toEqual([]);
      expect((await removals()).map(({ details }) => details)).toEqual([
        { automatic: true, bucket: 'files', fileGone: true, file: FILE, key: light },
        {
          automatic: true,
          bucket: 'files',
          fileGone: true,
          file: FILE,
          key: light,
          left: 'cached-copy',
        },
      ]);
      expect(seen.purges).toBe(REMOVAL_RETRIES_MS.length + 1);
      const copy = { bucket: 'files', key: light, left: 'cached-copy' };
      expect(await left()).toEqual([copy]);
      // Its file is public again: nothing to warn of
      await env.FILES_BUCKET.put(FILE, 'report');
      expect(await left()).toEqual([]);
      await env.FILES_BUCKET.put(FILE, 'another report');
      expect(await left()).toEqual([copy]);
      await env.DB.prepare('UPDATE audit_logs SET created_at = created_at - 86400').run();
      expect(await left()).toEqual([]);
    });
  });

  describe('an address that cannot be purged here: a copy may be left', () => {
    const zones = CLOUDFLARE_ZONE_IDS as Record<string, string>;
    it.each<[string, () => void]>([
      ['no token', () => (overrides = {})],
      ['a domain without a zone id', () => delete zones['example.com']],
    ])('%s', async (_label, arrange) => {
      const zone = { ...zones };
      const own = await store();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      arrange();
      try {
        expect(await remove()).toBe(200);
      } finally {
        Object.assign(zones, zone);
      }
      expect(await pictures()).toEqual([]);
      // Not tried again: that would change nothing
      expect(waited).toEqual([]);
      expect(await left()).toEqual(
        own.toSorted().map(key => ({ bucket: 'files', key, left: 'cached-copy' })),
      );
    });
  });

  it('while no domain is named: they still go, one look at the list, and no row about none', async () => {
    (AUTOMATIC_PICTURE_DOMAINS as string[]).length = 0;
    await store();
    expect(await remove()).toBe(200);
    expect(await pictures()).toEqual([]);
    await env.DB.prepare('DELETE FROM audit_logs').run();
    await env.FILES_BUCKET.put(FILE, 'plain');
    const lists = vi.spyOn(env.FILES_BUCKET, 'list');
    failing('delete', env.FILES_BUCKET, () => true, false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // In doubt or not, a file that has none costs nothing more
    expect(await remove()).toBe(500);
    expect(lists).toHaveBeenCalledTimes(1);
    expect(waited).toEqual([]);
    lists.mockRejectedValue(new Error('R2 is away'));
    expect(await remove()).toBe(500);
    expect(await removals()).toEqual([]);
  });

  describe('moved to a private bucket, a link that serves the picture itself', () => {
    it('has its address purged too', async () => {
      const [light = ''] = await store();
      await link('/picture', light, 'previews/chosen.jpg');
      const seen = recordPurges();
      expect(await move('files-user1')).toBe(200);
      expect(seen).toContain(`https://${DOMAIN}/picture`);
      expect(seen).toContain(`https://files.example.com/${light}`);
    });

    it('is told when nobody could say which links those are', async () => {
      const [light = '', warm = ''] = await store();
      await env.FILES_BUCKET.delete(warm);
      recordPurges();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const real = env.ROUTES.list.bind(env.ROUTES);
      const realDelete = env.FILES_BUCKET.delete.bind(env.FILES_BUCKET);
      let gone = false;
      vi.spyOn(env.FILES_BUCKET, 'delete').mockImplementation(async key => {
        await realDelete(key);
        gone ||= key === light;
      });
      vi.spyOn(env.ROUTES, 'list').mockImplementation((async (options: KVNamespaceListOptions) => {
        if (gone) throw new Error('KV is away');
        return real(options);
      }) as never);
      expect(await move('files-user1')).toBe(200);
      expect(await left()).toEqual([{ bucket: 'files', key: light, left: 'cached-copy' }]);
    });
  });

  it('a late try leaves a picture that is in use again, of a file that is back', async () => {
    const [light = '', warm = ''] = await store();
    await link('/report', FILE, light);
    failDeletes([light, warm], 1);
    vi.mocked(scheduler.wait).mockImplementationOnce(async () => {
      await env.FILES_BUCKET.put(FILE, 'report');
      await link('/report', FILE, light, { updatedAt: Date.now() + 5 });
    });
    expect(await remove()).toBe(200);
    expect(await pictures()).toEqual([light]);
  });

  it('after an ordinary delete a link to an equal copy goes on naming its picture', async () => {
    const [light = ''] = await store();
    await env.FILES_BUCKET.put('docs/copy.pdf', 'report');
    await link('/copy', 'docs/copy.pdf', light);
    expect(await remove()).toBe(200);
    expect(JSON.parse((await env.ROUTES.get(`${DOMAIN}:/copy`)) ?? '{}')).toMatchObject({
      previewImageKey: light,
    });
  });

  it('another name whose original is still there keeps the pictures of the original', async () => {
    const parts = await env.FILES_BUCKET.createMultipartUpload(FILE);
    const { etag } = await parts.complete([await parts.uploadPart(1, 'report')]);
    const key = await nameOf(etag);
    await env.FILES_BUCKET.put(key, JPEG);
    failing('delete', env.FILES_BUCKET, () => true);
    expect(await call('POST', '/files/rename', { oldKey: FILE, newKey: 'docs/new.pdf' })).toBe(500);
    expect(await env.FILES_BUCKET.head(FILE)).not.toBeNull();
    expect(await pictures()).toEqual([key]);
  });

  describe('after a write that storage reported as failed', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    const writes: [string, () => Promise<number>][] = [
      ['a delete', remove],
      ['a move to a private bucket', () => move('files-user1')],
      ['a move to a public bucket', () => move('assets')],
    ];
    it.each(writes)('%s: the file is there after a pause, so they stay', async (_label, write) => {
      const own = (await store()).toSorted();
      failing('delete', env.FILES_BUCKET, () => true);
      expect(await write()).toBe(500);
      expect(waited).toEqual([IN_DOUBT_PAUSE_MS]);
      expect(await pictures()).toEqual(own);
      expect(await removals()).toEqual([]);
    });

    it.each(writes)('%s: carried out a moment later, so they go', async (_label, write) => {
      const own = await store();
      const real = env.FILES_BUCKET.delete.bind(env.FILES_BUCKET);
      failing('delete', env.FILES_BUCKET, () => true);
      vi.mocked(scheduler.wait).mockImplementationOnce(() => real(FILE));
      expect(await write()).toBe(500);
      expect(await pictures()).toEqual([]);
      expect(await removals()).toHaveLength(own.length);
    });

    it.each([
      ['carried out: they go', true],
      ['not carried out: they stay', false],
    ])('a replacement, %s', async (_label, applied) => {
      const own = (await store()).toSorted();
      failPut(applied);
      expect(await replace('another report')).toBe(500);
      expect(await pictures()).toEqual(applied ? [] : own);
    });

    it('that nobody can look at: the dashboard is told once the file is gone', async () => {
      const own = await store();
      const real = env.FILES_BUCKET.delete.bind(env.FILES_BUCKET);
      failing('delete', env.FILES_BUCKET, () => true);
      let away = true;
      vi.mocked(scheduler.wait).mockImplementationOnce(async () => {
        failing('head', env.FILES_BUCKET, () => away);
      });
      expect(await remove()).toBe(500);
      expect((await removals()).map(({ details }) => details['unconfirmed'])).toEqual([true]);
      away = false;
      // Its file is there: nothing is wrong
      expect(await left()).toEqual([]);
      await real(FILE);
      expect(await left()).toEqual(storedOnes(own));
    });
  });

  /**
   * Every way a storage write can end without being done, each with a picture there.
   * `stay`: the file is as it was, so its pictures are; else they go with it.
   */
  describe('each outcome of a write that was not done', () => {
    const real = {
      put: env.FILES_BUCKET.put.bind(env.FILES_BUCKET),
      get: env.FILES_BUCKET.get.bind(env.FILES_BUCKET),
      remove: env.FILES_BUCKET.delete.bind(env.FILES_BUCKET),
      copy: PRIVATE.put.bind(PRIVATE),
    };
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    /** `step` runs right after the copy of a move was stored. */
    const afterCopy = (step: () => Promise<unknown>) =>
      vi.spyOn(PRIVATE, 'put').mockImplementationOnce((async (
        ...args: Parameters<R2Bucket['put']>
      ) => {
        const copied = await real.copy(...args);
        await step();
        return copied;
      }) as unknown as R2Bucket['put']);
    /** The delete of the file fails, and nobody can look at it until the pause is over. */
    const loseSight = (applied: boolean) => {
      let away = false;
      vi.spyOn(env.FILES_BUCKET, 'delete').mockImplementation(async key => {
        if (key !== FILE) return real.remove(key);
        if (applied) await real.remove(FILE);
        away = true;
        throw new Error('R2 is away');
      });
      failing('head', env.FILES_BUCKET, () => away);
      vi.mocked(scheduler.wait).mockImplementationOnce(async () => void (away = false));
    };

    it.each<[string, () => void, () => Promise<number>, number, string | null, boolean]>([
      [
        'a delete of another version',
        () => {},
        () => call('DELETE', `/files/objects/${encodeURIComponent(FILE)}?expectedVersion=other`),
        409,
        'STORE_OBJECT_CHANGED',
        true,
      ],
      [
        'a replacement of another version',
        () => {},
        () => replaceVersion('other'),
        409,
        'STORE_OBJECT_CHANGED',
        true,
      ],
      [
        'a replacement whose file changed in the last moment',
        () => vi.spyOn(env.FILES_BUCKET, 'put').mockResolvedValueOnce(null as never),
        () => replace('another report'),
        409,
        'STORE_OBJECT_CHANGED',
        true,
      ],
      [
        'settings for another version',
        () => {},
        () => settings({ cacheControl: 'no-store', expectedVersion: 'other' }),
        409,
        'STORE_OBJECT_CHANGED',
        true,
      ],
      [
        'a move whose file was saved again before the copy',
        () =>
          vi.spyOn(env.FILES_BUCKET, 'get').mockImplementationOnce((async (key: string) => {
            await real.put(FILE, 'report');
            return real.get(key);
          }) as unknown as R2Bucket['get']),
        privately,
        409,
        'STORE_OBJECT_CHANGED',
        true,
      ],
      [
        'a move whose copy has no known outcome',
        () => vi.spyOn(PRIVATE, 'put').mockRejectedValueOnce(new Error('R2 is away')),
        privately,
        500,
        'STORE_MOVE_INCOMPLETE',
        true,
      ],
      [
        'a move whose copy was changed, so that the original was kept',
        () => afterCopy(() => real.copy(FILE, 'by somebody else')),
        privately,
        500,
        'STORE_MOVE_INCOMPLETE',
        true,
      ],
      [
        'a move whose original was saved again with the same content',
        () => afterCopy(() => real.put(FILE, 'report')),
        privately,
        500,
        'STORE_MOVE_INCOMPLETE',
        true,
      ],
      [
        'a move whose original was replaced',
        () => afterCopy(() => real.put(FILE, 'a newer report')),
        privately,
        500,
        'STORE_MOVE_INCOMPLETE',
        false,
      ],
      [
        'a move nobody can look at, with the original still there',
        () => loseSight(false),
        privately,
        500,
        'STORE_MOVE_INCOMPLETE',
        true,
      ],
      [
        'a move nobody can look at, with the original gone',
        () => loseSight(true),
        privately,
        500,
        'STORE_MOVE_INCOMPLETE',
        false,
      ],
      [
        'a delete nobody can look at, with the file still there',
        () => loseSight(false),
        remove,
        500,
        'STORE_WRITE_UNCONFIRMED',
        true,
      ],
      [
        'a delete nobody can look at, with the file gone',
        () => loseSight(true),
        remove,
        500,
        'STORE_WRITE_UNCONFIRMED',
        false,
      ],
      [
        'a delete that failed, and the file is seen to be gone',
        () => failing('delete', env.FILES_BUCKET, () => true, true),
        remove,
        200,
        null,
        false,
      ],
      [
        'settings that storage reported as failed',
        () => vi.spyOn(env.FILES_BUCKET, 'put').mockRejectedValueOnce(new Error('R2 is away')),
        () => settings({ cacheControl: 'no-store' }),
        500,
        'STORE_WRITE_UNCONFIRMED',
        true,
      ],
    ])('%s', async (_label, arrange, write, status, code, stay) => {
      const own = (await store()).toSorted();
      arrange();
      expect(await write()).toBe(status);
      expect((lastBody as { error?: string }).error ?? null).toBe(code);
      expect(await pictures()).toEqual(stay ? own : []);
      expect(await removals()).toHaveLength(stay ? 0 : own.length);
      expect(await left()).toEqual([]);
    });

    it('settings that failed and were written: the parts of a file are another ETag', async () => {
      const parts = await env.FILES_BUCKET.createMultipartUpload(FILE);
      const { etag } = await parts.complete([await parts.uploadPart(1, 'report')]);
      await env.FILES_BUCKET.put(await nameOf(etag), JPEG);
      vi.spyOn(env.FILES_BUCKET, 'put').mockImplementationOnce((async (
        ...args: Parameters<R2Bucket['put']>
      ) => {
        await real.put(...args);
        throw new Error('R2 is away');
      }) as unknown as R2Bucket['put']);
      expect(await settings({ cacheControl: 'no-store' })).toBe(500);
      expect(await pictures()).toEqual([]);
    });

    it('a delete of a file that is gone already does nothing', async () => {
      const own = (await store()).toSorted();
      await real.remove(FILE);
      expect(await remove()).toBe(404);
      // Deleted behind Bifrost's back: which file it was is not known any more
      expect(await pictures()).toEqual(own);
    });
  });

  describe('one that cannot be removed is what the dashboard warns of', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it.each<[string, () => Promise<number>]>([
      ['deleted', remove],
      ['replaced', () => replace('another report')],
      ['moved to a private bucket', () => move('files-user1')],
      ['moved to another bucket', () => move('assets')],
    ])('its file was %s: by name, until somebody deletes it', async (_label, write) => {
      const own = await store();
      failDeletes(own);
      expect(await write()).toBeLessThan(300);
      expect(await left()).toEqual(storedOnes(own));
      vi.mocked(env.FILES_BUCKET.delete).mockRestore();
      await env.FILES_BUCKET.delete(own[0] ?? '');
      expect(await left()).toEqual(storedOnes(own.slice(1)));
    });

    it('also when nobody could say which there were', async () => {
      const own = await store();
      vi.spyOn(env.FILES_BUCKET, 'list').mockRejectedValue(new Error('R2 is away'));
      expect(await move('files-user1')).toBe(200);
      vi.mocked(env.FILES_BUCKET.list).mockRestore();
      expect(await left()).toEqual(storedOnes(own));
    });

    it('not one that went, nor one stored again since for a file that is back', async () => {
      const own = await store();
      expect(await remove()).toBe(200);
      expect(await left()).toEqual([]);
      const again = await store();
      expect(again).toEqual(own);
      failDeletes(again);
      expect(await remove()).toBe(200);
      vi.mocked(env.FILES_BUCKET.delete).mockRestore();
      // The rows are as old as a day before
      await env.DB.prepare('UPDATE audit_logs SET created_at = created_at - 86400').run();
      await store();
      expect(await left()).toEqual([]);
    });

    it('nor one whose file is there again with that content', async () => {
      const own = await store();
      failDeletes(own);
      expect(await remove()).toBe(200);
      await env.FILES_BUCKET.put(FILE, 'another report');
      expect(await left()).toEqual(storedOnes(own));
      await env.FILES_BUCKET.put(FILE, 'report');
      expect(await left()).toEqual([]);
    });

    it('also when its row could be written only at a later try', async () => {
      const own = await store();
      failDeletes(own);
      const real = env.DB.prepare.bind(env.DB);
      // The deletion's own row, then both of the pictures, twice
      let refused = 0;
      vi.spyOn(env.DB, 'prepare').mockImplementation(sql => {
        if (/insert into .?audit_logs/i.test(sql) && refused < 5) {
          refused += 1;
          throw new Error('D1 is away');
        }
        return real(sql);
      });
      expect(await remove()).toBe(200);
      expect(refused).toBe(5);
      expect(await left()).toEqual(storedOnes(own));
    });

    it.each([
      ['no link uses any more', { automatic: true, unconfirmed: true }],
      ['whose delete in Storage has no known outcome', { size: 4, unconfirmed: true }],
    ])('one that %s, but not while a link names it again', async (_label, details) => {
      const [light = ''] = await store();
      await record(`files/${light}`, JSON.stringify({ bucket: 'files', key: light, ...details }));
      expect(await left()).toEqual(storedOnes([light]));
      await link('/report', FILE, light);
      expect(await left()).toEqual([]);
    });

    it('nothing that another row says', async () => {
      const [light = ''] = await store();
      const gone = { automatic: true, bucket: 'files', fileGone: true, key: light };
      await record(`files/${light}`, JSON.stringify(gone));
      await record('files/a.pdf', JSON.stringify({ bucket: 'files', key: 'a', unconfirmed: true }));
      await record('x', 'not json');
      expect(await left()).toEqual([]);
    });

    it('a list that cannot be made is an error, never "none"', async () => {
      vi.spyOn(env.DB, 'prepare').mockImplementation(() => {
        throw new Error('D1 is away');
      });
      expect(await call('GET', '/pictures-left')).toBeGreaterThanOrEqual(500);
    });
  });

  it('moved to a private bucket, none stays whoever names it; those links are not written', async () => {
    const [light = '', warm = ''] = await store();
    await env.FILES_BUCKET.put('docs/copy.pdf', 'report');
    await link('/copy', 'docs/copy.pdf', light, { previewTitle: 'Copy' });
    await link('/picture', warm, 'previews/chosen.jpg');
    const before = await env.ROUTES.get(`${DOMAIN}:/copy`);
    const put = vi.spyOn(env.ROUTES, 'put');
    expect(await move('files-user1')).toBe(200);
    expect(await pictures()).toEqual([]);
    expect(put).not.toHaveBeenCalled();
    expect(await env.ROUTES.get(`${DOMAIN}:/copy`)).toBe(before);
  });

  it.each<[string, () => Promise<number>]>([
    [
      'new details',
      () =>
        call('PUT', `/files/metadata/${encodeURIComponent(FILE)}`, { cacheControl: 'no-store' }),
    ],
    ['another name', () => call('POST', '/files/rename', { oldKey: FILE, newKey: 'docs/new.pdf' })],
  ])(
    'a file uploaded in parts loses them with %s: its ETag is another one then',
    async (_l, write) => {
      const parts = await env.FILES_BUCKET.createMultipartUpload(FILE);
      const { etag } = await parts.complete([await parts.uploadPart(1, 'report')]);
      const key = await nameOf(etag);
      await env.FILES_BUCKET.put(key, JPEG);
      await link('/report', FILE, key);
      expect(await write()).toBe(200);
      expect(await pictures()).toEqual([]);
    },
  );

  describe('storing one', () => {
    /** An upload of `bytes` as the picture of `pictureOf`. */
    const picture = (
      key: string,
      change: Record<string, string> = {},
      bucket = 'files',
      image: File = new File([JPEG], 'a.jpg', { type: 'image/jpeg' }),
    ) => {
      const form = new FormData();
      form.append('file', image);
      for (const [name, value] of Object.entries({ key, pictureOf: FILE, ...change })) {
        form.append(name, value);
      }
      return call('POST', `/${bucket}/upload`, form);
    };

    it('works for a file that is there as it was drawn', async () => {
      const key = await file();
      expect(await picture(key)).toBe(201);
      expect(await pictures()).toEqual([key]);
      expect(await picture(key)).toBe(409);
      expect(lastBody).toMatchObject({ code: 'STORE_OBJECT_EXISTS' });
    });

    it.each<[string, () => Promise<unknown>]>([
      ['replaced', () => env.FILES_BUCKET.put(FILE, 'another report')],
      ['moved to a private bucket', () => move('files-user1')],
      ['turned into another kind', () => file('report', 'text/html')],
    ])('a file %s since is refused: nothing is stored', async (_label, change) => {
      const key = await file();
      await change();
      expect(await picture(key)).toBe(409);
      expect(lastBody).toMatchObject({
        error: 'STORE_OBJECT_CHANGED',
        message: expect.stringContaining('was changed, moved or deleted'),
      });
      expect(await pictures()).toEqual([]);
    });

    it('a file that goes while it is stored takes it along', async () => {
      const key = await file();
      const real = env.FILES_BUCKET.put.bind(env.FILES_BUCKET);
      vi.spyOn(env.FILES_BUCKET, 'put').mockImplementationOnce(async (...args) => {
        const stored = await real(...args);
        // Gone, and its pictures looked for, before this one could be found
        await env.FILES_BUCKET.delete(FILE);
        return stored as R2Object;
      });
      expect(await picture(key)).toBe(409);
      expect(await pictures()).toEqual([]);
      expect(await removals()).toHaveLength(1);
    });

    it('a second look that fails is no yes: it is taken back, and not said to be changed', async () => {
      const key = await file();
      const real = env.FILES_BUCKET.head.bind(env.FILES_BUCKET);
      let looks = 0;
      vi.spyOn(env.FILES_BUCKET, 'head').mockImplementation(async asked => {
        if (asked === FILE && (looks += 1) > 1) throw new Error('R2 is away');
        return real(asked);
      });
      const links = vi.spyOn(env.ROUTES, 'list');
      expect(await picture(key)).toBe(503);
      expect(await pictures()).toEqual([]);
      expect(links).not.toHaveBeenCalled();
    });

    it('the second look goes on when nobody waits for the answer', async () => {
      const key = await file();
      const put = env.FILES_BUCKET.put.bind(env.FILES_BUCKET);
      vi.spyOn(env.FILES_BUCKET, 'put').mockImplementationOnce(async (...args) => {
        const stored = await put(...args);
        await env.FILES_BUCKET.delete(FILE);
        const real = env.FILES_BUCKET.delete.bind(env.FILES_BUCKET);
        vi.spyOn(env.FILES_BUCKET, 'delete').mockImplementationOnce(async asked => {
          await new Promise(resolve => setTimeout(resolve, 100));
          await real(asked);
        });
        return stored as R2Object;
      });
      expect(await picture(key)).toBe(409);
      expect(await Promise.all(leftToItself)).toContain('taken-back');
    });

    it('one somebody else stored at the same moment is left alone', async () => {
      const key = await file();
      const put = env.FILES_BUCKET.put.bind(env.FILES_BUCKET);
      vi.spyOn(env.FILES_BUCKET, 'put').mockImplementationOnce(async (...args) => {
        await put(key, JPEG);
        const stored = await put(...args);
        vi.spyOn(env.FILES_BUCKET, 'head').mockRejectedValue(new Error('R2 is away'));
        return stored as R2Object;
      });
      expect(await picture(key)).toBe(409);
      expect(lastBody).toMatchObject({ code: 'STORE_OBJECT_EXISTS' });
      expect(await pictures()).toEqual([key]);
    });

    it('that cannot be taken back is not said to be gone, and is in the audit log', async () => {
      const key = await file();
      const real = env.FILES_BUCKET.put.bind(env.FILES_BUCKET);
      vi.spyOn(env.FILES_BUCKET, 'put').mockImplementationOnce(async (...args) => {
        const stored = await real(...args);
        await env.FILES_BUCKET.delete(FILE);
        failDeletes([key]);
        return stored as R2Object;
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await picture(key)).toBe(503);
      expect(JSON.stringify(lastBody)).not.toContain('was not kept');
      expect(await removals()).toEqual([
        { path: `files/${key}`, details: expect.objectContaining({ unconfirmed: true }) },
      ]);
    });

    it('is refused while no domain may show one, as shipped', async () => {
      const key = await file();
      (AUTOMATIC_PICTURE_DOMAINS as string[]).length = 0;
      expect(await picture(key)).toBe(400);
      expect(JSON.stringify(lastBody)).toContain('AUTOMATIC_PICTURE_DOMAINS');
      expect(await pictures()).toEqual([]);
    });

    it('its name is of that very image: another one of the same file gets another', async () => {
      const key = await file();
      const other = new Uint8Array([...JPEG, 1]);
      const image = new File([other], 'a.jpg', { type: 'image/jpeg' });
      // Not under the name somebody agreed to for the first
      expect(await picture(key, {}, 'files', image)).toBe(400);
      expect(await pictures()).toEqual([]);
      expect(await picture(key)).toBe(201);
      const second = await nameOf(
        (await env.FILES_BUCKET.head(FILE))?.etag ?? '',
        '#FAFAFA',
        other,
      );
      expect(await picture(second, {}, 'files', image)).toBe(201);
      expect(await pictures()).toEqual([key, second].toSorted());
    });

    it.each<[string, Record<string, string>, string?, File?]>([
      ['with another name', { key: 'previews/mine.jpg' }],
      ['over another', { overwrite: 'true' }],
      ['in a bucket that gives none', {}, 'files-user1'],
      ['with a note', { comments: 'x' }],
      ['of a key that is none', { pictureOf: '../secret.pdf' }],
      ['of no key', { pictureOf: '' }],
      ['of another type', {}, 'files', new File([JPEG], 'a.jpg', { type: 'image/png' })],
      ['of other bytes', {}, 'files', new File(['<html>'], 'a.jpg', { type: 'image/jpeg' })],
      [
        'over the size of a preview image',
        {},
        'files',
        new File([JPEG, new Uint8Array(PREVIEW_IMAGE_MAX_BYTES)], 'a.jpg', { type: 'image/jpeg' }),
      ],
    ])('%s it is refused', async (_label, change, bucket, image) => {
      overrides = { FILES_USER1_BUCKET: env.FILES_BUCKET };
      const key = await file();
      expect(await picture(key, change, bucket, image)).toBe(400);
      expect(await pictures()).toEqual([]);
    });

    it('named twice it is refused', async () => {
      const key = await file();
      const form = new FormData();
      form.append('file', new File([JPEG], 'a.jpg', { type: 'image/jpeg' }));
      form.append('key', key);
      form.append('pictureOf', 'docs/other.pdf');
      form.append('pictureOf', FILE);
      expect(await call('POST', '/files/upload', form)).toBe(400);
      expect(await pictures()).toEqual([]);
    });

    it('stored though storage reported a failure, and its file went: it goes again', async () => {
      const key = await file();
      const real = env.FILES_BUCKET.put.bind(env.FILES_BUCKET);
      vi.spyOn(env.FILES_BUCKET, 'put').mockImplementationOnce(async (...args) => {
        await real(...args);
        await env.FILES_BUCKET.delete(FILE);
        throw new Error('R2 is away');
      });
      expect(await picture(key)).toBe(500);
      expect(await pictures()).toEqual([]);
    });

    it('one that is there gets no other settings', async () => {
      const key = await file();
      expect(await picture(key)).toBe(201);
      const path = `/files/metadata/${encodeURIComponent(key)}`;
      expect(await call('PUT', path, { contentType: 'text/html' })).toBe(400);
      expect(JSON.stringify(lastBody)).toContain('previews/auto/');
      expect((await env.FILES_BUCKET.head(key))?.httpMetadata?.contentType).toBe('image/jpeg');
    });

    it('no other way leads to such a name', async () => {
      const key = await file();
      const form = new FormData();
      form.append('file', new File(['x'], 'a.jpg', { type: 'image/jpeg' }));
      form.append('key', key);
      expect(await call('POST', '/files/upload', form)).toBe(400);
      expect(await call('POST', '/files/rename', { oldKey: FILE, newKey: key })).toBe(400);
      const moved = { key: FILE, destinationBucket: 'assets', destinationKey: key };
      expect(await call('POST', '/files/move', moved)).toBe(400);
      expect(JSON.stringify(lastBody)).toContain('previews/auto/');
      expect(await pictures()).toEqual([]);
      expect(await env.FILES_BUCKET.head(FILE)).not.toBeNull();
    });
  });
});
