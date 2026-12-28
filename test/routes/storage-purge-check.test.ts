/**
 * GET /api/storage/purge-check: whether Cloudflare takes the key of the automatic cache
 * purges. They run after the answer to a write, so a refused key showed only in the log.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import { type Bindings, CLOUDFLARE_ZONE_IDS } from '../../src/types';
import { createSettlingExecutionContext } from '../helpers';

const KEY = 'stand-in-purge-key';
const cloudflare = vi.fn<typeof fetch>();
const logged: string[] = [];
const cleared = () => Response.json({ success: true });

async function check(bindings: Partial<Bindings> = {}, headers: Record<string, string> = {}) {
  const response = await worker.fetch(
    new Request('https://bifrost.example.com/api/storage/purge-check', {
      headers: { 'X-Admin-Key': 'test-api-key-12345', ...headers },
    }),
    {
      ...env,
      ADMIN_API_DOMAIN: 'bifrost.example.com',
      ENVIRONMENT: 'production',
      CLOUDFLARE_API_TOKEN: KEY,
      ...bindings,
    } as unknown as Bindings,
    createSettlingExecutionContext().ctx,
  );
  const text = await response.text();
  expect(text).not.toContain(KEY);
  return {
    status: response.status,
    cache: response.headers.get('Cache-Control'),
    data: response.ok ? (JSON.parse(text) as { data: unknown }).data : undefined,
  };
}

/** Cloudflare gives `answer` for the zone of example.net, and clears in the other. */
const answers = (answer: () => Response | Promise<Response>) =>
  cloudflare.mockImplementation(async input =>
    String(input).includes('/zone-two/') ? answer() : cleared(),
  );

beforeEach(() => {
  logged.length = 0;
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    logged.push(String(line));
  });
  cloudflare.mockImplementation(async () => cleared());
  vi.stubGlobal('fetch', cloudflare);
  Object.assign(CLOUDFLARE_ZONE_IDS, { 'example.com': 'zone-one', 'example.net': 'zone-two' });
});

afterEach(() => {
  for (const domain of Object.keys(CLOUDFLARE_ZONE_IDS)) delete CLOUDFLARE_ZONE_IDS[domain];
  cloudflare.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the check of the purge key', () => {
  it('asks each zone once, with the key, to clear an address that nothing serves', async () => {
    CLOUDFLARE_ZONE_IDS['links.example.net'] = 'zone-two';
    expect(await check()).toMatchObject({ status: 200, data: { status: 'ok' } });
    expect(
      cloudflare.mock.calls.map(([input, init]) => [
        String(input),
        init?.method,
        new Headers(init?.headers).get('Authorization'),
        init?.body,
      ]),
    ).toEqual(
      [
        ['zone-one', 'example.com'],
        ['zone-two', 'links.example.net'],
      ].map(([zoneId, domain]) => [
        `https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`,
        'POST',
        `Bearer ${KEY}`,
        JSON.stringify({ files: [`https://${domain}/.well-known/bifrost-purge-check`] }),
      ]),
    );
    expect(logged).toEqual([]);
  });

  it.each<[string, () => Response]>([
    ['401', () => new Response('{}', { status: 401 })],
    ['403', () => new Response('{}', { status: 403 })],
    ['a wrong zone id', () => new Response('{}', { status: 404 })],
    ['success: false', () => Response.json({ success: false })],
  ])('names the one zone that refuses with %s, and logs it', async (_what, answer) => {
    answers(answer);
    expect((await check()).data).toEqual({ status: 'refused', zones: ['example.net'] });
    expect(logged.map(line => JSON.parse(line) as unknown)).toEqual([
      { level: 'error', message: 'cache purge key refused', zones: ['example.net'] },
    ]);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['a rate limit', () => new Response('{}', { status: 429 })],
    ['an outage', () => new Response('{}', { status: 503 })],
    ['no answer', () => Promise.reject(new TypeError('network'))],
    ['no JSON', () => new Response('<html>')],
  ])('calls %s unknown, never a refusal', async (_what, answer) => {
    answers(answer);
    expect((await check()).data).toEqual({ status: 'unknown', zones: ['example.net'] });
    expect(logged).toEqual([]);
  });

  it('a missing key counts only where something is to be purged, and not in development', async () => {
    const none = { CLOUDFLARE_API_TOKEN: undefined } as unknown as Partial<Bindings>;
    expect((await check(none)).data).toEqual({ status: 'missing' });
    expect((await check({ ...none, ENVIRONMENT: 'development' })).data).toEqual({ status: 'off' });
    // As this template ships: no zone ids
    for (const domain of Object.keys(CLOUDFLARE_ZONE_IDS)) delete CLOUDFLARE_ZONE_IDS[domain];
    expect((await check(none)).data).toEqual({ status: 'off' });
    expect((await check()).data).toEqual({ status: 'off' });
    expect(cloudflare).not.toHaveBeenCalled();
  });

  it('needs the admin key, and its answer is never stored', async () => {
    expect((await check({}, { 'X-Admin-Key': 'wrong' })).status).toBe(401);
    expect(cloudflare).not.toHaveBeenCalled();
    expect((await check()).cache).toContain('no-store');
  });
});
