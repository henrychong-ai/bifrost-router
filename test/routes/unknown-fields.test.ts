/**
 * A write refuses what it does not know, and a link that was read can be sent
 * back whole. Through the whole Worker. Every write of the Admin API is taken
 * from the router's own table, so a new one is covered as soon as it is mounted.
 */
import { env } from 'cloudflare:test';
import { EdgeRouterClient } from '@bifrost/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../../src/index';
import { adminRoutes } from '../../src/routes/admin';
import type { Bindings } from '../../src/types';
import {
  clearAllRoutes,
  clearR2,
  createAuditLogsTable,
  createFileCommentsTable,
  createSettlingExecutionContext,
  seedR2Object,
} from '../helpers';

const DOMAIN = 'links.example.com';
const OTHER = 'secondary.example.net';
const KEY = 'test-api-key-12345'; // gitleaks:allow — the vitest binding
const FILES = env.FILES_BUCKET as R2Bucket;

async function send(request: Request): Promise<Response> {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    request,
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com' } as unknown as Bindings,
    ctx,
  );
  // Read whole, so nothing is left open once the test ends
  const body = await response.arrayBuffer();
  await settled();
  return new Response(body.byteLength > 0 ? body : null, response);
}

async function call(method: string, path: string, body?: unknown) {
  const form = body instanceof FormData;
  const response = await send(
    new Request(`https://bifrost.example.com/api${path}`, {
      method,
      headers: {
        'X-Admin-Key': KEY,
        ...(body !== undefined && !form && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: form ? body : JSON.stringify(body) }),
    }),
  );
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') ? JSON.parse(text) : { text } };
}
const unknown = (what: string, kind = 'field') => ({
  status: 400,
  body: {
    success: false,
    error: 'UNKNOWN_FIELD',
    message: `Unknown ${kind}: ${what}. Nothing was changed.`,
  },
});
const invalid = (message: string) => ({
  status: 400,
  body: { success: false, error: 'INVALID_FIELD', message: `${message} Nothing was changed.` },
});
const stored = (path: string, domain = DOMAIN) => env.ROUTES.get(`${domain}:${path}`, 'json');
const link = (path: string, change: object = {}) => ({
  path,
  type: 'redirect',
  target: 'https://example.org/',
  ...change,
});

/** Every write once, its parameters filled in. */
const WRITES = [
  ...new Set(
    adminRoutes.routes
      .filter(({ method }) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method))
      .map(({ method, path }) => `${method} ${path.replace(/:\w+(\{[^}]*\})?\??/g, 'x')}`),
  ),
];
const FORMS = new Set(['POST /storage/x/upload', 'POST /feedback']);
/** The writes that read no body. */
const BODILESS = [
  'DELETE /routes',
  'POST /routes/normalize-case',
  'DELETE /qr/x',
  'DELETE /storage/x/objects/x',
  'POST /storage/x/purge-cache/x',
  'DELETE /feedback/x',
];

beforeEach(async () => {
  await clearAllRoutes();
  await clearR2();
  await createAuditLogsTable();
  await createFileCommentsTable();
});

