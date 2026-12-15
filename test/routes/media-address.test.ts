/**
 * Signed media addresses and Range on the storage download (v1.49.0),
 * through the whole Worker.
 *
 * Every request carries the admin key, as the dashboard nginx adds it to
 * every /api request it forwards (the media one included).
 */

import { env } from 'cloudflare:test';
import { PREVIEW_SOURCE_MAX_BYTES } from '@bifrost/shared';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import {
  MEDIA_ADDRESS_INVALID,
  MEDIA_ADDRESS_REFUSED_MESSAGE,
} from '../../src/middleware/media-address';
import { storageRoutes } from '../../src/routes/storage';
import type { AppEnv, Bindings, MediaGrant } from '../../src/types';
import {
  issueMediaToken,
  MEDIA_ADDRESS_TTL_SECONDS,
  resetMediaKeyForTesting,
} from '../../src/utils/media-address';
import { MEDIA_ADDRESS_RESPONSE_HEADERS } from '../../src/utils/media-response';
import { clearR2 } from '../helpers';

const ORIGIN = 'https://bifrost.example.com';
const API_KEY = 'test-api-key-12345';
const FILM_KEY = 'films/20261128-film.mp4';
const FILM = 'ABCDEFGHIJ'; // 10 bytes

/** What a browser's `<video>` sends with a same-origin media request. */
const VIDEO_FETCH = { 'Sec-Fetch-Dest': 'video', 'Sec-Fetch-Site': 'same-origin' };

const testEnv = env as unknown as Bindings;

function executionContext(): { ctx: ExecutionContext; settled: () => Promise<void> } {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil: (p: Promise<unknown>) => {
        pending.push(p);
      },
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext,
    settled: async () => {
      await Promise.allSettled(pending);
    },
  };
}

/** One request through the whole Worker, its waitUntil work settled. */
async function send(
  path: string,
  init: RequestInit = {},
  bindings: Bindings = testEnv,
): Promise<Response> {
  const { ctx, settled } = executionContext();
  const headers = new Headers(init.headers);
  if (!headers.has('X-Admin-Key') && !headers.has('X-No-Key')) headers.set('X-Admin-Key', API_KEY);
  headers.delete('X-No-Key');
  const res = await worker.fetch(
    new Request(`${ORIGIN}${path}`, { ...init, headers }),
    bindings,
    ctx,
  );
  await settled();
  return res;
}

async function issue(bucket: string, key: string, bindings?: Bindings): Promise<Response> {
  return send(
    `/api/storage/${bucket}/media-address`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    },
    bindings,
  );
}

async function issuedUrl(bucket = 'files', key = FILM_KEY): Promise<string> {
  const res = await issue(bucket, key);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: { url: string } };
  return body.data.url;
}

async function load(
  url: string,
  options: {
    headers?: Record<string, string>;
    method?: string;
    fetchMetadata?: Record<string, string> | null;
  } = {},
): Promise<Response> {
  return send(url, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.fetchMetadata === undefined ? VIDEO_FETCH : (options.fetchMetadata ?? {})),
      ...options.headers,
    },
  });
}

async function expectRefused(res: Response): Promise<void> {
  expect(res.status).toBe(403);
  const body = (await res.json()) as { success: boolean; message: string; error: string };
  expect(body.success).toBe(false);
  expect(body.error).toBe(MEDIA_ADDRESS_INVALID);
  expect(body.message).toBe(MEDIA_ADDRESS_REFUSED_MESSAGE);
}

/** A token for a binding chosen by the test, signed with the suite's key. */
async function tokenFor(
  overrides: Partial<{ bucket: string; key: string; version: string; nowMs: number }> = {},
): Promise<string> {
  const head = await env.FILES_BUCKET.head(FILM_KEY);
  const { token } = await issueMediaToken(
    API_KEY,
    {
      bucket: overrides.bucket ?? 'files',
      key: overrides.key ?? FILM_KEY,
      version: overrides.version ?? (head?.version as string),
    },
    overrides.nowMs ?? Date.now(),
  );
  return token;
}

const filmPath = `/api/storage/files/objects/${FILM_KEY}`;

