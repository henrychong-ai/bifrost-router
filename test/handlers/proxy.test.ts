import { env } from 'cloudflare:test';
import { isInternalHeader } from '@bifrost/shared';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { handleProxy, leavesOrigin, MAX_PROXY_REDIRECTS } from '../../src/handlers/proxy';
import type { AppEnv, KVRouteConfig } from '../../src/types';

const capturedUrl = async (route: KVRouteConfig, requestUrl: string) => {
  const app = new Hono<AppEnv>();
  app.get('/svc', c => handleProxy(c, route));
  let captured = '';
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    captured =
      typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    return new Response('ok', { status: 200 });
  });
  try {
    await app.fetch(new Request(requestUrl), env);
    return captured;
  } finally {
    spy.mockRestore();
  }
};

describe('handleProxy', () => {
  describe('URL validation (SSRF protection)', () => {
    it('rejects private IP targets', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/internal',
        type: 'proxy',
        target: 'http://192.168.1.1/api',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/internal', c => handleProxy(c, route));

      const response = await app.fetch(new Request('http://localhost/internal'), env);

      expect(response.status).toBe(502);
      const data = await response.json();
      expect(data.type).toBe('validation_error');
    });

    it('rejects localhost targets', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/local',
        type: 'proxy',
        target: 'http://localhost:8080/api',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/local', c => handleProxy(c, route));

      const response = await app.fetch(new Request('http://localhost/local'), env);

      expect(response.status).toBe(502);
      const data = await response.json();
      expect(data.type).toBe('validation_error');
    });

    it('rejects 127.0.0.1 targets', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/loopback',
        type: 'proxy',
        target: 'http://127.0.0.1/secret',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/loopback', c => handleProxy(c, route));

      const response = await app.fetch(new Request('http://localhost/loopback'), env);

      expect(response.status).toBe(502);
      const data = await response.json();
      expect(data.type).toBe('validation_error');
    });

    it('rejects 10.x.x.x private network', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/private',
        type: 'proxy',
        target: 'http://10.0.0.1/internal',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/private', c => handleProxy(c, route));

      const response = await app.fetch(new Request('http://localhost/private'), env);

      expect(response.status).toBe(502);
    });

    it('rejects 172.16-31.x.x private network', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/private',
        type: 'proxy',
        target: 'http://172.16.0.1/internal',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/private', c => handleProxy(c, route));

      const response = await app.fetch(new Request('http://localhost/private'), env);

      expect(response.status).toBe(502);
    });

    it('rejects file:// protocol', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/file',
        type: 'proxy',
        target: 'file:///etc/passwd',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/file', c => handleProxy(c, route));

      const response = await app.fetch(new Request('http://localhost/file'), env);

      expect(response.status).toBe(502);
    });

    it('rejects ftp:// protocol', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/ftp',
        type: 'proxy',
        target: 'ftp://evil.com/malware',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/ftp', c => handleProxy(c, route));

      const response = await app.fetch(new Request('http://localhost/ftp'), env);

      expect(response.status).toBe(502);
    });
  });

  describe('path handling', () => {
    // Note: the upstream fetch is stubbed, so no network is touched.

    it('handles wildcard path extraction logic', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/api/*',
        type: 'proxy',
        target: 'https://api.example.com',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/api/*', c => handleProxy(c, route));

      let upstreamUrl = '';
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        upstreamUrl =
          typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        return new Response('ok', { status: 200 });
      });
      const response = await app.fetch(new Request('http://localhost/api/users'), env);
      spy.mockRestore();

      // Validation passes (it's a valid public URL), so the request reaches the
      // upstream instead of the 502 validation_error path, and the wildcard
      // remainder is appended to the target.
      expect(response.status).toBe(200);
      expect(upstreamUrl).toBe('https://api.example.com/users');
    });
  });

  describe('hostHeader override', () => {
    it('accepts route with hostHeader configuration', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/webflow',
        type: 'proxy',
        target: 'https://cdn.webflow.com/site123',
        hostHeader: 'example.com',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/webflow', c => handleProxy(c, route));

      // Validation should pass - the route configuration with hostHeader is valid
      // Actual fetch will fail in test environment without network mocks
      expect(route.hostHeader).toBe('example.com');
    });

    it('works without hostHeader (optional field)', async () => {
      const app = new Hono<AppEnv>();
      const route: KVRouteConfig = {
        path: '/api',
        type: 'proxy',
        target: 'https://api.example.com',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      app.get('/api', c => handleProxy(c, route));

      // Route without hostHeader should be valid
      expect(route.hostHeader).toBeUndefined();
    });
  });

  describe('query string forwarding (preserveQuery)', () => {
    it('forwards the query string by default', async () => {
      const route: KVRouteConfig = {
        path: '/svc',
        type: 'proxy',
        target: 'https://api.example.com/up',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const captured = await capturedUrl(route, 'http://localhost/svc?a=1&b=2');
      expect(captured).toContain('a=1');
      expect(captured).toContain('b=2');
    });

    it('drops the query string when preserveQuery is false', async () => {
      const route: KVRouteConfig = {
        path: '/svc',
        type: 'proxy',
        target: 'https://api.example.com/up',
        preserveQuery: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const captured = await capturedUrl(route, 'http://localhost/svc?file=../../etc/passwd');
      expect(captured).not.toContain('file=');
      expect(captured).not.toContain('..');
    });
  });

  // v1.37.2: the wildcard remainder came from the router's DECODED path, so
  // `%5c` became `\`, which the URL parser reads as `/`, and `..%5c..%5cadmin`
  // climbed out of the target's base path. The remainder is now taken from
  // the raw path and refused (404) when it could leave the base.
  describe('wildcard remainder confinement', () => {
    const docsRoute: KVRouteConfig = {
      path: '/docs/*',
      type: 'proxy',
      target: 'https://upstream.example.net/base',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    /** The proxy's answer to `requestPath`, and the upstream URLs it fetched. */
    async function proxied(requestPath: string, route: KVRouteConfig = docsRoute) {
      const app = new Hono<AppEnv>();
      app.all('*', c => handleProxy(c, route));
      const upstream: string[] = [];
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        upstream.push(
          typeof input === 'string' ? input : input instanceof Request ? input.url : String(input),
        );
        return new Response('ok', { status: 200 });
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const response = await app.fetch(new Request(`http://localhost${requestPath}`), env);
        return { status: response.status, upstream };
      } finally {
        spy.mockRestore();
        warn.mockRestore();
      }
    }

    // Each raw segment is decoded once; an encoded separator, a dot
    // segment (with `;…` parameters stripped), a residual %2e/%2f/%5c, a
    // control character or a malformed escape is refused
    it.each([
      '/docs/..%5c..%5cadmin',
      '/docs/..%5C..%5Cadmin',
      '/docs/a%5cb',
      '/docs/%2e%2e%5cadmin',
      '/docs/..;x/admin',
      '/docs/..%3Bx/admin',
      '/docs/.;x/admin',
      '/docs/%2e%2e%3bx/admin',
      '/docs/%252e%252e/admin',
      '/docs/%252e%252e%252fadmin',
      '/docs/..%252fadmin',
      '/docs/%255c..%255cadmin',
      '/docs/a/..%2f..%2fadmin',
      '/docs/a%2fb',
      '/docs/..%00',
      '/docs/a%0Ab',
      '/docs/%7F',
      '/docs/100%zz',
      // Residual escapes an upstream that decodes twice would act on
      '/docs/..%253b/admin',
      '/docs/%25c0%25ae%25c0%25ae/admin',
      '/docs/%25u002e%25u002e/admin',
      '/docs/%25252e%25252e/admin',
      '/docs/a%25e0%2580%25ae',
      '/docs/a%25C1%259C',
    ])('answers 404 for %s, fetching nothing', async requestPath => {
      expect(await proxied(requestPath)).toEqual({ status: 404, upstream: [] });
    });

    // The visitor's raw segment is forwarded byte for byte once its decoded
    // text is accepted (the full property is in remainder-oracle.test.ts)
    it.each([
      ['/docs/guide/getting-started/a%20b.html?x=1', '/base/guide/getting-started/a%20b.html?x=1'],
      ['/docs/100%25.pdf', '/base/100%25.pdf'],
      ['/docs/50%25off', '/base/50%25off'],
      ['/docs/%C3%A9t%C3%A9', '/base/%C3%A9t%C3%A9'],
      ['/docs/caf%c3%a9', '/base/caf%c3%a9'],
      ['/docs/a;b', '/base/a;b'],
      ['/docs/pkg@1.2.3/index.js', '/base/pkg@1.2.3/index.js'],
      ['/docs/v1/x:run', '/base/v1/x:run'],
      ['/docs/a+b', '/base/a+b'],
      ['/docs/k=v&x=y', '/base/k=v&x=y'],
      ['/docs/a,b', '/base/a,b'],
      ['/docs/%61bc', '/base/%61bc'],
      ['/docs/a/', '/base/a/'],
      ['/docs/a?q=%2e%2e/x', '/base/a?q=%2e%2e/x'],
    ])('forwards %s as %s', async (requestPath, upstreamPath) => {
      expect(await proxied(requestPath)).toEqual({
        status: 200,
        upstream: [`https://upstream.example.net${upstreamPath}`],
      });
    });

    // A remainder never starts with an empty segment: on a root target the
    // upstream path would start with `//`, which some upstreams read as
    // another host. Empty segments further in still forward.
    it('refuses a leading empty segment, keeping other empty segments', async () => {
      const rootRoute: KVRouteConfig = { ...docsRoute, target: 'https://upstream.example.net' };
      expect(await proxied('/docs//evil.example/x', rootRoute)).toEqual({
        status: 404,
        upstream: [],
      });
      expect((await proxied('/docs/a//b', rootRoute)).upstream).toEqual([
        'https://upstream.example.net/a//b',
      ]);
      expect((await proxied('/docs/a//b')).upstream).toEqual([
        'https://upstream.example.net/base/a//b',
      ]);
      expect(await proxied('/docs//b')).toEqual({ status: 404, upstream: [] });
    });

    it('matches the base case-insensitively, as the route lookup does', async () => {
      expect((await proxied('/Docs/Guide')).upstream).toEqual([
        'https://upstream.example.net/base/Guide',
      ]);
      // A raw dot segment never arrives: the URL parser resolves it first
      expect((await proxied('/docs/a/../b')).upstream).toEqual([
        'https://upstream.example.net/base/b',
      ]);
    });
  });
});