describe('every write of the Admin API', () => {
  it('is on the list', () => {
    expect(WRITES).toEqual(expect.arrayContaining([...FORMS, ...BODILESS, 'PUT /qr/x']));
    expect(WRITES.length).toBeGreaterThan(18);
  });

  it.each(WRITES)('%s refuses a query parameter it does not know', async write => {
    const [method = '', path = ''] = write.split(' ');
    const body = FORMS.has(write) ? new FormData() : undefined;
    expect(await call(method, `${path}?nonsense=1`, body)).toEqual(
      unknown('nonsense', 'query parameter'),
    );
  });

  /** The parameters a write needs before it reads its body. */
  const NEEDS: Record<string, string> = {
    'POST /routes': `domain=${DOMAIN}`,
    'PUT /routes': `domain=${DOMAIN}&path=/a`,
    'POST /routes/seed': `domain=${DOMAIN}`,
    'POST /routes/migrate': `domain=${DOMAIN}&oldPath=/a&newPath=/b`,
    'POST /qr': `domain=${DOMAIN}`,
    'PUT /qr/x': `domain=${DOMAIN}`,
  };

  // From the router's table too: a new write that ignores a field fails here
  it.each(WRITES.filter(write => !BODILESS.includes(write)))(
    '%s refuses a field it does not know',
    async write => {
      await call('POST', `/routes?domain=${DOMAIN}`, link('/a'));
      await call('POST', `/qr?domain=${DOMAIN}`, {
        id: 'walked',
        type: 'text',
        payload: { text: 'x' },
      });
      await seedR2Object('x', 'abc', 'text/plain');
      const [method = '', path = ''] = write
        .replace('/storage/x/', '/storage/files/')
        .replace('/qr/x', '/qr/walked')
        .split(' ');
      const form = new FormData();
      form.set('nonsense', '1');
      // A seed without its list is told that first
      const body = write === 'POST /routes/seed' ? { routes: [], nonsense: 1 } : { nonsense: 1 };
      expect(
        await call(method, `${path}?${NEEDS[write] ?? ''}`, FORMS.has(write) ? form : body),
      ).toEqual(unknown('nonsense'));
    },
  );

  it.each(BODILESS)('%s refuses a body, and takes an empty object', async write => {
    const [method = '', path = ''] = write.split(' ');
    expect(await call(method, path, { path: '/a' })).toEqual(
      invalid('This operation takes no request body.'),
    );
    expect((await call(method, path, {})).body).not.toMatchObject({ error: 'INVALID_FIELD' });
  });
});

describe('a field a write does not know', () => {
  it('create, update, seed, migrate and transfer: refused by name, nothing written', async () => {
    const at = `domain=${DOMAIN}`;
    expect(await call('POST', `/routes?${at}`, link('/new', { forceDownlaod: true }))).toEqual(
      unknown('forceDownlaod'),
    );
    expect(await stored('/new')).toBeNull();

    expect((await call('POST', `/routes?${at}`, link('/a'))).status).toBe(201);
    const before = await stored('/a');
    expect(await call('PUT', `/routes?${at}&path=/a`, { enabeld: false })).toEqual(
      unknown('enabeld'),
    );
    const move = `/routes/migrate?oldPath=/a&newPath=/b&${at}`;
    expect(await call('POST', move, { targte: 'x' })).toEqual(unknown('targte'));
    const transfer = { path: '/a', fromDomain: DOMAIN, toDomain: OTHER };
    expect(await call('POST', '/routes/transfer', { ...transfer, keep: true })).toEqual(
      unknown('keep'),
    );
    expect(await call('POST', `/routes/seed?${at}`, { routes: [], dryRun: true })).toEqual(
      unknown('dryRun'),
    );
    const seed = await call('POST', `/routes/seed?${at}`, {
      routes: [link('/c'), link('/d', { colour: 'red' })],
    });
    expect(seed).toMatchObject({
      status: 400,
      body: {
        details: [
          {
            path: '/d',
            issues: [
              { code: 'UNKNOWN_FIELD', message: 'Unknown field: colour. Nothing was changed.' },
            ],
          },
        ],
      },
    });
    expect(await stored('/a')).toEqual(before);
    for (const path of ['/b', '/c', '/d']) expect(await stored(path)).toBeNull();
    expect(await stored('/a', OTHER)).toBeNull();
  });

  it('a QR code: also inside its design, its payload and its linked route', async () => {
    const at = `/qr?domain=${DOMAIN}`;
    const code = { id: 'code', type: 'url', payload: { url: 'https://example.org/' } };
    expect(await call('POST', at, { ...code, colour: 'red' })).toEqual(unknown('colour'));
    expect(await call('POST', at, { ...code, design: { colour: 'red' } })).toEqual(
      unknown('design.colour'),
    );
    expect(
      await call('POST', at, { ...code, payload: { url: 'https://example.org/', kind: 1 } }),
    ).toEqual(unknown('payload.kind'));
    expect((await call('GET', `/qr/code?domain=${DOMAIN}`)).status).toBe(404);
    expect((await call('POST', at, code)).status).toBe(201);
    const one = `/qr/code?domain=${DOMAIN}`;
    expect(await call('PUT', one, { descripton: 'x' })).toEqual(unknown('descripton'));
    expect(await call('PUT', one, { payload: { url: 'https://a.example', kind: 1 } })).toEqual(
      unknown('payload.kind'),
    );
    expect(await call('PUT', one, { design: { colour: 'red' } })).toEqual(unknown('design.colour'));
  });

  it('storage and feedback', async () => {
    await seedR2Object('a.txt', 'abc', 'text/plain');
    const settings = await call('PUT', '/storage/files/metadata/a.txt', { cachecontrol: 'x' });
    expect(settings).toEqual(unknown('cachecontrol'));
    const note = await call('PUT', '/storage/files/comment/a.txt', { comment: 'x', by: 'me' });
    expect(note).toEqual(unknown('by'));
    expect(await call('PATCH', '/feedback/some-id', { stauts: 'new' })).toEqual(unknown('stauts'));
  });
});

