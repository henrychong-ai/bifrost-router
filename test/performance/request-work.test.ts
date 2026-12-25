import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import type { KVRouteConfig } from '../../src/types';
import { clearAllRoutes, seedRoutes } from '../helpers';
import { recordRequest } from './request-work';

/**
 * What a request costs in work, not in milliseconds. A read more, a read
 * that waits for another without need, or a cache that is no longer asked changes
 * these lists, on any machine. If one of them changes on purpose, change it here and
 * say why in the commit: every extra round before the response is time each visitor
 * waits.
 */

const HOST = 'example.com';
const ADMIN_HOST = 'bifrost.example.com';
const DEEP_PATH = '/a/b/c/d';

const route = (path: string, fields: Partial<KVRouteConfig> = {}): KVRouteConfig => ({
  path,
  type: 'redirect',
  target: 'https://example.com/',
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  ...fields,
});

/** As deployed: every public request also writes a unified traffic row. */
const bindings = () => ({
  ...env,
  UNIFIED_TRAFFIC_MODE: 'shadow',
  UNIFIED_TRAFFIC_CUTOVER_AT: '2026-01-01T00:00:00Z',
});

async function work(path: string, { host = HOST, fallback = {} } = {}) {
  const request = new Request(`https://${host}${path}`, { redirect: 'manual' });
  const { response, ...counted } = await recordRequest(worker, request, {
    ...bindings(),
    ...fallback,
  });
  await response.arrayBuffer();
  return { status: response.status, ...counted };
}

const read = (path: string, host = HOST) => `kv get ${host}:${path}`;
/** The one parallel round of a deep path: every wildcard above it, nearest first. */
const WILDCARDS = ['/a/b/c/*', '/a/b/*', '/a/*', '/*'];
const CLICK = 'd1 insert link_clicks';
const TRAFFIC = 'd1 insert unified_traffic_events';

beforeEach(async () => {
  await clearAllRoutes();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the work of a routed request', () => {
  it('exact hit: one read, one parse; analytics after the response', async () => {
    await seedRoutes([route(DEEP_PATH), route('/*')]);
    expect(await work(DEEP_PATH)).toEqual({
      status: 302,
      waits: [[read(DEEP_PATH)]],
      background: [[CLICK, TRAFFIC]],
      parses: 1,
    });
  });

  it('prefix hit: the exact read, then every wildcard side by side', async () => {
    await seedRoutes([route('/a/b/*')]);
    expect(await work(DEEP_PATH)).toEqual({
      status: 302,
      waits: [[read(DEEP_PATH)], WILDCARDS.map(path => read(path))],
      background: [[CLICK, TRAFFIC]],
      parses: 1,
    });
  });

  it('root wildcard hit: the same two rounds, however deep the path', async () => {
    await seedRoutes([route('/*')]);
    expect(await work(DEEP_PATH)).toEqual({
      status: 302,
      waits: [[read(DEEP_PATH)], WILDCARDS.map(path => read(path))],
      background: [[CLICK, TRAFFIC]],
      parses: 1,
    });
  });

  it('miss: the same two rounds, nothing parsed', async () => {
    expect(await work(DEEP_PATH)).toEqual({
      status: 404,
      waits: [[read(DEEP_PATH)], WILDCARDS.map(path => read(path))],
      background: [[TRAFFIC]],
      parses: 0,
    });
  });

  it('an address of 16,000 characters: nine wildcards, not 8,000', async () => {
    const levels = [8, 7, 6, 5, 4, 3, 2, 1, 0];
    expect(await work('/a'.repeat(8_000))).toEqual({
      status: 404,
      // The exact key is too long to be stored, so it is not read
      waits: [levels.map(count => read(`${'/a'.repeat(count)}/*`))],
      background: [[TRAFFIC]],
      parses: 0,
    });
  });

  it('disabled route: read and parsed, then the wildcards', async () => {
    await seedRoutes([route(DEEP_PATH, { enabled: false }), route('/*')]);
    expect(await work(DEEP_PATH)).toEqual({
      status: 302,
      waits: [[read(DEEP_PATH)], WILDCARDS.map(path => read(path))],
      background: [[CLICK, TRAFFIC]],
      parses: 2,
    });
  });

  it('unknown host: a miss under its own name, no other host read', async () => {
    await seedRoutes([route('/x'), route('/*')]);
    const host = 'unknown.example';
    expect(await work('/x', { host })).toEqual({
      status: 404,
      waits: [[read('/x', host)], [read('/*', host)]],
      background: [[TRAFFIC]],
      parses: 0,
    });
  });
});

