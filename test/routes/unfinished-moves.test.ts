/**
 * A link that is moved, to another path or another domain, is written at its new address
 * and then removed from the old one. Whichever of the two fails, or only seems to have
 * failed, the link is never lost.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import {
  clearAllRoutes,
  createAuditLogsTable,
  createSettlingExecutionContext,
  seedRoute,
} from '../helpers';

const LINK = {
  path: '/before',
  type: 'redirect',
  target: 'https://example.com/a',
  createdAt: 1,
  updatedAt: 2,
} as const;
const OLD = 'links.example.com:/before';
const outage = () => Promise.reject(new Error('KV DELETE failed: 500 Internal Error'));
const at = async (key: string) => (await env.ROUTES.get(key, 'json')) as object | null;

/** KV with some of its methods replaced. */
const kvWith = (methods: Partial<KVNamespace>): KVNamespace =>
  new Proxy(env.ROUTES, {
    get(target, property) {
      const own: unknown = Reflect.get(methods, property);
      if (own !== undefined) return own;
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

async function call(path: string, body: object | undefined, kv: KVNamespace) {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://bifrost.example.com/api/routes/${path}`, {
      method: 'POST',
      headers: {
        'X-Admin-Key': 'test-api-key-12345', // gitleaks:allow
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com', ROUTES: kv } as unknown as Bindings,
    ctx,
  );
  const text = await response.text();
  await settled();
  return { status: response.status, text, body: JSON.parse(text) as Record<string, unknown> };
}

const MOVES = [
  {
    what: 'to another path',
    action: 'migrate',
    next: 'links.example.com:/after',
    move: (kv: KVNamespace) =>
      call('migrate?domain=links.example.com&oldPath=/before&newPath=/after', undefined, kv),
  },
  {
    what: 'to another domain',
    action: 'transfer',
    next: 'secondary.example.net:/before',
    move: (kv: KVNamespace) =>
      call(
        'transfer',
        { path: '/before', fromDomain: 'links.example.com', toDomain: 'secondary.example.net' },
        kv,
      ),
  },
] as const;

beforeEach(async () => {
  await createAuditLogsTable();
  await env.DB.prepare('DELETE FROM audit_logs').run();
  await clearAllRoutes();
  await seedRoute(LINK, 'links.example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** The one audit row of the move. */
async function recorded() {
  const { results } = await env.DB.prepare('SELECT action, path, details FROM audit_logs').all<{
    action: string;
    path: string;
    details: string;
  }>();
  expect(results).toHaveLength(1);
  return results.map(({ details, ...row }) => ({
    ...row,
    details: JSON.parse(details) as Record<string, unknown>,
  }))[0];
}
const LOOK = 'Look at both addresses in a minute, before you try again';
/** KV whose delete of the old key fails; `read` answers for that key from then on. */
const failingDelete = (read?: () => Promise<unknown>) => {
  let hasFailed = false;
  return kvWith({
    delete: async key => {
      if (key !== OLD) return env.ROUTES.delete(key);
      hasFailed = true;
      return outage();
    },
    get: ((key: string, type: 'text') =>
      hasFailed && read && key === OLD
        ? read()
        : env.ROUTES.get(key, type)) as unknown as KVNamespace['get'],
  });
};

/** A write that is carried out, and reported as failed. */
const putAndFail = async (key: string, value: string) => {
  await env.ROUTES.put(key, value);
  return outage();
};

describe.each(MOVES)('a link moved $what', ({ action, next, move }) => {
  it('is not lost when the delete is carried out and reported as failed', async () => {
    const answer = await move(
      kvWith({
        delete: async key => {
          await env.ROUTES.delete(key);
          if (key === OLD) return outage();
        },
      }),
    );
    expect(await at(OLD)).toBeNull();
    expect(await at(next)).toMatchObject({ target: LINK.target });
    // The old address is seen to be gone, so the move is done
    expect(answer).toMatchObject({ status: 200, body: { success: true } });
    const row = await recorded();
    expect(row).toMatchObject({ action });
    expect(row?.details).not.toHaveProperty('incomplete');
  });

  it.each<[string, () => KVNamespace, string, string]>([
    [
      'is not carried out',
      () => failingDelete(),
      'source-present',
      'still at the old one as well.',
    ],
    [
      'fails, and somebody changed the link there meanwhile',
      () => failingDelete(async () => JSON.stringify({ ...LINK, target: 'https://example.com/b' })),
      'source-changed',
      'where it was changed meanwhile.',
    ],
    [
      'fails, and the old address cannot be read',
      () => failingDelete(outage),
      'unconfirmed',
      'could not be read.',
    ],
  ])('stays at both addresses when the delete %s', async (_label, kv, incomplete, says) => {
    const answer = await move(kv());
    expect(await at(OLD)).toEqual(LINK);
    expect(await at(next)).toMatchObject({ target: LINK.target });
    expect(answer).toMatchObject({
      status: 500,
      body: { success: false, error: 'ROUTE_MOVE_INCOMPLETE' },
    });
    const { message } = answer.body;
    expect(message).toContain(says);
    expect(message).toContain(`${LOOK}, and delete the one that should not be there.`);
    // Neither a key nor the platform's text
    expect(answer.text).not.toMatch(/KV|links\.example\.com|Internal/);
    expect(await recorded()).toMatchObject({ action, details: { incomplete } });
  });

  it('stays where it is when the new address cannot be written', async () => {
    const answer = await move(kvWith({ put: outage }));
    expect(await at(OLD)).toEqual(LINK);
    expect(await at(next)).toBeNull();
    expect(answer).toMatchObject({ status: 500, body: { error: 'ROUTE_MOVE_INCOMPLETE' } });
    expect(answer.body['message']).toContain('left at its old address');
    expect(answer.body['message']).toMatch(new RegExp(`${LOOK}\\.$`));
    expect(await recorded()).toMatchObject({ action, details: { incomplete: 'copy-unconfirmed' } });
  });

  it('stays at both when the new address was written and reported as failed', async () => {
    await move(kvWith({ put: putAndFail as unknown as KVNamespace['put'] }));
    expect(await at(OLD)).toEqual(LINK);
    expect(await at(next)).toMatchObject({ target: LINK.target });
    expect(await recorded()).toMatchObject({ action, details: { incomplete: 'source-present' } });
  });

  it('refused before its first write, it leaves no row', async () => {
    await env.ROUTES.put(next, JSON.stringify({ ...LINK, path: '/x' }));
    expect((await move(env.ROUTES)).status).toBe(409);
    const { results } = await env.DB.prepare('SELECT id FROM audit_logs').all();
    expect(results).toEqual([]);
  });
});