const upload = (change: (form: FormData) => void) => {
  const form = new FormData();
  form.set('file', new File(['new'], 'a.txt', { type: 'text/plain' }));
  form.set('key', 'a.txt');
  change(form);
  return call('POST', '/storage/files/upload', form);
};

describe('the form of an upload', () => {
  it.each<[string, (form: FormData) => void, unknown]>([
    ['an unknown field', form => form.set('overwite', 'true'), unknown('overwite')],
    [
      'a field sent twice',
      form => form.append('key', 'b.txt'),
      invalid('key was sent more than once.'),
    ],
    [
      'a flag that is neither',
      form => form.set('overwrite', 'TRUE'),
      invalid('overwrite must be true or false.'),
    ],
    ['text for the file', form => form.set('file', 'abc'), invalid('file must be a file.')],
    [
      'a file for the key',
      form => form.set('key', new File(['x'], 'x')),
      invalid('key must be text, not a file.'),
    ],
  ])('refuses %s, and stores nothing', async (_what, change, refusal) => {
    expect(await upload(change)).toEqual(refusal);
    expect((await FILES.list()).objects).toEqual([]);
  });

  it('takes overwrite as false, and an ordinary one', async () => {
    expect((await upload(form => form.set('overwrite', 'false'))).status).toBe(201);
  });
});