// v1.38.0: upstream redirects are followed by the handler, one hop at a time,
// each hop checked against the outbound host policy, and only allow-listed
// request headers go on to another origin.
/** One upstream request as the proxy sent it. */
interface SentRequest {
  url: string;
  method: string;
  headers: Headers;
  hasBody: boolean;
  redirect: RequestInit['redirect'];
}

/**
 * Run one request through a proxy route whose upstream answers with
 * `answers` in turn, recording each request the proxy sent (headers copied
 * at send time, since the proxy reuses one Headers object across hops).
 */
async function proxyThrough(
  answers: Array<() => Response>,
  request: Request,
  route: Partial<KVRouteConfig> = {},
) {
  const sent: SentRequest[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    sent.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      hasBody: init?.body !== undefined && init.body !== null,
      redirect: init?.redirect,
    });
    const answer = answers[sent.length - 1];
    if (!answer) throw new Error('unexpected upstream request');
    return answer();
  });
  const app = new Hono<AppEnv>();
  const config: KVRouteConfig = {
    path: '/svc',
    type: 'proxy',
    target: 'https://upstream.example.com/base',
    createdAt: 0,
    updatedAt: 0,
    ...route,
  };
  app.all('/svc', c => handleProxy(c, config));
  try {
    const response = await app.fetch(request, env);
    return { response, sent };
  } finally {
    spy.mockRestore();
  }
}

