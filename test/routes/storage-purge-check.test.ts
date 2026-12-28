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
/** A refusal in Cloudflare's own shape. */
const refusal = (status: number, code = 10_000) =>
  Response.json(
    { success: false, errors: [{ code, message: 'text of the provider' }], messages: [] },
    { status },
  );
/** The zones of this copy, a fork's own ones too: put back after each test. */
const configured = { ...CLOUDFLARE_ZONE_IDS };
const setZones = (zones: Record<string, string>) => {
  for (const domain of Object.keys(CLOUDFLARE_ZONE_IDS)) delete CLOUDFLARE_ZONE_IDS[domain];
  Object.assign(CLOUDFLARE_ZONE_IDS, zones);
};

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
  setZones({ 'example.com': 'zone-one', 'example.net': 'zone-two' });
});

afterEach(() => {
  setZones(configured);
  cloudflare.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the check of the purge key', () => {
  it('asks each zone once, with the key, to clear the one address of the check', async () => {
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
    ['a key without the permission', () => refusal(403)],
    ['the same in a 200', () => refusal(200)],
    ['a key it does not know', () => refusal(403, 9109)],
    [
      'a key, with a general code beside its own',
      () =>
        Response.json(
          { success: false, errors: [{ code: 6003 }, { code: 9109 }] },
          { status: 400 },
        ),
    ],
    ['no key it can read', () => refusal(400, 9106)],
    ['a zone id that is none', () => refusal(404, 7003)],
  ])('names the one zone that refuses %s, and logs it', async (_what, answer) => {
    answers(answer);
    expect((await check()).data).toEqual({ status: 'refused', zones: ['example.net'] });
    expect(logged.map(line => JSON.parse(line) as unknown)).toEqual([
      { level: 'error', message: 'cache purge key refused', zones: ['example.net'] },
    ]);
  });

  it('names every domain of a zone that refuses', async () => {
    setZones({ 'example.com': 'zone-one', 'example.net': 'zone-two', 'example.org': 'zone-two' });
    answers(() => refusal(403));
    const zones = ['example.net', 'example.org'];
    expect((await check()).data).toEqual({ status: 'refused', zones });
    expect(cloudflare).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['a rate limit', () => refusal(429, 971)],
    ['a rate limit in a 200', () => refusal(200, 971)],
    ['a code that nobody here knows', () => refusal(400, 1234)],
    // "Invalid request headers": of which one it does not say
    ['invalid headers alone', () => refusal(400, 6003)],
    ['a timeout', () => refusal(408)],
    ['an outage', () => refusal(503)],
    ['no answer', () => Promise.reject(new TypeError('network'))],
    ['no JSON', () => new Response('<html>')],
    // An answer that is not Cloudflare's, such as that of a gateway before it
    ['a 403 page', () => new Response('<html>', { status: 403 })],
    ['a 403 without a word', () => new Response('{}', { status: 403 })],
    ['{}', () => Response.json({})],
    ['success: null', () => Response.json({ success: null, errors: [{ code: 1 }] })],
    ['success: "false"', () => Response.json({ success: 'false', errors: [{ code: 1 }] })],
    ['a refusal without a reason', () => Response.json({ success: false, errors: [] })],
    ['a reason without a code', () => Response.json({ success: false, errors: [{}] })],
    ['a success with an error status', () => Response.json({ success: true }, { status: 403 })],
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
    setZones({});
    expect((await check(none)).data).toEqual({ status: 'off' });
    expect((await check()).data).toEqual({ status: 'off' });
    // An empty id is none: no purge is sent for it either
    setZones({ 'example.com': '' });
    expect((await check()).data).toEqual({ status: 'off' });
    expect((await check(none)).data).toEqual({ status: 'off' });
    expect(cloudflare).not.toHaveBeenCalled();
  });

  it('needs the admin key, and its answer is never stored', async () => {
    expect((await check({}, { 'X-Admin-Key': 'wrong' })).status).toBe(401);
    expect(cloudflare).not.toHaveBeenCalled();
    expect((await check()).cache).toContain('no-store');
  });
});