describe('a link that was read is sent back whole', () => {
  const FULL = {
    redirect: link('/redirect', {
      statusCode: 301,
      preserveQuery: false,
      cacheControl: 'no-store',
    }),
    proxy: link('/proxy', { type: 'proxy', hostHeader: 'example.org' }),
    r2: link('/file', {
      type: 'r2',
      target: 'a.pdf',
      bucket: 'files',
      forceDownload: true,
      previewTitle: 'Report',
      enabled: false,
    }),
  };

  it.each(Object.entries(FULL))('%s: to an update, a create and a seed', async (_type, route) => {
    const at = `domain=${DOMAIN}`;
    expect((await call('POST', `/routes?${at}`, route)).status).toBe(201);
    const one = (await call('GET', `/routes?${at}&path=${route.path}`)).body.data;
    const listed = (await call('GET', `/routes?${at}`)).body.data.routes[0];
    expect(listed).toMatchObject({ domain: DOMAIN, path: route.path });
    for (const read of [one, listed]) {
      const { createdAt } = (await stored(route.path)) as { createdAt: number };
      const answer = await call('PUT', `/routes?${at}&path=${route.path}`, read);
      expect(answer).toMatchObject({ status: 200, body: { data: route } });
      expect(answer.body.data.createdAt).toBe(createdAt);
      expect(await stored(route.path)).not.toHaveProperty('domain');

      await env.ROUTES.delete(`${DOMAIN}:${route.path}`);
      expect((await call('POST', `/routes?${at}`, { ...read, createdAt: 1 })).status).toBe(201);
      expect(await stored(route.path)).not.toMatchObject({ createdAt: 1 });

      await env.ROUTES.delete(`${DOMAIN}:${route.path}`);
      expect(await call('POST', `/routes/seed?${at}`, { routes: [read] })).toMatchObject({
        status: 200,
        body: { data: { created: 1 } },
      });
    }
  });

  it('a move takes it with its old or its new path', async () => {
    const at = `domain=${DOMAIN}`;
    await call('POST', `/routes?${at}`, link('/a'));
    const read = (await call('GET', `/routes?${at}&path=/a`)).body.data;
    expect((await call('POST', `/routes/migrate?oldPath=/a&newPath=/b&${at}`, read)).status).toBe(
      200,
    );
    const moved = { ...read, path: '/C/' };
    expect((await call('POST', `/routes/migrate?oldPath=/b&newPath=/c&${at}`, moved)).status).toBe(
      200,
    );
  });

  it('not to another link: another domain or path is refused, nothing written', async () => {
    const at = `domain=${DOMAIN}`;
    await call('POST', `/routes?${at}`, link('/a'));
    const read = (await call('GET', `/routes?${at}&path=/a`)).body.data;
    const before = await stored('/a');
    const wrong = invalid('domain is not the domain of this request.');
    expect(await call('PUT', `/routes?${at}&path=/a`, { ...read, domain: OTHER })).toEqual(wrong);
    expect(await call('POST', `/routes?${at}`, link('/b', { domain: OTHER }))).toEqual(wrong);
    const seed = { routes: [link('/b', { domain: OTHER })] };
    expect(await call('POST', `/routes/seed?${at}`, seed)).toMatchObject({
      status: 400,
      body: { details: [{ path: '/b', issues: [{ code: 'INVALID_FIELD' }] }] },
    });
    expect(await call('PUT', `/routes?${at}&path=/a`, { ...read, path: '/b' })).toEqual(
      invalid('path is not the path of this link. To move a link, use a migrate.'),
    );
    expect(await stored('/a')).toEqual(before);
    expect(await stored('/b')).toBeNull();
  });

  it('a QR code too', async () => {
    const at = `domain=${DOMAIN}`;
    const code = { id: 'whole', type: 'text', payload: { text: 'hello' }, tags: ['a'] };
    expect((await call('POST', `/qr?${at}`, code)).status).toBe(201);
    const read = (await call('GET', `/qr/whole?${at}`)).body.data;
    const answer = await call('PUT', `/qr/whole?${at}`, { ...read, description: 'New' });
    expect(answer).toMatchObject({ status: 200, body: { data: { ...code, description: 'New' } } });
    expect(await call('PUT', `/qr/whole?${at}`, { ...read, id: 'other' })).toEqual(
      invalid('id is not the id of this QR code.'),
    );
  });
});

it('the shared client sends nothing a write does not know', async () => {
  const client = new EdgeRouterClient({
    baseUrl: 'https://bifrost.example.com',
    apiKey: KEY,
    fetch: (input, init) => send(new Request(input, init)),
  });
  const route = await client.createRoute(link('/a') as never, DOMAIN, {
    acknowledgeCredentialTarget: true,
  });
  await client.updateRoute('/a', { enabled: false }, DOMAIN, { acknowledgeCredentialTarget: true });
  await client.toggleRoute('/a', true, DOMAIN);
  await client.migrateRoute('/a', '/b', DOMAIN);
  await client.transferRoute('/b', DOMAIN, OTHER);
  await client.deleteRoute('/b', OTHER);
  expect(route.path).toBe('/a');

  const code = await client.createQr({ type: 'text', payload: { text: 'x' } }, DOMAIN);
  await client.updateQr(code.id, { description: 'x' }, DOMAIN);
  await client.deleteQr(code.id, DOMAIN);

  const bytes = new Blob(['abc']);
  await client.uploadObject('files', 'a.txt', bytes, 'text/plain');
  await client.uploadObject('files', 'a.txt', bytes, 'text/plain', { overwrite: true });
  const described = await client.getObjectMeta('files', 'a.txt');
  const whole = await client.downloadObject('files', described);
  expect(new TextDecoder().decode(whole)).toBe('abc');
  await client.updateObjectMetadata('files', 'a.txt', { cacheControl: 'no-store' });
  await client.renameObject('files', 'a.txt', 'b.txt');
  await client.moveObject('files', 'b.txt', 'assets');
  await client.purgeCache('assets', 'b.txt');
  await client.deleteObject('assets', 'b.txt');
});