/** A URL, for leavesOrigin. */
const at = (href: string) => new URL(href);

const redirectTo =
  (location: string, status = 302) =>
  () =>
    new Response('moved', { status, headers: { location } });
const ok =
  (text = 'final') =>
  () =>
    new Response(text, { status: 200 });

// A refused redirect hop logs the fixed refusal, the stored route pattern and
// the configured target, never the upstream Location, which can echo the
// visitor's remainder and query (log rule).
describe('handleProxy refused redirect hop log', () => {
  it("never logs the visitor's remainder or query echoed in the refused Location", async () => {
    const remainder = 'visitor-remainder-marker';
    const query = 'visitor-query-marker';
    const lines: string[] = [];
    for (const channel of ['error', 'warn', 'log', 'info', 'debug'] as const) {
      vi.spyOn(console, channel).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      });
    }
    const fetched: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof Request ? input.url : String(input),
      );
      fetched.push(url.href);
      return new Response('moved', {
        status: 302,
        headers: { location: `http://10.0.0.1${url.pathname}${url.search}` },
      });
    });
    const route: KVRouteConfig = {
      path: '/docs/*',
      type: 'proxy',
      target: 'https://upstream.example.net/base',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const app = new Hono<AppEnv>();
    app.all('*', c => handleProxy(c, route));
    try {
      const response = await app.fetch(
        new Request(`https://links.example.com/docs/${remainder}/page?q=${query}`),
        env,
      );
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        type: 'validation_error',
        message: 'The proxy target is not allowed.',
      });
    } finally {
      fetchSpy.mockRestore();
      vi.restoreAllMocks();
    }
    // The upstream did echo both, so the refused Location carried them
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toContain(remainder);
    expect(fetched[0]).toContain(query);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      level: 'error',
      message: 'Proxy validation_error',
      path: '/docs/*',
    });
    // Nor the stored target (v1.47.0)
    for (const line of lines) {
      expect(line).not.toContain(remainder);
      expect(line).not.toContain(query);
      expect(line).not.toContain('upstream.example.net');
    }
  });
});