describe('the work around the lookup', () => {
  it('a refused path reads nothing', async () => {
    const { waits, parses } = await work('/wrangler.toml');
    expect({ waits, parses }).toEqual({ waits: [], parses: 0 });
  });

  it('the admin host is served like any other', async () => {
    await seedRoutes([route('/go')], ADMIN_HOST);
    expect(await work('/go', { host: ADMIN_HOST })).toEqual({
      status: 302,
      waits: [[read('/go', ADMIN_HOST)]],
      background: [[CLICK, TRAFFIC]],
      parses: 1,
    });
  });

  it('fallback to a service binding: one lookup, then the other Worker once', async () => {
    const EXAMPLE_SITE = { fetch: async () => new Response('site') };
    expect(await work('/page', { fallback: { EXAMPLE_SITE } })).toEqual({
      status: 200,
      waits: [[read('/page')], [read('/*')], [`EXAMPLE_SITE fetch https://${HOST}/page`]],
      background: [[TRAFFIC]],
      parses: 0,
    });
  });

  it('proxy: one lookup, then the upstream once', async () => {
    await seedRoutes([route('/p', { type: 'proxy', target: 'https://upstream.example/page' })]);
    expect(await work('/p')).toEqual({
      status: 200,
      waits: [[read('/p')], ['fetch https://upstream.example/page']],
      background: [['d1 insert proxy_requests', TRAFFIC]],
      parses: 1,
    });
  });

  it('file: the edge cache before the bucket, and only the cache the second time', async () => {
    const path = '/file-379.txt';
    await env.FILES_BUCKET?.put('file-379.txt', 'content');
    await seedRoutes([route(path, { type: 'r2', target: 'file-379.txt' })]);
    expect(await work(path)).toEqual({
      status: 200,
      waits: [[read(path)], ['cache match'], ['r2 get file-379.txt']],
      background: [['cache put', 'd1 insert file_downloads', TRAFFIC]],
      parses: 1,
    });
    expect(await work(path)).toEqual({
      status: 200,
      waits: [[read(path)], ['cache match']],
      background: [['d1 insert file_downloads', TRAFFIC]],
      parses: 1,
    });
  });
});

describe('recordRequest tells apart what a timing cannot on a busy machine', () => {
  const kv = { get: async (key: string) => (key === 'none' ? null : `{"key":"${key}"}`) };
  type Handler = (
    env: { ROUTES: typeof kv; OTHER: typeof kv },
    ctx: ExecutionContext,
  ) => Promise<unknown>;
  const recordOf = async (handler: Handler) => {
    const fetch = async (_request: Request, env_: never, ctx: ExecutionContext) => {
      await handler(env_, ctx);
      return new Response();
    };
    const { response: _response, ...counted } = await recordRequest(
      { fetch },
      new Request('https://x.example/'),
      { ROUTES: kv, OTHER: kv },
    );
    return counted;
  };

  /** Two reads, one after the other. */
  const task = async (ROUTES: typeof kv) => {
    await ROUTES.get('a');
    await ROUTES.get('b');
  };

  it('side by side is one round, one after another is two', async () => {
    const parallel = await recordOf(({ ROUTES }) =>
      Promise.all([ROUTES.get('a'), Promise.resolve().then(() => ROUTES.get('b'))]),
    );
    expect(parallel.waits).toEqual([['kv get a', 'kv get b']]);
    const sequential = await recordOf(async ({ ROUTES }) => {
      await ROUTES.get('a');
      await ROUTES.get('b');
    });
    expect(sequential.waits).toEqual([['kv get a'], ['kv get b']]);
  });

  it('records a binding nobody named', async () => {
    const { waits } = await recordOf(async ({ OTHER }) => OTHER.get('x'));
    expect(waits).toEqual([['OTHER get x']]);
  });

  it('counts a second parse of the same value, and no parse of anything else', async () => {
    const { parses } = await recordOf(async ({ ROUTES }) => {
      const text = (await ROUTES.get('a')) ?? '';
      JSON.parse(text);
      JSON.parse(text);
      JSON.parse('{}');
    });
    expect(parses).toBe(2);
  });

  it('separates what the visitor waits for from what runs after the response', async () => {
    const after = await recordOf(async ({ ROUTES }, ctx) => ctx.waitUntil(task(ROUTES)));
    expect(after).toMatchObject({ waits: [], background: [['kv get a'], ['kv get b']] });
    const before = await recordOf(async ({ ROUTES }) => task(ROUTES));
    expect(before).toMatchObject({ waits: [['kv get a'], ['kv get b']], background: [] });
  });

  it('passes a failed call and a failed request on', async () => {
    const failing = {
      get: async () => {
        throw new Error('KV is down');
      },
    };
    const fetch = async (_request: Request, env_: { ROUTES: typeof failing }) => {
      await env_.ROUTES.get();
      return new Response();
    };
    await expect(
      recordRequest({ fetch }, new Request('https://x.example/'), { ROUTES: failing }),
    ).rejects.toThrow('KV is down');
  });
});
