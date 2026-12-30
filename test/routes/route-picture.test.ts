/**
 * A picture of the file on a link's card, through the Admin API: which links may name one,
 * when it goes, and that one that is gone never stands in the way of an edit.
 */
import { env } from 'cloudflare:test';
import {
  AUTOMATIC_PICTURE_DOMAINS,
  automaticPictureKey,
  PREVIEW_NONE_ERROR,
  PREVIEW_TITLE_REQUIRED_ERROR,
} from '@bifrost/shared';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminRoutes } from '../../src/routes/admin';
import {
  PREVIEW_IMAGE_NOT_FOUND,
  PREVIEW_PICTURE_NO_CARD,
  PREVIEW_PICTURE_OTHER_BUCKET,
} from '../../src/routes/route-preview-image';
import type { AppEnv } from '../../src/types';
import {
  clearAllRoutes,
  clearR2,
  createAuditLogsTable,
  createSettlingExecutionContext,
} from '../helpers';
import { jpegBytes, pngBytes } from '../image-bytes';
import { useAutomaticCards, useAutomaticPictures, usePreviewBuckets } from '../link-preview-config';

usePreviewBuckets();
const allowPictures = useAutomaticPictures();
const giveCards = useAutomaticCards();

const DOMAIN = 'links.example.com';
/** Pictures are allowed there, but a card needs a title. */
const PLAIN = 'user1.example.com';
/** No picture is allowed there. */
const OTHER = 'user2.example.com';
const IMAGE_KEY = 'previews/chosen.png';
const FILE = 'docs/briefing.pdf';
const IMAGE = jpegBytes(1200, 630);
let KEY = '';