/** The storage router alone, a media grant already set, as the admin chain would. */
function storageRouter(grant?: MediaGrant) {
  const router = new Hono<AppEnv>();
  router.onError(err => {
    // A coded refusal carries its own JSON answer (CodedHTTPException)
    if (err instanceof HTTPException) return err.getResponse();
    throw err;
  });
  router.use('*', async (c, next) => {
    if (grant) c.set('mediaGrant', grant);
    await next();
  });
  return router.route('/api/storage', storageRoutes);
}

/** A bucket whose one object is a film at version a, with `over` applied. */
const storedFilm = (over: Record<string, unknown>) => ({
  head: vi.fn<() => Promise<unknown>>(async () => ({
    version: 'version-a',
    size: FILM.length,
    httpEtag: '"e"',
    uploaded: new Date(),
    httpMetadata: { contentType: 'video/mp4' },
    ...over,
  })),
  get: vi.fn<() => Promise<unknown>>(async () => null),
});

/** The download of the film through the storage router alone, with `bucket` bound. */
async function get(
  bucket: unknown,
  grant?: MediaGrant,
  headers: Record<string, string> = { Range: 'bytes=0-1' },
): Promise<Response> {
  return storageRouter(grant).fetch(new Request(`${ORIGIN}${filmPath}`, { headers }), {
    ...testEnv,
    FILES_BUCKET: bucket,
  } as unknown as Bindings);
}

/** A bucket whose metadata read rejects with a storage error. */
const failingHead = () => ({
  head: vi.fn<() => Promise<unknown>>(async () => {
    throw new Error('head: Internal error (10001)');
  }),
  get: vi.fn<() => Promise<unknown>>(async () => null),
});

