/**
 * A storage failure is never answered as something else: not a move as a
 * refusal, not a feedback read as "nothing there", and not a file's link list
 * as complete when stored routes could not be read. Through the whole Worker,
 * so its error handler is part of each answer.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEEDBACK_UNREADABLE_MESSAGE } from '../../src/db/feedback';
import worker from '../../src/index';
import { lookupRoute } from '../../src/kv/lookup';
import { NORMALIZE_CASE_STORAGE_FAILURE } from '../../src/routes/admin';
import { FEEDBACK_SAVED_UNREAD_MESSAGE } from '../../src/routes/feedback';
import type { Bindings } from '../../src/types';
import { clearAllRoutes, createAuditLogsTable, createSettlingExecutionContext } from '../helpers';

const DOMAIN = 'links.example.com';
const OTHER = 'secondary.example.net';
const PLATFORM_TEXT = 'KV PUT failed: 429 Too Many Requests';

/** `target` with some of its methods replaced. */
function overriding<T extends object>(target: T, methods: Partial<Record<keyof T, unknown>>): T {
  return new Proxy(target, {
    get(object, property) {
      if (Object.hasOwn(methods, property)) return methods[property as keyof T];
      const value: unknown = Reflect.get(object, property);
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  bindings: Partial<Bindings> = {},
): Promise<Response> {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://bifrost.example.com/api${path}`, {
      method,
      headers: { 'X-Admin-Key': 'test-api-key-12345', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    {
      ...env,
      ADMIN_API_DOMAIN: 'bifrost.example.com',
      ENVIRONMENT: 'production',
      ...bindings,
    } as Bindings,
    ctx,
  );
  await settled();
  return response;
}

const put = (domain: string, path: string, fields: Record<string, unknown> = {}) =>
  env.ROUTES.put(
    `${domain}:${path}`,
    JSON.stringify({
      path,
      type: 'redirect',
      target: 'https://example.com/landing',
      createdAt: 1000,
      updatedAt: 1000,
      ...fields,
    }),
  );
const auditRows = async (): Promise<Array<{ action: string; details: string }>> =>
  (await env.DB.prepare('SELECT action, details FROM audit_logs').all<never>()).results;

const fails = async () => {
  throw new Error(PLATFORM_TEXT);
};
const lookUp = async () =>
  (await call('GET', '/routes/by-target?bucket=files&target=a.pdf')).json();

let logged: string[];

beforeEach(async () => {
  await clearAllRoutes();
  await createAuditLogsTable();
  await env.DB.prepare('DELETE FROM audit_logs').run();
  logged = [];
  vi.spyOn(console, 'error').mockImplementation(line => void logged.push(String(line)));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a move whose write fails', () => {
  // The path holds the words a refusal has, which the answer once looked for
  const PATH = '/already exists cannot be the same';
  const transfer = { path: PATH, fromDomain: DOMAIN, toDomain: OTHER };
  const migrate = `/routes/migrate?${new URLSearchParams({ oldPath: PATH, newPath: '/new', domain: DOMAIN })}`;

  it.each<[string, 'put' | 'delete', string, unknown]>([
    ['transfer, the first write', 'put', '/routes/transfer', transfer],
    ['transfer, the second write', 'delete', '/routes/transfer', transfer],
    ['migrate, the first write', 'put', migrate, undefined],
    ['migrate, the second write', 'delete', migrate, undefined],
  ])('%s: a 500 with no key and no platform text', async (_name, method, path, body) => {
    await put(DOMAIN, PATH);
    const response = await call('POST', path, body, {
      ROUTES: overriding(env.ROUTES, { [method]: fails }),
    });
    expect(response.status).toBe(500);
    // What is where, and the audit row: test/routes/unfinished-moves.test.ts
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ success: false, error: 'ROUTE_MOVE_INCOMPLETE' });
    expect(logged.join('\n')).toContain('"message":"A move of a link stopped half-way"');
    for (const said of [text, logged.join('\n')]) {
      expect(said).not.toContain(PATH);
      expect(said).not.toMatch(/KV|platform/i);
    }
    expect(await auditRows()).toHaveLength(1);
  });

  it.each<[string, string, unknown, number, string]>([
    [
      'a transfer onto a stored route',
      '/routes/transfer',
      { ...transfer, path: '/promo' },
      409,
      `Route already exists at ${OTHER}:/promo`,
    ],
    [
      'a migrate onto a stored route',
      `/routes/migrate?oldPath=/promo&newPath=/taken&domain=${DOMAIN}`,
      undefined,
      409,
      'Route already exists at path: /taken',
    ],
    [
      'a migrate to the same path',
      `/routes/migrate?oldPath=/promo&newPath=/promo&domain=${DOMAIN}`,
      undefined,
      400,
      'Old path and new path cannot be the same',
    ],
  ])('%s is still refused as before', async (_name, path, body, status, error) => {
    await put(DOMAIN, '/promo');
    await put(DOMAIN, '/taken');
    await put(OTHER, '/promo');
    const response = await call('POST', path, body);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ success: false, error });
  });

  it('normalize-case reports a fixed text and goes on with the other routes', async () => {
    await put(DOMAIN, '/Broken');
    await put(DOMAIN, '/Fine');
    const response = await call('POST', '/routes/normalize-case', undefined, {
      ROUTES: overriding(env.ROUTES, {
        put: async (key: string, value: string) => {
          if (key.endsWith('/broken')) throw new Error(PLATFORM_TEXT);
          await env.ROUTES.put(key, value);
        },
      }),
    });
    expect(await response.json()).toEqual({
      success: true,
      data: {
        migrated: 1,
        skipped: 0,
        errors: [`${DOMAIN}:/Broken: ${NORMALIZE_CASE_STORAGE_FAILURE}`],
        warnings: [],
      },
    });
    expect(logged).toEqual([
      '{"level":"error","message":"normalize-case failed for a route","errorName":"Error"}',
    ]);
  });
});