interface Answer {
  success: boolean;
  error?: string;
  data?: Record<string, unknown>;
  details?: unknown;
}
async function call(method: string, path: string, body?: object) {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await new Hono<AppEnv>().route('/api', adminRoutes).fetch(
    new Request(`https://bifrost.example.com/api${path}`, {
      method,
      headers: {
        'X-Admin-Key': 'test-api-key-12345', // gitleaks:allow
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com' },
    ctx,
  );
  await settled();
  return { status: response.status, body: (await response.json()) as Answer };
}
const create = (route: object, domain = DOMAIN) => call('POST', `/routes?domain=${domain}`, route);
const update = (path: string, patch: object, domain = DOMAIN) =>
  call('PUT', `/routes?domain=${domain}&path=${encodeURIComponent(path)}`, patch);
const migrate = (oldPath: string, newPath: string, patch?: object) =>
  call(
    'POST',
    `/routes/migrate?domain=${DOMAIN}&oldPath=${oldPath}&newPath=${encodeURIComponent(newPath)}`,
    patch,
  );
const drop = (path: string) => call('DELETE', `/routes?domain=${DOMAIN}&path=${path}`);
const seed = (routes: object[]) => call('POST', `/routes/seed?domain=${DOMAIN}`, { routes });
const stored = async (path = '/briefing', domain = DOMAIN) =>
  JSON.parse((await env.ROUTES.get(`${domain}:${path}`)) ?? '{}') as Record<string, unknown>;
const previewFields = async (path?: string, domain?: string) =>
  Object.fromEntries(
    Object.entries(await stored(path, domain)).filter(([key]) => key.startsWith('preview')),
  );
const isThere = async (key = KEY) => (await env.FILES_BUCKET.head(key)) !== null;
const fileRoute = (change: object = {}) => ({
  path: '/briefing',
  type: 'r2',
  target: FILE,
  ...change,
});
const picture = () => ({ previewImageBucket: 'files', previewImageKey: KEY });
const measured = () => ({ ...picture(), previewImageWidth: 1200, previewImageHeight: 630 });
const chosen = { previewImageBucket: 'files', previewImageKey: IMAGE_KEY };
const putPicture = () => env.FILES_BUCKET.put(KEY, IMAGE);

beforeAll(createAuditLogsTable);
beforeEach(async () => {
  giveCards(DOMAIN);
  allowPictures(DOMAIN, PLAIN);
  await env.DB.prepare('DELETE FROM audit_logs').run();
  await clearAllRoutes();
  await clearR2();
  const file = await env.FILES_BUCKET.put(FILE, 'report');
  KEY = await automaticPictureKey(file?.etag ?? '', '#FFFFFF', IMAGE.slice().buffer);
  await env.FILES_BUCKET.put(IMAGE_KEY, pngBytes(1200, 630));
  await putPicture();
});
afterEach(() => vi.restoreAllMocks());

describe('naming one', () => {
  it('needs no title, and is measured like any image', async () => {
    expect((await create(fileRoute(picture()))).status).toBe(201);
    expect(await previewFields()).toEqual(measured());
    expect(await create(fileRoute({ path: '/b', ...chosen }))).toMatchObject({
      status: 400,
      body: { error: PREVIEW_TITLE_REQUIRED_ERROR },
    });
    expect(
      await create(fileRoute({ path: '/b', ...picture(), previewMode: 'none' })),
    ).toMatchObject({ status: 400, body: { error: PREVIEW_NONE_ERROR } });
  });

  it('is refused where the link has no card, or its domain shows no pictures', async () => {
    const refused = { status: 400, body: { error: PREVIEW_PICTURE_NO_CARD } };
    expect(await create(fileRoute(picture()), PLAIN)).toMatchObject(refused);
    const titled = { previewTitle: 'T', ...picture() };
    expect((await create(fileRoute(titled), PLAIN)).status).toBe(201);
    expect(await create(fileRoute(titled), OTHER)).toMatchObject(refused);
    // As shipped
    (AUTOMATIC_PICTURE_DOMAINS as string[]).length = 0;
    expect(await create(fileRoute({ path: '/b', ...titled }))).toMatchObject(refused);
  });

  it('a new one that is not there is refused; one the link names already is left out', async () => {
    await create(fileRoute(picture()));
    const { data } = (await call('GET', `/routes?domain=${DOMAIN}&path=/briefing`)).body;
    await env.FILES_BUCKET.delete(KEY);
    expect(await create(fileRoute({ path: '/b', ...picture() }))).toMatchObject({
      status: 400,
      body: { error: PREVIEW_IMAGE_NOT_FOUND },
    });
    // An edit that says nothing of it leaves the name where it is
    expect((await update('/briefing', { cacheControl: 'no-store' })).status).toBe(200);
    expect(await previewFields()).toEqual(measured());
    // The whole link sent back, as it was read
    const whole = await update('/briefing', { ...data, cacheControl: 'no-cache' });
    expect(whole.status).toBe(200);
    expect(await previewFields()).toEqual({});
    expect(await stored()).toMatchObject({ cacheControl: 'no-cache' });
  });
});

describe('it goes with', () => {
  it('its own fields, or a cleared title unless the same request names it', async () => {
    const text = { previewTitle: 'T', previewDescription: 'D' };
    await create(fileRoute({ ...text, ...picture(), previewVideoWidth: 1, previewVideoHeight: 1 }));
    const patch = { previewTitle: '', previewDescription: 'E', ...picture() };
    expect((await update('/briefing', patch)).status).toBe(200);
    expect(await previewFields()).toEqual(measured());
    await update('/briefing', { previewImageKey: '' });
    expect([await previewFields(), await isThere()]).toEqual([{}, false]);
    await putPicture();
    await update('/briefing', { ...text, ...picture() });
    await update('/briefing', { previewTitle: '' });
    expect([await previewFields(), await isThere()]).toEqual([{}, false]);
  });

  it.each<[string, object, boolean]>([
    ['another setting', { cacheControl: 'no-store' }, true],
    ['the same file again', { target: FILE, bucket: 'files' }, true],
    ['another file', { target: 'docs/other.pdf' }, false],
    ['another type', { type: 'redirect', target: 'https://example.com' }, false],
    ['no card', { previewMode: 'none' }, false],
  ])('%s: kept or not', async (_label, patch, isKept) => {
    await create(fileRoute(picture()));
    expect((await update('/briefing', patch)).status).toBe(200);
    const { previewMode: _mode, ...fields } = await previewFields();
    expect(fields).toEqual(isKept ? measured() : {});
    expect(await isThere()).toBe(isKept);
  });

  it('a move to a wildcard, and a transfer to a domain where it has no card', async () => {
    await create(fileRoute(picture()));
    expect((await migrate('/briefing', '/kept')).status).toBe(200);
    expect([await previewFields('/kept'), await isThere()]).toEqual([measured(), true]);
    await create(fileRoute({ path: '/all', ...picture() }));
    expect((await migrate('/all', '/all/*')).status).toBe(200);
    expect([await previewFields('/all/*'), await isThere()]).toEqual([{}, true]);
    const move = { path: '/kept', fromDomain: DOMAIN, toDomain: PLAIN };
    expect((await call('POST', '/routes/transfer', move)).status).toBe(200);
    expect([await previewFields('/kept', PLAIN), await isThere()]).toEqual([{}, false]);
  });

  it('a transfer by the address of the link, not by one inside its record', async () => {
    giveCards(PLAIN);
    await create(fileRoute(picture()));
    // Written past the API: a wildcard has no card
    const record = { ...(await stored()), path: '/all/*', domain: OTHER };
    await env.ROUTES.put(`${DOMAIN}:/briefing`, JSON.stringify(record));
    const move = { path: '/briefing', fromDomain: DOMAIN, toDomain: PLAIN };
    expect((await call('POST', '/routes/transfer', move)).status).toBe(200);
    expect([await previewFields('/briefing', PLAIN), await isThere()]).toEqual([measured(), true]);
  });

  it('the link, unless another one names or serves it', async () => {
    await create(fileRoute(picture()));
    await create(fileRoute({ path: '/other', ...picture() }));
    await create({ path: '/itself', type: 'r2', bucket: 'files', target: KEY });
    await drop('/briefing');
    expect(await isThere()).toBe(true);
    await drop('/other');
    expect(await isThere()).toBe(true);
    await drop('/itself');
    // Nobody named it any more, so nothing asked again: it goes with its file
    expect(await isThere()).toBe(true);
    await create(fileRoute({ path: '/last', ...picture() }));
    await drop('/last');
    expect(await isThere()).toBe(false);
  });

  it('an image somebody chose is never deleted with a link', async () => {
    await create(fileRoute({ previewTitle: 'T', ...chosen }));
    await update('/briefing', { previewImageKey: '' });
    await update('/briefing', { ...chosen });
    await drop('/briefing');
    expect(await isThere(IMAGE_KEY)).toBe(true);
  });
});

describe('the look at who uses it', () => {
  it('a list that still shows the link as it was keeps nothing', async () => {
    await create(fileRoute(picture()));
    const before = await env.ROUTES.get(`${DOMAIN}:/briefing`);
    const get = env.ROUTES.get.bind(env.ROUTES) as (...args: unknown[]) => Promise<unknown>;
    const put = env.ROUTES.put.bind(env.ROUTES);
    let isWritten = false;
    vi.spyOn(env.ROUTES, 'put').mockImplementation(async (...args) => {
      await put(...args);
      isWritten = true;
    });
    const key = `${DOMAIN}:/briefing`;
    vi.spyOn(env.ROUTES, 'get').mockImplementation((async (...args: unknown[]) => {
      const answer = await get(...args);
      if (!isWritten) return answer;
      if (answer instanceof Map) {
        return new Map([...answer].map(([name, text]) => [name, name === key ? before : text]));
      }
      return args[0] === key ? before : answer;
    }) as never);
    await update('/briefing', { previewImageKey: '' });
    expect(await isThere()).toBe(false);
  });

  it('named again by the very link before the next try, it stays', async () => {
    await create(fileRoute(picture()));
    vi.spyOn(env.FILES_BUCKET, 'delete').mockRejectedValueOnce(new Error('R2 is away'));
    vi.spyOn(scheduler, 'wait').mockImplementationOnce(async () => {
      const link = { ...(await stored()), ...measured(), updatedAt: Date.now() + 1 };
      await env.ROUTES.put(`${DOMAIN}:/briefing`, JSON.stringify(link));
    });
    await update('/briefing', { previewImageKey: '' });
    expect(await isThere()).toBe(true);
  });

  it('one that cannot be removed is recorded, not as one whose file is gone', async () => {
    await create(fileRoute(picture()));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(scheduler, 'wait').mockResolvedValue(undefined);
    vi.spyOn(env.FILES_BUCKET, 'delete').mockRejectedValue(new Error('R2 is away'));
    await update('/briefing', { previewImageKey: '' });
    const { results } = await env.DB.prepare(
      "SELECT details FROM audit_logs WHERE action = 'r2_delete'",
    ).all<{ details: string }>();
    expect(results.map(({ details }) => JSON.parse(details))).toEqual([
      { automatic: true, bucket: 'files', key: KEY, unconfirmed: true },
    ]);
  });
});

const remove = () => call('DELETE', `/storage/files/objects/${encodeURIComponent(KEY)}`);

describe('a picture from another bucket than the file', () => {
  it('is refused, by create, update and move; a seed comes without it', async () => {
    await env.ASSETS_BUCKET.put(KEY, IMAGE);
    const elsewhere = { ...picture(), previewImageBucket: 'assets' };
    const refused = { status: 400, body: { error: PREVIEW_PICTURE_OTHER_BUCKET } };
    expect(await create(fileRoute(elsewhere))).toMatchObject(refused);
    await create(fileRoute());
    expect(await update('/briefing', elsewhere)).toMatchObject(refused);
    expect(await migrate('/briefing', '/moved', elsewhere)).toMatchObject(refused);
    const routes = [fileRoute({ path: '/seeded', ...elsewhere })];
    const seeded = await call('POST', `/routes/seed?domain=${DOMAIN}`, { routes });
    expect(seeded.status).toBe(200);
    expect([await previewFields(), await previewFields('/seeded')]).toEqual([{}, {}]);
    await env.ASSETS_BUCKET.delete(KEY);
  });
});

describe('deleting it in Storage', () => {
  it('is refused while a link shows it, not while one only names it', async () => {
    await create(fileRoute(picture()));
    expect(await remove()).toMatchObject({
      status: 409,
      body: { error: 'STORE_PREVIEW_IMAGE_IN_USE' },
    });
    // Its file is another one by now: the card shows the default image
    await env.FILES_BUCKET.put(FILE, 'another report');
    expect((await remove()).status).toBe(200);
    expect(await previewFields()).toEqual(measured());
  });
});

describe('a seed', () => {
  it('whose picture is not there makes the link without it', async () => {
    const gone = { ...picture(), previewImageKey: KEY.replace(/v2-.{4}/, 'v2-ffff') };
    expect((await seed([fileRoute({ ...gone, cacheControl: 'no-store' })])).status).toBe(200);
    expect(await previewFields()).toEqual({});
    expect(await stored()).toMatchObject({ cacheControl: 'no-store' });
    // One that is there but is no image is a mistake to be told, not left out
    await env.FILES_BUCKET.put(KEY, 'no image');
    expect((await seed([fileRoute({ path: '/c', ...picture() })])).status).toBe(400);
    // An image somebody chose is refused as before
    const missing = { previewTitle: 'T', ...chosen, previewImageKey: 'previews/not-there.png' };
    expect((await seed([fileRoute({ path: '/b', ...missing })])).status).toBe(400);
  });
});