beforeEach(async () => {
  resetMediaKeyForTesting();
  await clearR2();
  await env.FILES_BUCKET.put(FILM_KEY, FILM, { httpMetadata: { contentType: 'video/mp4' } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/storage/:bucket/media-address', () => {
  it('issues a dashboard-origin address of the download, the key encoded per segment', async () => {
    const before = Date.now();
    const res = await issue('files', FILM_KEY);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { success: true; data: { url: string; expiresAt: string } };
    expect(body.success).toBe(true);
    // `/` stays a `/`: the dashboard nginx refuses an encoded `%2F` in a path
    expect(body.data.url).toMatch(
      /^\/api\/storage\/files\/objects\/films\/20261128-film\.mp4\?media=m1\.\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/,
    );
    const expires = Date.parse(body.data.expiresAt);
    expect(expires).toBeGreaterThanOrEqual(before + (MEDIA_ADDRESS_TTL_SECONDS - 1) * 1000);
    expect(expires).toBeLessThanOrEqual(Date.now() + MEDIA_ADDRESS_TTL_SECONDS * 1000);
  });

  it('encodes each segment of a key with spaces and reserved characters', async () => {
    const key = 'films/a b/#1 & more.mp4';
    await env.FILES_BUCKET.put(key, FILM, { httpMetadata: { contentType: 'video/mp4' } });
    const url = await issuedUrl('files', key);
    expect(url.split('?')[0]).toBe('/api/storage/files/objects/films/a%20b/%231%20%26%20more.mp4');
    const res = await load(url);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FILM);
  });

  it('needs the admin key, like every other /api call', async () => {
    const res = await send(`/api/storage/files/media-address`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-No-Key': '1' },
      body: JSON.stringify({ key: FILM_KEY }),
    });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain('media=');
  });

  it('answers 404 for a missing object or an unbound bucket, 400 for a missing or invalid key', async () => {
    const missing = await issue('files', 'films/missing.mp4');
    expect(missing.status).toBe(404);
    // A fixed text: the answer names no object key
    const missingText = await missing.text();
    expect(missingText).not.toContain('films/missing.mp4');
    expect(missingText).toBe('Object not found');
    expect((await issue('content', FILM_KEY)).status).toBe(404); // no binding in the test pool
    const noKey = await send(`/api/storage/files/media-address`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(noKey.status).toBe(400);
    await noKey.text();
    expect((await issue('files', '../etc/passwd')).status).toBe(400);
  });

  it('issues for catalogue buckets only, never bifrost-backups', async () => {
    await env.BACKUP_BUCKET.put(FILM_KEY, FILM, { httpMetadata: { contentType: 'video/mp4' } });
    const res = await issue('bifrost-backups', FILM_KEY);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('catalogue buckets only');
  });

  it('issues for films only: the stored type, else the extension, must be video/*', async () => {
    await env.FILES_BUCKET.put('pages/board.html', '<script>alert(1)</script>', {
      httpMetadata: { contentType: 'text/html' },
    });
    // Named like a film, stored as a page: the stored type wins
    await env.FILES_BUCKET.put('films/fake.mp4', '<script>alert(1)</script>', {
      httpMetadata: { contentType: 'text/html' },
    });
    await env.FILES_BUCKET.put('films/untyped.mp4', FILM);
    for (const key of ['pages/board.html', 'films/fake.mp4']) {
      const refused = await issue('files', key);
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain('films only');
    }
    // No stored type: the extension names a film, and it is served as one
    const url = await issuedUrl('files', 'films/untyped.mp4');
    const res = await load(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('video/mp4');
    await res.text();
  });

  it('answers 503 STORE_OP_FAILED when the object cannot be read', async () => {
    const outage = {
      head: vi.fn<() => Promise<unknown>>(async () => {
        throw new Error('head: Internal error (10001)');
      }),
    };
    const res = await issue('files', FILM_KEY, {
      ...testEnv,
      FILES_BUCKET: outage,
    } as unknown as Bindings);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('STORE_OP_FAILED');
  });

  it('refuses a film over 250 MB (413), judged on the object it signs', async () => {
    const big = {
      head: vi.fn<() => Promise<unknown>>(async () => ({
        version: 'v-big',
        size: PREVIEW_SOURCE_MAX_BYTES + 1,
        httpMetadata: { contentType: 'video/mp4' },
      })),
    };
    const res = await issue('files', FILM_KEY, {
      ...testEnv,
      FILES_BUCKET: big,
    } as unknown as Bindings);
    expect(res.status).toBe(413);
    await res.text();
  });
});

describe('GET /api/storage/:bucket/objects/:key with a media address', () => {
  it('serves the film, hardened, and HEAD from metadata', async () => {
    const url = await issuedUrl();
    const res = await load(url);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(FILM);
    expect(res.headers.get('Content-Type')).toBe('video/mp4');
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('ETag')).toMatch(/^"[0-9a-f]+"$/);
    expect(res.headers.get('Last-Modified')).toMatch(/ GMT$/);
    const { 'Content-Security-Policy': sandbox, ...exact } = MEDIA_ADDRESS_RESPONSE_HEADERS;
    for (const [name, value] of Object.entries(exact)) {
      expect(res.headers.get(name)).toBe(value);
    }
    // The Worker's own frame-ancestors policy is appended beside the sandbox
    expect(res.headers.get('Content-Security-Policy')).toContain(sandbox);

    // HEAD: whole length from the metadata, no body, a Range ignored
    for (const headers of [{}, { Range: 'bytes=2-5' }, { Range: 'bytes=50-' }]) {
      const head = await load(url, { method: 'HEAD', headers });
      expect(head.status).toBe(200);
      expect(head.headers.get('Content-Length')).toBe(String(FILM.length));
      expect(head.headers.get('Content-Range')).toBeNull();
      expect(head.headers.get('Content-Security-Policy')).toContain('sandbox');
      expect(await head.text()).toBe('');
    }
  });

  it('serves byte ranges (206), and 416 for an unsatisfiable one, hardened', async () => {
    const url = await issuedUrl();
    const part = await load(url, { headers: { Range: 'bytes=2-5' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('Content-Range')).toBe(`bytes 2-5/${FILM.length}`);
    expect(part.headers.get('Content-Length')).toBe('4');
    expect(part.headers.get('Content-Disposition')).toBe('attachment');
    expect(await part.text()).toBe('CDEF');

    const tail = await load(url, { headers: { Range: 'bytes=-3' } });
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe('HIJ');

    const open = await load(url, { headers: { Range: 'bytes=7-' } });
    expect(open.status).toBe(206);
    expect(await open.text()).toBe('HIJ');

    const beyond = await load(url, { headers: { Range: 'bytes=50-' } });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('Content-Range')).toBe(`bytes */${FILM.length}`);
    expect(beyond.headers.get('Content-Security-Policy')).toContain('sandbox');
    // The download's own headers, no body and no type
    const etag = part.headers.get('ETag');
    expect(etag).toMatch(/^".+"$/);
    for (const [name, value] of [
      ['ETag', etag],
      ['Last-Modified', part.headers.get('Last-Modified')],
      ['Accept-Ranges', 'bytes'],
      ['Cache-Control', 'private, no-store'],
      ['Content-Disposition', 'attachment'],
      ['X-Content-Type-Options', 'nosniff'],
      ['Content-Length', '0'],
    ] as const) {
      expect({ [name]: beyond.headers.get(name) }).toEqual({ [name]: value });
    }
    expect(beyond.headers.get('Content-Type')).toBeNull();
    expect(await beyond.text()).toBe('');

    // Several ranges, another unit, a reversed range: the whole film
    for (const range of ['bytes=0-1,4-5', 'items=0-1', 'bytes=5-2']) {
      const whole = await load(url, { headers: { Range: range } });
      expect(whole.status).toBe(200);
      expect(await whole.text()).toBe(FILM);
    }
  });

  it('honours a matching If-Range and sends the whole film for a stale one', async () => {
    const url = await issuedUrl();
    const first = await load(url, { headers: { Range: 'bytes=0-1' } });
    const etag = first.headers.get('ETag') as string;
    const lastModified = first.headers.get('Last-Modified') as string;
    await first.text();
    for (const ifRange of [etag, lastModified]) {
      const same = await load(url, { headers: { Range: 'bytes=0-1', 'If-Range': ifRange } });
      expect(same.status).toBe(206);
      expect(await same.text()).toBe('AB');
    }
    for (const ifRange of ['"0000"', `"0000", ${etag}`, `W/${etag}`, 'not-a-validator', '']) {
      const stale = await load(url, { headers: { Range: 'bytes=0-1', 'If-Range': ifRange } });
      expect(stale.status).toBe(200);
      expect(await stale.text()).toBe(FILM);
    }
  });

  it('refuses anything but a same-origin video request (navigation, script, cross-site)', async () => {
    expect.hasAssertions();
    const url = await issuedUrl();
    await expectRefused(await load(url, { fetchMetadata: null }));
    for (const fetchMetadata of [
      { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': 'same-origin' },
      { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'same-origin' },
      { 'Sec-Fetch-Dest': 'script', 'Sec-Fetch-Site': 'same-origin' },
      { 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Site': 'same-origin' },
      { 'Sec-Fetch-Dest': 'audio', 'Sec-Fetch-Site': 'same-origin' },
      { 'Sec-Fetch-Dest': 'video', 'Sec-Fetch-Site': 'same-site' },
      { 'Sec-Fetch-Dest': 'video', 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Dest': 'video', 'Sec-Fetch-Site': 'none' },
      { 'Sec-Fetch-Dest': 'video' },
      { 'Sec-Fetch-Dest': 'VIDEO', 'Sec-Fetch-Site': 'same-origin' },
    ]) {
      await expectRefused(await load(url, { fetchMetadata }));
    }
  });

  it('refuses any query parameter beside the one address, and two addresses', async () => {
    expect.hasAssertions();
    const url = await issuedUrl();
    const query = url.split('?')[1] as string;
    await expectRefused(await load(`${url}&domain=links.example.com`));
    await expectRefused(await load(`${url}&${query}`));
    await expectRefused(await load(`${url}&prefix=films/`));
    await expectRefused(await load(`${url}&media`));
    await expectRefused(await load(`${filmPath}?x=1&${query}`));
  });

  it('refuses an expired, altered or other-object address', async () => {
    expect.hasAssertions();
    const url = await issuedUrl();
    const [path, query] = url.split('?media=') as [string, string];
    // The MAC's first character carries six bits of the MAC: any change is a change
    const parts = query.split('.');
    const mac = parts[3] as string;
    parts[3] = `${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`;
    await expectRefused(await load(`${path}?media=${parts.join('.')}`));
    await expectRefused(
      await load(`${filmPath}?media=${await tokenFor({ nowMs: Date.now() - 121_000 })}`),
    );
    await expectRefused(await load(`${filmPath}?media=not-a-token`));
    await expectRefused(await load(`${filmPath}?media=`));
    // Issued for the film, presented on another object of the same bucket
    await env.FILES_BUCKET.put('films/other.mp4', FILM, {
      httpMetadata: { contentType: 'video/mp4' },
    });
    await expectRefused(await load(`/api/storage/files/objects/films/other.mp4?media=${query}`));
    // ...or the same key in another bucket
    await env.ASSETS_BUCKET.put(FILM_KEY, FILM, { httpMetadata: { contentType: 'video/mp4' } });
    await expectRefused(await load(`/api/storage/assets/objects/${FILM_KEY}?media=${query}`));
    // ...or a token signed with another key (another environment's)
    const { token: foreign } = await issueMediaToken(
      'another-environment-key',
      {
        bucket: 'files',
        key: FILM_KEY,
        version: (await env.FILES_BUCKET.head(FILM_KEY))?.version as string,
      },
      Date.now(),
    );
    resetMediaKeyForTesting();
    await expectRefused(await load(`${filmPath}?media=${foreign}`));
  });

  it('accepts an address checked a few seconds behind the issuer, within the grace', async () => {
    const fromTheFuture = await tokenFor({ nowMs: Date.now() + 4_000 });
    const res = await load(`${filmPath}?media=${fromTheFuture}`);
    expect(res.status).toBe(200);
    await res.text();
    await expectRefused(
      await load(`${filmPath}?media=${await tokenFor({ nowMs: Date.now() + 30_000 })}`),
    );
  });

  it('refuses an address for bifrost-backups, a bucket outside the catalogue', async () => {
    expect.hasAssertions();
    await env.BACKUP_BUCKET.put(FILM_KEY, FILM, { httpMetadata: { contentType: 'video/mp4' } });
    const token = await tokenFor({
      bucket: 'bifrost-backups',
      version: (await env.BACKUP_BUCKET.head(FILM_KEY))?.version as string,
    });
    await expectRefused(
      await load(`/api/storage/bifrost-backups/objects/${FILM_KEY}?media=${token}`),
    );
  });

  it('names one R2 version: a replacement, even of the same bytes, refuses it', async () => {
    expect.hasAssertions();
    const url = await issuedUrl();
    // The same bytes again: a new version, same etag
    const before = await env.FILES_BUCKET.head(FILM_KEY);
    await env.FILES_BUCKET.put(FILM_KEY, FILM, { httpMetadata: { contentType: 'video/mp4' } });
    const after = await env.FILES_BUCKET.head(FILM_KEY);
    expect(after?.etag).toBe(before?.etag);
    expect(after?.version).not.toBe(before?.version);
    await expectRefused(await load(url));
  });

  it('refuses an object that is no longer a film, or grew past 250 MB, at the same version', async () => {
    expect.hasAssertions();
    const grant: MediaGrant = { bucket: 'files', key: FILM_KEY, version: 'version-a' };
    for (const bucket of [
      storedFilm({ httpMetadata: { contentType: 'text/html' } }),
      storedFilm({ size: PREVIEW_SOURCE_MAX_BYTES + 1 }),
    ]) {
      await expectRefused(
        await storageRouter(grant).fetch(new Request(`${ORIGIN}${filmPath}`), {
          ...testEnv,
          FILES_BUCKET: bucket,
        } as unknown as Bindings),
      );
      expect(bucket.get).not.toHaveBeenCalled();
    }
  });

  it('refuses with the fixed answer once the object is deleted', async () => {
    expect.hasAssertions();
    const url = await issuedUrl();
    await env.FILES_BUCKET.delete(FILM_KEY);
    await expectRefused(await load(url));
    // A HEAD answer has no body: the same 403
    const head = await load(url, { method: 'HEAD' });
    expect(head.status).toBe(403);
    expect(await head.text()).toBe('');
  });

  it('is accepted on the download path only, for GET and HEAD only', async () => {
    expect.hasAssertions();
    const token = await tokenFor();
    await expectRefused(await load(`/api/storage/files/meta/${FILM_KEY}?media=${token}`));
    await expectRefused(await load(`/api/routes?media=${token}`));
    await expectRefused(await load(`/api/storage/files/objects/%E0%A4%A?media=${token}`));
    for (const method of ['DELETE', 'PUT', 'POST']) {
      await expectRefused(await load(`${filmPath}?media=${token}`, { method }));
    }
    expect(await env.FILES_BUCKET.head(FILM_KEY)).not.toBeNull();
  });

  it('still needs the admin key: an address alone is not a credential', async () => {
    const url = await issuedUrl();
    const res = await load(url, { headers: { 'X-No-Key': '1' } });
    expect(res.status).toBe(401);
    const wrong = await load(url, { headers: { 'X-Admin-Key': 'wrong-key' } });
    expect(wrong.status).toBe(401);
    await res.text();
    await wrong.text();
  });

  it('never writes the token, the key or the URL into a log line, refused or served', async () => {
    const lines: string[] = [];
    for (const method of ['log', 'warn', 'error', 'info'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      });
    }
    const url = await issuedUrl();
    const token = url.split('?media=')[1] as string;
    const marked = `m1.${Math.floor(Date.now() / 1000) + 60}.TUFSS0VELVRPS0VO.MARKEDTOKENMARKEDTOKENMARKEDTOKENMARKEDTOK`;
    for (const address of [url, `${filmPath}?media=${marked}`]) {
      const res = await load(address, { headers: { Range: 'bytes=0-1' } });
      await res.text();
    }
    const joined = lines.join('\n');
    expect(joined).toContain('media-address-refused');
    expect(joined).not.toContain(token);
    expect(joined).not.toContain('MARKEDTOKEN');
    expect(joined).not.toContain('TUFSS0VELVRPS0VO');
    expect(joined).not.toContain('20261128-film');
    expect(joined).not.toContain('media=');
  });
});

describe('Range on the keyed download', () => {
  it('serves a range, honours a matching If-Range, and ignores a stale one', async () => {
    const part = await send(filmPath, { headers: { Range: 'bytes=0-1' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('AB');
    expect(part.headers.get('Content-Disposition')).toBe('attachment');
    expect(part.headers.get('X-Content-Type-Options')).toBe('nosniff');
    // No media hardening beyond the download's own headers
    expect(part.headers.get('Content-Security-Policy') ?? '').not.toContain('sandbox');
    const etag = part.headers.get('ETag') as string;
    const lastModified = part.headers.get('Last-Modified') as string;

    for (const ifRange of [etag, lastModified]) {
      const same = await send(filmPath, { headers: { Range: 'bytes=0-1', 'If-Range': ifRange } });
      expect(same.status).toBe(206);
      await same.text();
    }

    // A stale validator, or a list (If-Range takes one): the whole object,
    // even for an unsatisfiable range
    for (const [range, ifRange] of [
      ['bytes=0-1', '"0000"'],
      ['bytes=99-', '"0000"'],
      ['bytes=0-1', `"0000", ${etag}`],
    ] as const) {
      const stale = await send(filmPath, { headers: { Range: range, 'If-Range': ifRange } });
      expect(stale.status).toBe(200);
      expect(await stale.text()).toBe(FILM);
    }
    const unsatisfiable = await send(filmPath, { headers: { Range: 'bytes=99-' } });
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('Content-Range')).toBe(`bytes */${FILM.length}`);
    // A keyed 416 carries the download's own headers, without the media sandbox
    expect(unsatisfiable.headers.get('ETag')).toBe(etag);
    expect(unsatisfiable.headers.get('Last-Modified')).toBe(lastModified);
    expect(unsatisfiable.headers.get('Accept-Ranges')).toBe('bytes');
    expect(unsatisfiable.headers.get('Cache-Control')).toBe('private, no-store');
    expect(unsatisfiable.headers.get('Content-Disposition')).toBe('attachment');
    expect(unsatisfiable.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(unsatisfiable.headers.get('Content-Length')).toBe('0');
    expect(unsatisfiable.headers.get('Content-Security-Policy') ?? '').not.toContain('sandbox');
    await unsatisfiable.text();
  });

  it('answers a plain download whole with the validators and no cache', async () => {
    const res = await send(filmPath);
    expect(res.status).toBe(200);
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Last-Modified')).toMatch(/ GMT$/);
    expect(res.headers.get('Content-Length')).toBe(String(FILM.length));
    expect(await res.text()).toBe(FILM);
  });

  it('serves the whole object for a Range it does not use, and HEAD from metadata', async () => {
    for (const range of ['bytes=0-1,4-5', 'items=0-1', 'bytes=5-2']) {
      const res = await send(filmPath, { headers: { Range: range } });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(FILM);
    }
    const head = await send(filmPath, { method: 'HEAD', headers: { Range: 'bytes=0-1' } });
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Length')).toBe(String(FILM.length));
    expect(await head.text()).toBe('');
  });

  it('answers 400 for an invalid key and 404 for a range or a HEAD on a missing object', async () => {
    const bad = await send(`/api/storage/files/objects/${encodeURIComponent('../secret.mp4')}`);
    expect(bad.status).toBe(400);
    await bad.text();
    for (const method of ['GET', 'HEAD']) {
      const res = await send('/api/storage/files/objects/missing.mp4', {
        method,
        headers: { Range: 'bytes=0-1' },
      });
      expect(res.status).toBe(404);
      await res.text();
    }
  });
});

describe('the download when the object changes between its two reads', () => {
  const STORED = {
    etag: 'etag-a',
    httpEtag: '"etag-a"',
    version: 'version-a',
    size: FILM.length,
    uploaded: new Date('2026-11-26T00:00:00Z'),
    httpMetadata: { contentType: 'video/mp4' },
  };

  /**
   * A bucket whose head sees version a and whose ranged read gets `sliced`
   * (another version, or nothing); a whole read gets `whole`.
   */
  function racingBucket(
    whole: string | null,
    sliced: 'other-version' | 'gone',
    head: Partial<typeof STORED> = {},
  ) {
    const cancelled = vi.fn<() => Promise<void>>(async () => {});
    return {
      cancelled,
      head: vi.fn<() => Promise<unknown>>(async () => ({ ...STORED, ...head })),
      get: vi.fn<(key: string, options?: { range?: unknown }) => Promise<unknown>>(
        async (_key, options) => {
          if (options?.range) {
            if (sliced === 'gone') return null;
            return {
              ...STORED,
              version: 'version-b',
              body: { cancel: cancelled } as unknown as ReadableStream,
            };
          }
          if (whole === null) return null;
          return {
            ...STORED,
            version: 'version-b',
            size: whole.length,
            body: new Response(whole).body,
          };
        },
      ),
    };
  }

  const grant: MediaGrant = { bucket: 'files', key: FILM_KEY, version: 'version-a' };

  it('drops the slice of another version and serves a keyed request the new one whole', async () => {
    const bucket = racingBucket('NEW VERSION', 'other-version');
    const res = await get(bucket);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Range')).toBeNull();
    expect(await res.text()).toBe('NEW VERSION');
    expect(bucket.cancelled).toHaveBeenCalledTimes(1);
  });

  it('answers a keyed request 404 when the object is gone at either read', async () => {
    expect((await get(racingBucket('x', 'gone'))).status).toBe(404);
    expect((await get(racingBucket(null, 'other-version'))).status).toBe(404);
  });

  it('refuses an address when the version read is not its own, cancelling the body', async () => {
    expect.hasAssertions();
    const bucket = racingBucket('NEW', 'other-version');
    await expectRefused(await get(bucket, grant));
    expect(bucket.cancelled).toHaveBeenCalledTimes(1);
    // Gone at the read: the same refusal, never a 404 naming the key
    await expectRefused(await get(racingBucket('NEW', 'gone'), grant));
    // A whole read of another version
    await expectRefused(await get(racingBucket('NEW', 'gone'), grant, {}));
  });

  /** A film replaced by a shorter object after `head`: R2 rejects the range. */
  function shrinkingBucket(
    after: { size: number } | null,
    // R2's own error for a range past the end (as the runtime throws it)
    failure: Error = new Error('get: The requested range is not satisfiable (10039)'),
  ) {
    const heads = [STORED, after && { ...STORED, version: 'version-b', size: after.size }];
    return {
      head: vi.fn<() => Promise<unknown>>(async () => heads.shift() ?? null),
      get: vi.fn<(key: string, options?: { range?: unknown }) => Promise<unknown>>(
        async (_key, options) => {
          if (options?.range) throw failure;
          return { ...STORED, version: 'version-b', size: 3, body: new Response('NEW').body };
        },
      ),
    };
  }

  it('judges a keyed range R2 rejects again on what is there now: 416, or the whole object', async () => {
    const beyond = await get(shrinkingBucket({ size: 3 }), undefined, { Range: 'bytes=5-8' });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('Content-Range')).toBe('bytes */3');
    const within = await get(shrinkingBucket({ size: 3 }), undefined, { Range: 'bytes=0-1' });
    expect(within.status).toBe(200);
    expect(await within.text()).toBe('NEW');
    const gone = await get(shrinkingBucket(null), undefined, { Range: 'bytes=5-8' });
    expect(gone.status).toBe(404);
    await gone.text();
  });

  it('answers any other read failure 503 on both paths: never a refusal, never a fallback', async () => {
    for (const withGrant of [undefined, grant]) {
      const outage = shrinkingBucket({ size: 3 }, new Error('get: Internal error (10001)'));
      const res = await get(outage, withGrant, { Range: 'bytes=0-1' });
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe('STORE_OP_FAILED');
    }
    // A whole read through an address fails the same way
    const whole = {
      head: vi.fn<() => Promise<unknown>>(async () => STORED),
      get: vi.fn<() => Promise<unknown>>(async () => {
        throw new TypeError('network connection lost');
      }),
    };
    const res = await get(whole, grant, {});
    expect(res.status).toBe(503);
    await res.text();
  });

  it('answers 503 when the first metadata read fails, on every path', async () => {
    for (const [withGrant, method, headers] of [
      [undefined, 'GET', { Range: 'bytes=0-1' }],
      [undefined, 'HEAD', {}],
      [grant, 'GET', { Range: 'bytes=0-1' }],
      [grant, 'GET', {}],
      [grant, 'HEAD', {}],
    ] as const) {
      const bucket = failingHead();
      const res = await storageRouter(withGrant).fetch(
        new Request(`${ORIGIN}${filmPath}`, { method, headers }),
        { ...testEnv, FILES_BUCKET: bucket } as unknown as Bindings,
      );
      expect(res.status).toBe(503);
      expect(bucket.get).not.toHaveBeenCalled();
      await res.text();
    }
  });

  it('answers 503 when the recovery read or a whole read fails', async () => {
    // R2 refuses the range, then the recovery metadata read fails
    const heads = [STORED];
    const recovery = {
      head: vi.fn<() => Promise<unknown>>(async () => {
        const next = heads.shift();
        if (!next) throw new Error('head: Internal error (10001)');
        return next;
      }),
      get: vi.fn<() => Promise<unknown>>(async () => {
        throw new Error('get: The requested range is not satisfiable (10039)');
      }),
    };
    const res = await get(recovery, undefined, { Range: 'bytes=5-8' });
    expect(res.status).toBe(503);
    await res.text();
    // A plain keyed download whose one read fails
    const whole = {
      head: vi.fn<() => Promise<unknown>>(async () => STORED),
      get: vi.fn<() => Promise<unknown>>(async () => {
        throw new TypeError('network connection lost');
      }),
    };
    const plain = await get(whole, undefined, {});
    expect(plain.status).toBe(503);
    const body = (await plain.json()) as { error: string };
    expect(body.error).toBe('STORE_OP_FAILED');
  });

  it('refuses an address whose range R2 rejects (the object is not its version)', async () => {
    expect.hasAssertions();
    await expectRefused(await get(shrinkingBucket({ size: 3 }), grant, { Range: 'bytes=5-8' }));
  });

  it('refuses a grant for another object or with no binding', async () => {
    expect.hasAssertions();
    await expectRefused(await get(racingBucket('NEW', 'gone'), { ...grant, key: 'films/x.mp4' }));
    const unbound = await storageRouter(grant).fetch(new Request(`${ORIGIN}${filmPath}`), {
      ...testEnv,
      FILES_BUCKET: undefined,
    } as unknown as Bindings);
    await expectRefused(unbound);
  });
});