describe('normalize-case when the old key cannot be deleted', () => {
  it('names the route in `errors`, though its lowercase copy is stored and can answer', async () => {
    await put(DOMAIN, '/Promo');
    const response = await call('POST', '/routes/normalize-case', undefined, {
      ROUTES: overriding(env.ROUTES, {
        delete: async () => {
          throw new Error(PLATFORM_TEXT);
        },
      }),
    });
    expect(await response.json()).toEqual({
      success: true,
      data: {
        migrated: 0,
        skipped: 0,
        errors: [`${DOMAIN}:/Promo: ${NORMALIZE_CASE_STORAGE_FAILURE}`],
        warnings: [],
      },
    });
    // Both keys are there, so an operator has to look at both
    expect(await env.ROUTES.get(`${DOMAIN}:/Promo`)).not.toBeNull();
    expect(await lookupRoute(env.ROUTES, DOMAIN, '/Promo')).toMatchObject({
      status: 'ok',
      route: { path: '/promo' },
    });

    // A second run reports the pair and changes neither
    const again = await call('POST', '/routes/normalize-case');
    expect(await again.json()).toMatchObject({
      data: { migrated: 0, errors: [expect.stringContaining('lowercase route already exists')] },
    });
    expect(await env.ROUTES.get(`${DOMAIN}:/Promo`)).not.toBeNull();
    expect(await env.ROUTES.get(`${DOMAIN}:/promo`)).not.toBeNull();
  });
});

describe('which stored route an answer speaks of', () => {
  it('a single-route lookup names the path it is served at, not the record’s own', async () => {
    await put(DOMAIN, '/served-here', { path: '/record-says' });
    const response = await call('GET', `/routes?path=/Served-Here/&domain=${DOMAIN}`);
    expect(await response.json()).toMatchObject({ data: { path: '/served-here' } });
  });

  it('a file’s link list counts the stored routes that could not be read', async () => {
    await put(DOMAIN, '/file', { type: 'r2', target: 'a.pdf', bucket: 'files' });
    expect(await lookUp()).toMatchObject({
      data: { routes: [{ path: '/file', usage: 'file' }], unreadable: 0 },
    });
    await env.ROUTES.put(`${DOMAIN}:/damaged`, '{"path":');
    await env.ROUTES.put(`${OTHER}:/damaged-too`, '[]');
    expect(await lookUp()).toMatchObject({ data: { routes: [{ path: '/file' }], unreadable: 2 } });
  });
});