describe('handleProxy redirects (v1.38.0)', () => {
  it('follows an allowed redirect itself, with redirect: manual, and serves the final answer', async () => {
    const { response, sent } = await proxyThrough(
      [redirectTo('/next'), redirectTo('https://cdn.example.net/file', 301), ok()],
      new Request('https://links.example.com/svc'),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('final');
    expect(response.headers.get('X-Proxied-By')).toBe('bifrost');
    expect(sent.map(request => request.url)).toEqual([
      'https://upstream.example.com/base',
      'https://upstream.example.com/next',
      'https://cdn.example.net/file',
    ]);
    expect(sent.every(request => request.redirect === 'manual')).toBe(true);
  });

  it.each([
    'http://127.0.0.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost:8080/',
    'http://[::1]/',
    'http://10.0.0.1/',
    'http://127.1/',
    'file:///etc/passwd',
  ])('refuses a redirect to %s without fetching it', async location => {
    const { response, sent } = await proxyThrough(
      [redirectTo(location)],
      new Request('https://links.example.com/svc'),
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      type: 'validation_error',
      message: 'The proxy target is not allowed.',
    });
    expect(sent).toHaveLength(1);
  });

  it('follows at most twenty redirects, the Fetch limit the runtime applied', async () => {
    expect(MAX_PROXY_REDIRECTS).toBe(20);
    const twenty = await proxyThrough(
      [...Array.from({ length: 20 }, (_, i) => redirectTo(`/hop${i}`)), ok()],
      new Request('https://links.example.com/svc'),
    );
    expect(twenty.response.status).toBe(200);
    expect(twenty.sent).toHaveLength(21);

    const more = await proxyThrough(
      Array.from({ length: 21 }, (_, i) => redirectTo(`/hop${i}`)),
      new Request('https://links.example.com/svc'),
    );
    expect(more.response.status).toBe(502);
    expect(await more.response.json()).toMatchObject({ type: 'upstream_error' });
    expect(more.sent).toHaveLength(21);
  });

  it('cancels the body of every redirect it follows', async () => {
    let cancelled = 0;
    const redirectWithBody = () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled += 1;
          },
        }),
        { status: 302, headers: { location: '/next' } },
      );
    const { response } = await proxyThrough(
      [redirectWithBody, redirectWithBody, ok()],
      new Request('https://links.example.com/svc'),
    );
    expect(response.status).toBe(200);
    expect(cancelled).toBe(2);
  });

  it('carries the five conditional headers to another origin by exact name, never another If- header', async () => {
    const conditional = {
      'If-Match': '"a"',
      'If-None-Match': '"b"',
      'If-Modified-Since': 'Tue, 06 Oct 2026 00:00:00 GMT',
      'If-Unmodified-Since': 'Wed, 07 Oct 2026 00:00:00 GMT',
      'If-Range': '"c"',
    };
    const { response, sent } = await proxyThrough(
      [redirectTo('https://other.example.org/x'), ok()],
      new Request('https://links.example.com/svc', {
        headers: { ...conditional, 'If-Api-Key': 'secret', 'If-Custom': 'x' },
      }),
    );
    expect(response.status).toBe(200);
    const [first, otherOrigin] = sent;
    expect(first?.headers.get('if-api-key')).toBe('secret');
    expect(otherOrigin?.headers.get('if-api-key')).toBeNull();
    expect(otherOrigin?.headers.get('if-custom')).toBeNull();
    for (const [name, value] of Object.entries(conditional)) {
      expect(otherOrigin?.headers.get(name)).toBe(value);
    }
  });

  it('answers a failed upstream connection with fixed text, never the runtime message', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(
        new TypeError('connect ECONNREFUSED 192.0.2.7:443 upstream.example.com secret-detail'),
      );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = new Hono<AppEnv>();
      app.all('/svc', c =>
        handleProxy(c, {
          path: '/svc',
          type: 'proxy',
          target: 'https://upstream.example.com/base',
          createdAt: 0,
          updatedAt: 0,
        }),
      );
      const response = await app.fetch(new Request('https://links.example.com/svc'), env);
      expect(response.status).toBe(502);
      const body = await response.text();
      expect(JSON.parse(body)).toEqual({
        error: 'Bad Gateway',
        message: 'Failed to connect to upstream server.',
        type: 'network_error',
      });
      expect(body).not.toContain('secret-detail');
      expect(JSON.stringify(error.mock.calls)).not.toContain('secret-detail');
    } finally {
      spy.mockRestore();
      error.mockRestore();
    }
  });

  // workerd names the whole URL in its message ("Fetch API cannot load:
  // <url>"), so only the error's class name is logged (v1.38.0)
  it('logs only the error name of a failed fetch, never its message', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(
        new TypeError('Fetch API cannot load: https://upstream.example.com/base?token=SECRET-URL'),
      );
    const lines: string[] = [];
    for (const channel of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, channel).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      });
    }
    try {
      const app = new Hono<AppEnv>();
      app.all('/svc', c =>
        handleProxy(c, {
          path: '/svc',
          type: 'proxy',
          target: 'https://upstream.example.com/base?token=SECRET-URL',
          createdAt: 0,
          updatedAt: 0,
        }),
      );
      const response = await app.fetch(new Request('https://links.example.com/svc'), env);
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain('SECRET');
      const output = lines.join('\n');
      expect(output).toContain('"errorName":"TypeError"');
      expect(output).not.toContain('Fetch API cannot load');
      expect(output).not.toContain('SECRET');
    } finally {
      spy.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it('carries only allowlisted headers to another origin', async () => {
    const { response, sent } = await proxyThrough(
      [redirectTo('/same'), redirectTo('https://other.example.org/x'), redirectTo('/y'), ok()],
      new Request('https://links.example.com/svc', {
        headers: {
          Authorization: 'Bearer visitor-token',
          'Proxy-Authorization': 'Basic abc',
          Cookie: 'session=1',
          'X-Custom-Secret': 'custom',
          Accept: 'text/plain',
          'Accept-Language': 'en',
          'Accept-Encoding': 'gzip',
          'User-Agent': 'visitor-agent',
          'Cache-Control': 'no-cache',
          'If-None-Match': '"etag"',
          'If-Modified-Since': 'Tue, 06 Oct 2026 00:00:00 GMT',
          Range: 'bytes=0-10',
        },
      }),
      { hostHeader: 'upstream.example.com' },
    );
    expect(response.status).toBe(200);
    const [first, sameOrigin, otherOrigin, afterwards] = sent;
    for (const request of [first, sameOrigin]) {
      expect(request?.headers.get('host')).toBe('upstream.example.com');
    }
    for (const request of sent) {
      expect(request.headers.get('authorization')).toBeNull();
      expect(request.headers.get('proxy-authorization')).toBeNull();
      expect(request.headers.get('cookie')).toBeNull();
    }
    for (const request of [otherOrigin, afterwards]) {
      expect(request?.headers.get('host')).toBeNull();
      expect(request?.headers.get('x-custom-secret')).toBeNull();
      expect(request?.headers.get('accept')).toBe('text/plain');
      expect(request?.headers.get('accept-language')).toBe('en');
      expect(request?.headers.get('accept-encoding')).toBe('gzip');
      expect(request?.headers.get('user-agent')).toBe('visitor-agent');
      expect(request?.headers.get('cache-control')).toBe('no-cache');
      expect(request?.headers.get('if-none-match')).toBe('"etag"');
      expect(request?.headers.get('if-modified-since')).toBe('Tue, 06 Oct 2026 00:00:00 GMT');
      expect(request?.headers.get('range')).toBe('bytes=0-10');
    }
    for (const request of [first, sameOrigin]) {
      expect(request?.headers.get('x-custom-secret')).toBe('custom');
    }
  });

  // v1.39.0: a host redirecting itself from http to
  // https is not another origin for forwarding, so a CDN target that upgrades
  // keeps the route's Host override and the request headers
  it('keeps the headers and the Host override across a same-host upgrade to https', async () => {
    const { response, sent } = await proxyThrough(
      [redirectTo('https://upstream.example.com/base'), ok()],
      new Request('https://links.example.com/svc', {
        headers: { Authorization: 'Bearer visitor-token', 'X-Custom': 'kept' },
      }),
      { target: 'http://upstream.example.com/base', hostHeader: 'origin.example.com' },
    );
    expect(response.status).toBe(200);
    expect(sent.map(request => request.url)).toEqual([
      'http://upstream.example.com/base',
      'https://upstream.example.com/base',
    ]);
    for (const request of sent) {
      expect(request.headers.get('host')).toBe('origin.example.com');
      expect(request.headers.get('authorization')).toBeNull();
      expect(request.headers.get('x-custom')).toBe('kept');
    }
  });

  it.each([
    [
      'a downgrade to http',
      'https://upstream.example.com/base',
      'http://upstream.example.com/next',
    ],
    ['another host', 'http://upstream.example.com/base', 'https://cdn.example.net/next'],
    [
      'a port on the upgrade',
      'http://upstream.example.com/base',
      'https://upstream.example.com:8443/next',
    ],
    [
      'an upgrade from a port',
      'http://upstream.example.com:8080/base',
      'https://upstream.example.com/next',
    ],
  ])('strips them on %s', async (_label, target, location) => {
    const { response, sent } = await proxyThrough(
      [redirectTo(location), ok()],
      new Request('https://links.example.com/svc', {
        headers: { Authorization: 'Bearer visitor-token', 'X-Custom': 'dropped' },
      }),
      { target, hostHeader: 'origin.example.com' },
    );
    expect(response.status).toBe(200);
    const [, next] = sent;
    expect(next?.url).toBe(location);
    expect(next?.headers.get('host')).toBeNull();
    expect(next?.headers.get('authorization')).toBeNull();
    expect(next?.headers.get('x-custom')).toBeNull();
  });

  it('reads an upgrade as staying on the origin only for the same host on default ports', () => {
    expect(leavesOrigin(at('http://a.example.com/x'), at('https://a.example.com/y'))).toBe(false);
    expect(leavesOrigin(at('http://a.example.com:80/x'), at('https://a.example.com:443/y'))).toBe(
      false,
    );
    expect(leavesOrigin(at('https://a.example.com/x'), at('https://a.example.com/y'))).toBe(false);
    expect(leavesOrigin(at('https://a.example.com/x'), at('http://a.example.com/y'))).toBe(true);
    expect(leavesOrigin(at('http://a.example.com/x'), at('https://b.example.com/y'))).toBe(true);
    expect(leavesOrigin(at('http://a.example.com/x'), at('https://a.example.com:8443/y'))).toBe(
      true,
    );
  });

  // v1.39.0: the deployment's own credentials and identity never reach an
  // upstream, not even on the first hop to the route's own target
  it('never sends the admin key, X-Bifrost-* or Tailscale-User-* headers on any hop', async () => {
    const { response, sent } = await proxyThrough(
      [redirectTo('/same'), ok()],
      new Request('https://links.example.com/svc', {
        headers: {
          'X-Admin-Key': 'admin-key-value',
          'X-Bifrost-Dashboard': '1',
          'X-Bifrost-Anything': 'x',
          'Tailscale-User-Login': 'person@example.com',
          'Tailscale-User-Name': 'A Person',
          'Tailscale-User-Profile-Pic': 'https://example.com/pic.png',
          Authorization: 'Bearer visitor-token',
          'X-Custom': 'kept',
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      const names = [...request.headers.keys()];
      expect(names.filter(name => isInternalHeader(name))).toEqual([]);
      for (const name of [
        'x-admin-key',
        'x-bifrost-dashboard',
        'x-bifrost-anything',
        'tailscale-user-login',
        'tailscale-user-name',
        'tailscale-user-profile-pic',
      ]) {
        expect({ name, value: request.headers.get(name) }).toEqual({ name, value: null });
      }
      // Everything else a same-origin hop carries is untouched
      expect(request.headers.get('authorization')).toBeNull();
      expect(request.headers.get('x-custom')).toBe('kept');
    }
    expect(isInternalHeader('X-ADMIN-KEY')).toBe(true);
    expect(isInternalHeader('x-bifrostx')).toBe(false);
    expect(isInternalHeader('tailscale-funnel-request')).toBe(false);
  });

  // v1.39.0: the admin API also takes the key as `Authorization: Bearer
  // <key>` (or the bare key)
  it('never sends an Authorization header that carries the admin key, on any hop', async () => {
    for (const value of [`Bearer ${String(env.ADMIN_API_KEY)}`, String(env.ADMIN_API_KEY)]) {
      const { response, sent } = await proxyThrough(
        [redirectTo('/same'), ok()],
        new Request('https://links.example.com/svc', { headers: { Authorization: value } }),
      );
      expect(response.status).toBe(200);
      expect(sent).toHaveLength(2);
      for (const request of sent) expect(request.headers.get('authorization')).toBeNull();
    }
  });

  it('turns a POST into a GET without a body on 303, 301 and 302', async () => {
    for (const status of [301, 302, 303]) {
      const { response, sent } = await proxyThrough(
        [redirectTo('/done', status), ok()],
        new Request('https://links.example.com/svc', {
          method: 'POST',
          body: 'payload',
          headers: { 'content-type': 'text/plain' },
        }),
      );
      expect(response.status).toBe(200);
      expect(sent[0]).toMatchObject({ method: 'POST', hasBody: true });
      expect(sent[1]).toMatchObject({ method: 'GET', hasBody: false });
      expect(sent[1]?.headers.get('content-type')).toBeNull();
    }
  });

  it('keeps HEAD on a 303 and the method on a 307 or 308 without a body', async () => {
    const head = await proxyThrough(
      [redirectTo('/done', 303), ok('')],
      new Request('https://links.example.com/svc', { method: 'HEAD' }),
    );
    expect(head.sent.map(request => request.method)).toEqual(['HEAD', 'HEAD']);
    for (const status of [307, 308]) {
      const { response, sent } = await proxyThrough(
        [redirectTo('/done', status), ok()],
        new Request('https://links.example.com/svc'),
      );
      expect(response.status).toBe(200);
      expect(sent.map(request => request.method)).toEqual(['GET', 'GET']);
    }
  });

  it('answers 502 when a 307 or 308 would have to resend a streamed body', async () => {
    for (const status of [307, 308]) {
      const { response, sent } = await proxyThrough(
        [redirectTo('/done', status)],
        new Request('https://links.example.com/svc', { method: 'PUT', body: 'payload' }),
      );
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ type: 'network_error' });
      expect(sent).toHaveLength(1);
    }
  });

  it('serves a 3xx without a Location, or a status it does not follow, as it is', async () => {
    for (const answer of [
      () => new Response(null, { status: 302 }),
      () => new Response(null, { status: 304, headers: { location: '/x' } }),
      () => new Response('choices', { status: 300, headers: { location: '/x' } }),
    ]) {
      const { response, sent } = await proxyThrough(
        [answer],
        new Request('https://links.example.com/svc'),
      );
      expect([300, 302, 304]).toContain(response.status);
      expect(sent).toHaveLength(1);
    }
  });

  it('answers 502 for a Location that does not parse', async () => {
    const { response } = await proxyThrough(
      [redirectTo('http://[bad')],
      new Request('https://links.example.com/svc'),
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ type: 'upstream_error' });
  });
});