describe('feedback that cannot be read', () => {
  const ITEM = 'item-1';
  const row = {
    id: ITEM,
    short_id: 'F-1',
    type: 'bug',
    status: 'new',
    title: 'Broken link',
    description: 'It is broken',
    context_json: '{"url":"https://example.com","timestamp":"2026-01-01T00:00:00.000Z"}',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    priority: 3,
  };

  beforeEach(async () => {
    await env.DB.prepare('DROP TABLE IF EXISTS feedback').run();
    await env.DB.prepare(
      `CREATE TABLE feedback (
        id TEXT PRIMARY KEY NOT NULL, short_id TEXT, type TEXT, status TEXT, title TEXT,
        description TEXT, steps TEXT, expected TEXT, actual TEXT, context_json TEXT,
        screenshot_keys TEXT, capture_key TEXT, labels TEXT, area TEXT, assignee TEXT,
        triage_notes TEXT, linked_pr TEXT, external_ref TEXT, created_at TEXT, updated_at TEXT,
        resolved_at TEXT, submitter_email TEXT, submitter_name TEXT, priority INTEGER
      )`,
    ).run();
    const columns = Object.keys(row);
    await env.DB.prepare(
      `INSERT INTO feedback (${columns.join()}) VALUES (${columns.map(() => '?').join()})`,
    )
      .bind(...Object.values(row))
      .run();
  });

  it.each([
    ['GET', '/feedback', undefined],
    ['GET', '/feedback/export', undefined],
    ['GET', '/feedback/export?format=md', undefined],
    ['GET', `/feedback/${ITEM}`, undefined],
    ['GET', `/feedback/${ITEM}/attachment/feedback/x/capture.json`, undefined],
    ['PATCH', `/feedback/${ITEM}`, { status: 'resolved' }],
    ['DELETE', `/feedback/${ITEM}`, undefined],
  ])('%s %s answers 503 with its code', async (method, path, body) => {
    await env.DB.prepare('DROP TABLE feedback').run();
    const response = await call(method, path, body);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      error: 'FEEDBACK_UNREADABLE',
      message: FEEDBACK_UNREADABLE_MESSAGE,
    });
  });

  it('an item that is not there is still a 404, and an empty queue an empty list', async () => {
    expect((await call('GET', '/feedback/other')).status).toBe(404);
    await env.DB.prepare('DELETE FROM feedback').run();
    expect(await (await call('GET', '/feedback')).json()).toEqual({
      success: true,
      data: { feedback: [], total: 0 },
    });
  });

  it('a triage whose write fails is a 500, never "saved", and leaves no record', async () => {
    const DB = overriding(env.DB, {
      prepare: (sql: string) => {
        if (/^update "feedback"/i.test(sql)) throw new Error('D1 is away');
        return env.DB.prepare(sql);
      },
    });
    const response = await call('PATCH', `/feedback/${ITEM}`, { status: 'resolved' }, { DB });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Internal Server Error' });
    expect(
      await env.DB.prepare('SELECT status FROM feedback WHERE id = ?').bind(ITEM).first('status'),
    ).toBe('new');
    expect(await auditRows()).toEqual([]);
  });

  it('a triage that was saved but not read back says so, and is on record', async () => {
    let updated = false;
    const DB = overriding(env.DB, {
      prepare: (sql: string) => {
        if (updated && /^select .* from "feedback"/i.test(sql)) throw new Error('D1 is away');
        if (/^update "feedback"/i.test(sql)) updated = true;
        return env.DB.prepare(sql);
      },
    });
    const response = await call('PATCH', `/feedback/${ITEM}`, { status: 'resolved' }, { DB });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: 'FEEDBACK_SAVED_UNREAD',
      message: FEEDBACK_SAVED_UNREAD_MESSAGE,
    });
    expect(
      await env.DB.prepare('SELECT status FROM feedback WHERE id = ?').bind(ITEM).first('status'),
    ).toBe('resolved');
    const [entry] = await auditRows();
    expect(entry?.action).toBe('feedback_triage');
    expect(JSON.parse(entry?.details ?? '{}')).toMatchObject({
      shortId: 'F-1',
      status: 'resolved',
    });
  });
});