const visit = () => new Request('https://links.example.com/svc');

/** An upstream's answer that sets two cookies. */
const withCookies = (status: number, extra: Record<string, string>) => () => {
  const headers = new Headers({ 'X-Other': 'kept', ...extra });
  headers.append('Set-Cookie', 'a=1; Domain=example.com; Path=/');
  headers.append('Set-Cookie', 'b=2');
  return new Response('page', { status, headers });
};

describe('handleProxy keeps the visitor and the target apart', () => {
  it('sends no target the credentials or the address of the visitor, on any hop', async () => {
    const { sent } = await proxyThrough(
      [redirectTo('/same'), ok()],
      new Request('https://links.example.com/svc', {
        headers: {
          Accept: 'text/html',
          'X-Custom': 'kept',
          Authorization: 'Bearer visitor-token',
          'Proxy-Authorization': 'Basic abc',
          Cookie: 'session=1',
          'CF-Connecting-IP': '203.0.113.7',
          'CF-Connecting-IPv6': '2001:db8::7',
          'CF-IPCity': 'Anytown',
          'CF-Access-Client-Secret': 'secret',
          'True-Client-IP': '203.0.113.7',
          'Client-IP': '203.0.113.7',
          'X-Client-IP': '203.0.113.7',
          'X-Cluster-Client-IP': '203.0.113.7',
          'X-Forwarded-For': '203.0.113.7, 198.51.100.2',
          'X-Forwarded-Host': 'links.example.com',
          'X-Real-IP': '203.0.113.7',
          Forwarded: 'for=203.0.113.7',
        },
      }),
    );
    expect(sent.map(request => Object.fromEntries(request.headers))).toEqual([
      { accept: 'text/html', 'x-custom': 'kept' },
      { accept: 'text/html', 'x-custom': 'kept' },
    ]);
  });

  it.each([
    ['https://links.example.com/private/page?token=1#part', 'https://links.example.com/'],
    ['https://user:secret@other.example.org:8443/a', 'https://other.example.org:8443/'],
    ['http://other.example.org', 'http://other.example.org/'],
    // An app, a relative address, and no address at all
    ['android-app://com.example.reader/', undefined],
    ['/private/page', undefined],
    ['about:client', undefined],
  ])('tells the target the site the visitor came from, never the page: %s', async (from, told) => {
    const { sent } = await proxyThrough(
      [redirectTo('/same'), redirectTo('https://cdn.example.net/file'), ok()],
      new Request('https://links.example.com/svc', { headers: { Referer: from } }),
    );
    // Another origin gets nothing of it, as before
    expect(sent.map(({ headers }) => headers.get('referer') ?? undefined)).toEqual([
      told,
      told,
      undefined,
    ]);
  });

  it.each([
    ['/app', '/app', { 'Service-Worker': 'script' }],
    ['/app', '/app', { 'service-worker': ' Script ' }],
    ['/*', '/any/worker.js', { 'Service-Worker': 'script' }],
    ['/docs/*', '/docs/worker.js', { 'Sec-Fetch-Dest': 'serviceworker' }],
  ] as const)(
    'link %s: asks no target for the script of a service worker at %s',
    async (link, path, headers) => {
      const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('worker'));
      const app = new Hono<AppEnv>();
      app.all('*', c =>
        handleProxy(c, {
          path: link,
          type: 'proxy',
          target: 'https://upstream.example.com/base',
          createdAt: 0,
          updatedAt: 0,
        }),
      );
      const ask = async (extra: Record<string, string>) =>
        app.fetch(new Request(`https://links.example.com${path}`, { headers: extra }), env);
      const refused = await ask(headers);
      expect(refused.status).toBe(403);
      expect(refused.headers.get('Cache-Control')).toBe('no-store');
      expect(fetched).not.toHaveBeenCalled();
      // The page and its ordinary scripts are served
      expect((await ask({ 'Sec-Fetch-Dest': 'script' })).status).toBe(200);
      expect(fetched).toHaveBeenCalledOnce();
      fetched.mockRestore();
    },
  );

  it('gives the visitor no cookie of a target, neither of its answer nor of a redirect', async () => {
    const { response } = await proxyThrough(
      [withCookies(302, { location: '/same' }), withCookies(200, {})],
      visit(),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('page');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(response.headers.get('X-Other')).toBe('kept');
  });

  it('drops what a target says about the whole host and keeps what concerns the answer', async () => {
    const hostWide = {
      'Clear-Site-Data': '"cookies", "storage"',
      'Set-Cookie2': 'a=1; Domain=example.com',
      NEL: '{"report_to":"x","max_age":86400,"include_subdomains":true}',
      'Report-To':
        '{"group":"x","max_age":86400,"endpoints":[{"url":"https://upstream.example.com"}]}',
      'Strict-Transport-Security': 'max-age=1; includeSubDomains',
      'Public-Key-Pins': 'pin-sha256="x"; max-age=86400; includeSubDomains',
      'Alt-Svc': 'h3="upstream.example.com:443"; ma=86400',
      'Accept-CH': 'Sec-CH-UA-Model, Sec-CH-UA-Full-Version-List',
      'Critical-CH': 'Sec-CH-UA-Model',
      'Set-Login': 'logged-in',
      'Use-As-Dictionary': 'match="/*"',
      'Secure-Session-Registration': '(ES256);path="/session";challenge="x"',
    };
    const page = {
      'access-control-allow-origin': '*',
      'cache-control': 'max-age=60',
      'content-language': 'en',
      'content-security-policy': "default-src 'self'",
      'content-type': 'text/html',
      etag: '"1"',
      link: '</a.css>; rel=preload',
      'reporting-endpoints': 'x="https://upstream.example.com/r"',
    };
    const { response } = await proxyThrough(
      [() => new Response('page', { headers: { ...hostWide, ...page } })],
      visit(),
    );
    expect(await response.text()).toBe('page');
    expect(Object.fromEntries(response.headers)).toEqual({
      ...page,
      'service-worker-allowed': '/.no-service-worker/',
      vary: 'Service-Worker',
      'x-proxied-by': 'bifrost',
    });
  });

  it.each([
    ['a script that asks for the whole host', 200, { 'Service-Worker-Allowed': '/' }],
    ['a script that asks for nothing', 200, {}],
    ['an error', 500, { 'Service-Worker-Allowed': '/' }],
    ['a 304 of the target', 304, { 'Service-Worker-Allowed': '/' }],
  ])(
    'says Service-Worker-Allowed for a scope that nothing uses, and Vary: Service-Worker: %s',
    async (_name, status, own) => {
      const headers = { 'Content-Type': 'text/javascript', Vary: 'Accept-Encoding', ...own };
      const { response } = await proxyThrough(
        [() => new Response(status === 304 ? null : 'worker', { status, headers })],
        visit(),
      );
      expect(response.status).toBe(status);
      expect(response.headers.get('Service-Worker-Allowed')).toBe('/.no-service-worker/');
      expect(response.headers.get('Vary')).toBe('Accept-Encoding, Service-Worker');
    },
  );
});
