/** The public gallery page and the dashboard's preview, through the whole Worker. */
import { env } from 'cloudflare:test';
import {
  EXAMPLE_GALLERY_SITE,
  GALLERY_MAX_LINKS,
  GALLERY_SITES,
  type GalleryColours,
  type GallerySite,
  isGalleryDomain,
  SUPPORTED_DOMAINS,
} from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { galleryLinkUrl, renderGalleryPage } from '../../src/gallery/page';
import { SAMPLE_CONTENT } from '../../src/gallery/samples';
import worker from '../../src/index';
import { type Bindings, DOMAIN_SERVICE_FALLBACK } from '../../src/types';
import { clearAllRoutes, createSettlingExecutionContext } from '../helpers';
import {
  ADMIN_HOST,
  API_KEY,
  brokenDb,
  call,
  create,
  DOMAIN,
  freshGalleryTables,
  GALLERIES,
  hangingOn,
  link,
  listedPaths,
  update,
} from './helpers';

/** The sites an operator configured, if any: read before the tests add theirs. */
const configured = Object.values(GALLERY_SITES) as GallerySite[];

async function visit(
  path = '/',
  options: {
    domain?: string;
    method?: string;
    headers?: Record<string, string>;
    env?: Partial<Bindings>;
  } = {},
): Promise<Response> {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://${options.domain ?? DOMAIN}${path}`, {
      method: options.method ?? 'GET',
      ...(options.headers && { headers: options.headers }),
      redirect: 'manual',
    }),
    { ...env, ADMIN_API_DOMAIN: ADMIN_HOST, ...options.env } as Bindings,
    ctx,
  );
  await settled();
  return response;
}
const switchOn = (changes: Record<string, boolean> = {}, domain: string = DOMAIN) =>
  call('PUT', `/gallery/settings?domain=${domain}`, { enabled: true, ...changes });
/** The gallery of `DOMAIN` as the dashboard gets it. */
const listing = async () => {
  const { body } = await call('GET', `/gallery?domain=${DOMAIN}`);
  const galleries = body.data?.['galleries'] as {
    links: { title: string }[];
    omitted: number;
    pending: number;
  }[];
  return galleries[0];
};

/** A listed row and the stored link behind it, both written past the API. */
const insertRow = async (
  path: string,
  title: string,
  description: string | null,
  featured = 0,
  stored: Record<string, unknown> | null = {},
) => {
  await env.DB.prepare(
    "INSERT INTO gallery_links (domain, path, listed, title, description, link_group, kind, featured, version) VALUES (?, ?, 1, ?, ?, 'other', 'page', ?, 1)",
  )
    .bind(DOMAIN, path, title, description, featured)
    .run();
  if (stored === null) return;
  const route = {
    path,
    type: 'redirect',
    target: 'https://example.com/',
    showInGallery: true,
    galleryTitle: title,
    galleryDescription: description,
    galleryFeatured: featured === 1,
    createdAt: 1,
    updatedAt: 1,
    ...stored,
  };
  await env.ROUTES.put(`${DOMAIN}:${path}`, JSON.stringify(route));
};

/** The recorded page views. */
const views = () =>
  env.DB.prepare('SELECT domain, path, query_string, referrer FROM page_views').all();
/** The titles a visitor reads, in order. */
const titles = async () =>
  [...(await (await visit()).text()).matchAll(/referrerpolicy="same-origin">([^<]*)</g)].map(
    ([, title]) => title,
  );
const preview = async (domain: string, options = {}) =>
  call('GET', `/gallery/preview?domain=${domain}`, undefined, options);

beforeEach(async () => {
  await clearAllRoutes();
  await freshGalleryTables();
});
afterEach(() => vi.restoreAllMocks());

describe('the root of a gallery domain', () => {
  it('keeps its 404 on every domain until the gallery is switched on', async () => {
    await create(link());
    for (const domain of GALLERIES) {
      const response = await visit('/', { domain });
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toContain('application/json');
    }
    await switchOn();
    expect((await visit()).status).toBe(200);
    // One domain's switch is that domain's alone
    expect((await visit('/', { domain: 'user1.example.com' })).status).toBe(404);
    await switchOn({ enabled: false });
    expect((await visit()).status).toBe(404);
  });

  it('shows the listed links without their target, and is never stored', async () => {
    await create(link({ galleryDescription: 'What to send us' }));
    await create({ path: '/unmarked', type: 'redirect', target: 'https://example.com/other' });
    await switchOn();
    const response = await visit();
    const html = await response.text();
    expect(html).toContain('href="https://links.example.com/onboarding"');
    expect(html).toContain('Onboarding pack');
    expect(html).toContain('What to send us');
    expect(html).not.toMatch(/hidden-target|forms\.example|unmarked/);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('drops a link at the next load once it is unmarked, disabled or deleted', async () => {
    const paths = ['/one', '/two', '/three', '/stays'];
    for (const path of paths) await create(link({ path, galleryTitle: `Title ${path}` }));
    await switchOn();
    const before = await (await visit()).text();
    for (const path of paths) expect(before).toContain(`Title ${path}`);
    await update('/one', { showInGallery: false });
    expect(await (await visit()).text()).not.toContain('Title /one');
    await update('/two', { enabled: false });
    expect(await (await visit()).text()).not.toContain('Title /two');
    await call('DELETE', `/routes?domain=${DOMAIN}&path=/three`);
    const after = await (await visit()).text();
    expect(after).not.toContain('Title /three');
    expect(after).toContain('Title /stays');
  });

  it('gives way to an enabled link at /, and to one that cannot be read', async () => {
    await create(link());
    await switchOn();
    await create({ path: '/', type: 'redirect', target: 'https://example.com/' });
    const redirect = await visit();
    expect(redirect.headers.get('location')).toBe('https://example.com/');
    await update('/', { enabled: false });
    expect((await visit()).status).toBe(200);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await env.ROUTES.put(`${DOMAIN}:/`, '{"path":"/"}');
    expect((await visit()).status).toBe(404);
  });

  it('answers only a read of the root itself', async () => {
    await create(link());
    await switchOn();
    expect((await visit('/', { method: 'POST' })).status).toBe(404);
    expect((await visit('/something')).status).toBe(404);
    expect((await visit('//?utm_source=x')).status).toBe(200);
    const head = await visit('/', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('is never at the root of another domain, and a main one still answers with its website', async () => {
    await create(link());
    await switchOn();
    const others = SUPPORTED_DOMAINS.filter(domain => !isGalleryDomain(domain));
    const main = Object.keys(DOMAIN_SERVICE_FALLBACK);
    expect(main).toEqual(['example.com']);
    expect(others).toEqual(expect.arrayContaining(main));
    /** The website behind a service binding, saying which one it is. */
    const websites = Object.fromEntries(
      Object.entries(DOMAIN_SERVICE_FALLBACK).map(([domain, binding]) => [
        binding,
        { fetch: async () => new Response(`The website of ${domain}`) } as unknown as Fetcher,
      ]),
    );
    for (const domain of others) {
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO gallery_settings (domain, enabled, indexable, updated_at) VALUES (?, 1, 1, 1)',
        ).bind(domain),
        env.DB.prepare(
          "INSERT INTO gallery_links (domain, path, listed, title, version) VALUES (?, '/onboarding', 1, 'Stray', 1)",
        ).bind(domain),
      ]);
      await env.ROUTES.put(`${domain}:/onboarding`, JSON.stringify({ ...link(), updatedAt: 1 }));
      const response = await visit('/', { domain, env: websites });
      const text = await response.text();
      expect(text).not.toContain('Stray');
      const website = main.includes(domain) ? `The website of ${domain}` : null;
      expect([response.status, response.ok ? text : null]).toEqual([website ? 200 : 404, website]);
      await env.ROUTES.delete(`${domain}:/onboarding`);
    }
  });

  it('sends visitors to the website while the list is empty or alone cannot be read', async () => {
    await switchOn();
    const empty = await visit();
    expect(empty.status).toBe(302);
    expect(empty.headers.get('location')).toBe('https://example.com/');
    expect(empty.headers.get('cache-control')).toBe('no-store');

    // Only the list fails: the switch was read as on
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await env.DB.prepare('DROP TABLE gallery_links').run();
    const down = await visit();
    expect(down.status).toBe(302);
    expect(down.headers.get('location')).toBe('https://example.com/');
    const logged = errors.mock.calls.map(String).join('\n');
    expect(logged).toContain('gallery-read-failed');
    expect(logged).not.toMatch(/D1_ERROR|gallery_links/);
  });

  it('changes nothing on any domain while the switch cannot be read', async () => {
    await create(link());
    const usual = await (await visit()).text();
    await switchOn();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const domain of GALLERIES) {
      expect((await visit('/', { domain, env: { DB: brokenDb } })).status).toBe(404);
    }
    expect(errors.mock.calls.map(String).join()).toContain('gallery-settings-unread');
    errors.mockClear();
    // The code runs before its migration, on an otherwise working database
    await env.DB.prepare('DROP TABLE gallery_settings').run();
    await env.DB.prepare('DROP TABLE gallery_links').run();
    const early = await visit();
    expect(early.status).toBe(404);
    expect(await early.text()).toBe(usual);
    expect(errors.mock.calls.map(String).join()).not.toContain('gallery');
  });

  it('asks only for the switch while the gallery is off, and not for long', async () => {
    const asked: string[] = [];
    const watching = new Proxy(env.DB, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== 'function') return value;
        if (property === 'prepare') {
          return (sql: string) => {
            asked.push(sql);
            return target.prepare(sql);
          };
        }
        return value.bind(target);
      },
    });
    expect((await visit('/', { env: { DB: watching } })).status).toBe(404);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('gallery_settings');

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const started = Date.now();
    expect((await visit('/', { env: { DB: hangingOn('gallery_settings') } })).status).toBe(404);
    expect(Date.now() - started).toBeLessThan(2_500);
  });

  it('does not wait for a list that never answers', async () => {
    await create(link());
    await switchOn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const answer = await visit('/', { env: { DB: hangingOn('gallery_links') } });
    expect(answer.headers.get('location')).toBe('https://example.com/');
  });

  it('shows a full page at the limit; the dashboard, not each view, says what is left out', async () => {
    for (let i = 0; i < GALLERY_MAX_LINKS + 2; i++) await insertRow(`/l${i}`, `Link ${i}`, null);
    await switchOn();
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const html = await (await visit()).text();
    expect(html.match(/<li class="row/g)).toHaveLength(GALLERY_MAX_LINKS);
    expect(warnings.mock.calls.map(String).join()).not.toContain('gallery');
    expect(await listing()).toMatchObject({ omitted: 2, pending: 0 });
  });

  it('records the view, with credential values redacted, and no view for a redirect', async () => {
    await env.DB.prepare('DROP TABLE IF EXISTS page_views').run();
    await env.DB.prepare(
      `CREATE TABLE page_views (id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL,
        path TEXT NOT NULL, query_string TEXT, referrer TEXT, user_agent TEXT, country TEXT,
        city TEXT, colo TEXT, continent TEXT, http_protocol TEXT, timezone TEXT, ip_address TEXT,
        created_at INTEGER DEFAULT (unixepoch()) NOT NULL)`,
    ).run();
    await switchOn();
    await visit();
    expect((await views()).results).toEqual([]);
    await create(link());
    await visit('/?token=live-secret&utm_source=mail', {
      headers: { Referer: 'https://a.example/?token=live-secret' },
    });
    expect((await views()).results).toEqual([
      {
        domain: DOMAIN,
        path: '/',
        query_string: '?token=[redacted]&utm_source=mail',
        referrer: 'https://a.example/?token=[redacted]',
      },
    ]);
  });
});

describe('each entry is held against its stored link', () => {
  beforeEach(async () => {
    await insertRow('/good', 'Good', null);
    await switchOn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it.each<[string, Record<string, unknown> | null]>([
    ['is gone', null],
    ['cannot be read', { target: 7 }],
    ['is not marked', { showInGallery: false }],
    ['never was marked', { showInGallery: undefined }],
    ['is disabled', { enabled: false }],
    ['opens a private site', { target: 'https://dash.your-tailnet.ts.net/x' }],
    ['carries a credential', { target: 'https://example.com/?token=x' }],
    ['opens a private address', { target: 'http://10.0.0.1/' }],
    ['has no title', { galleryTitle: '' }],
  ])('not shown when the stored link %s', async (_what, stored) => {
    await insertRow('/bad', 'Bad', null, 1, stored);
    expect(await titles()).toEqual(['Good']);
    // The dashboard's preview is the same page
    const drawn = await call('GET', `/gallery/preview?domain=${DOMAIN}`);
    expect(drawn.body.data?.['html']).toBe(await (await visit()).text());
    const { links, omitted, pending } = (await listing())!;
    expect(links.map(({ title }) => title)).toEqual(['Good']);
    expect({ omitted, pending }).toEqual({ omitted: 0, pending: 1 });
  });

  it('takes the texts, the place and the order from the stored link, never the old title', async () => {
    await insertRow('/a', 'Aaa', 'Old text', 0, { galleryTitle: 'Zebra', galleryDescription: '' });
    await insertRow('/z', 'Zzz', null, 0, { galleryTitle: 'Apple', updatedAt: 9 });
    expect(await titles()).toEqual(['Apple', 'Good', 'Zebra']);
    expect(await (await visit()).text()).not.toMatch(/Aaa|Zzz|Old text/);
  });

  it('asks once for all of them, and not at all while the gallery is off', async () => {
    for (let i = 0; i < 20; i++) await insertRow(`/l${i}`, `Link ${i}`, null);
    const asked: unknown[] = [];
    const watching = new Proxy(env.ROUTES, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (Array.isArray(args[0])) asked.push(args[0]);
          return value.apply(target, args);
        };
      },
    });
    await visit('/', { env: { ROUTES: watching } });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toHaveLength(21);
    await switchOn({ enabled: false });
    await visit('/', { env: { ROUTES: watching } });
    expect(asked).toHaveLength(1);
  });

  it.each(['fails', 'never answers'])(
    'the website when the stored links cannot be read: the read %s',
    async how => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const broken = new Proxy(env.ROUTES, {
        get(target, property) {
          const value = Reflect.get(target, property) as unknown;
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            if (!Array.isArray(args[0])) return value.apply(target, args);
            return how === 'fails'
              ? Promise.reject(new Error('KV GET failed: 500 /good'))
              : new Promise(() => {});
          };
        },
      });
      const answer = await visit('/', { env: { ROUTES: broken } });
      expect(answer.status).toBe(302);
      expect(answer.headers.get('location')).toBe('https://example.com/');
      const line = errors.mock.calls.map(String).find(text => text.includes('gallery-check'));
      expect(line).toContain(DOMAIN);
      expect(line).not.toMatch(/good|KV GET/i);
    },
  );

  it('the website when nothing listed may be shown', async () => {
    await env.ROUTES.delete(`${DOMAIN}:/good`);
    expect((await visit()).status).toBe(302);
  });

  it('a link restored straight into KV without its mark, or with another title, is right at once', async () => {
    await create(link());
    expect(await titles()).toContain('Onboarding pack');
    const stored = (await env.ROUTES.get(`${DOMAIN}:/onboarding`, 'json')) as object;
    const restore = (change: object) =>
      env.ROUTES.put(
        `${DOMAIN}:/onboarding`,
        JSON.stringify({ ...stored, updatedAt: 1, ...change }),
      );
    await restore({ galleryTitle: 'As it was' });
    expect(await titles()).toEqual(['As it was', 'Good']);
    await restore({ showInGallery: false });
    expect(await titles()).toEqual(['Good']);
  });

  it('a link that takes the path of a removed one is not shown, the list out of reach at both', async () => {
    await create(link());
    const down = { env: { DB: brokenDb } };
    await call('DELETE', `/routes?domain=${DOMAIN}&path=/onboarding`, undefined, down);
    const other = { path: '/onboarding', type: 'redirect', target: 'https://example.com/other' };
    expect((await call('POST', `/routes?domain=${DOMAIN}`, other, down)).status).toBe(201);
    // Its entry is still in the list
    expect(await listedPaths()).toContain('/onboarding');
    expect(await titles()).toEqual(['Good']);
  });
});

describe('the page itself', () => {
  it('escapes every stored text and encodes the address', async () => {
    const attack = `"><script>alert(1)</script><img src=x onerror='x'>&`;
    await insertRow(`/a"><script>b`, attack, attack, 1);
    await insertRow('/c', attack, attack);
    await switchOn();
    const html = await (await visit()).text();
    expect(html).not.toMatch(/<script|<img src=x|onerror='/);
    expect(html).toContain('&lt;script&gt;alert(1)');
    expect(html).toContain('href="https://links.example.com/a%22%3E%3Cscript%3Eb"');
    expect(galleryLinkUrl(DOMAIN, '/資料/a b?x#y')).toBe(
      'https://links.example.com/%E8%B3%87%E6%96%99/a%20b%3Fx%23y',
    );
    // A `..` segment would lead to another link
    expect(galleryLinkUrl(DOMAIN, '/a/../b')).toBe('https://links.example.com/a%2F../b');
  });

  it('allows its own style and nothing else, as shipped', async () => {
    await create(link());
    await switchOn();
    const response = await visit();
    const html = await response.text();
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(css));
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    expect(response.headers.get('content-security-policy')).toBe(
      [
        "default-src 'none'",
        `style-src 'sha256-${hash}'`,
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
    expect(html).not.toMatch(/<script|<iframe|<form| style=| on\w+=/);
    // Nothing of another host: no picture, no typeface, no statistics
    expect(html).not.toMatch(/<img|@font-face|rel="(?:icon|preload)"/);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
  });

  it('is closed to search engines until its own switch opens it', async () => {
    await create(link());
    await switchOn();
    const closed = await visit();
    expect(closed.headers.get('x-robots-tag')).toBe('noindex');
    expect(await closed.text()).toContain('<meta name="robots" content="noindex">');
    await switchOn({ indexable: true });
    const open = await visit();
    expect(open.headers.get('x-robots-tag')).toBeNull();
    const html = await open.text();
    expect(html).not.toContain('noindex');
    expect(html).toContain('<link rel="canonical" href="https://links.example.com/">');
  });
});

describe('GET /api/gallery/preview', () => {
  it.each(GALLERIES)('draws marked samples for %s, switched off', async domain => {
    const answer = await preview(domain);
    expect(answer.status).toBe(200);
    expect(answer.body.data?.['sample']).toBe(true);
    const html = String(answer.body.data?.['html']);
    expect(html).toContain('Sample links.');
    expect(html).toContain('has no link to show now');
    // `useGalleries` names each site after its domain
    expect(html).toContain(`<h1>${domain}</h1>`);
    // A sample never carries an address on the domain itself
    expect(html).not.toContain(`href="https://${domain}/sample`);
    expect(answer.response.headers.get('x-robots-tag')).toBe('noindex');
    expect(answer.response.headers.get('cache-control')).toBe('no-store');
  });

  it('is the very page a visitor gets, once a link is marked', async () => {
    await create(link({ galleryFeatured: true }));
    await create(link({ path: '/two', galleryTitle: 'Two' }));
    const before = await preview(DOMAIN);
    expect(before.body.data?.['sample']).toBe(false);
    await switchOn();
    expect(await (await visit()).text()).toBe(before.body.data?.['html']);
  });

  it('takes the admin key, and a domain that has a gallery', async () => {
    const unsigned = await visit(`/api/gallery/preview?domain=${DOMAIN}`, { domain: ADMIN_HOST });
    expect(unsigned.status).toBe(401);
    expect(await unsigned.text()).not.toContain('<html');
    // Never through a link domain, key or not
    const outside = await visit(`/api/gallery/preview?domain=${DOMAIN}`, {
      headers: { 'X-Admin-Key': API_KEY },
    });
    expect(outside.status).toBe(404);
    expect((await preview('example.com')).status).toBe(400);
    expect((await call('GET', '/gallery/preview')).status).toBe(400);
  });
});

/** WCAG 2 relative luminance and contrast. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(at => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].toSorted((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe("the operator's site", () => {
  const site: GallerySite = {
    ...EXAMPLE_GALLERY_SITE,
    name: 'Smith & "Sons"',
    intro: 'All <our> links',
    picture: { url: 'https://assets.example.com/a.jpg?x="1&y=2', alt: 'A "sign"' },
    font: { family: 'Georgia, serif', file: 'https://fonts.example.com/brand.woff2' },
    footer: [{ label: 'Contact & map', url: 'https://example.com/contact?a=1&b=2' }],
  };
  const draw = (change: Partial<GallerySite> = {}) =>
    renderGalleryPage({
      domain: DOMAIN,
      site: { ...site, ...change },
      content: SAMPLE_CONTENT,
      indexable: true,
    });

  it('puts its name, picture, typeface and links on the page, each escaped', async () => {
    const { html, headers } = await draw();
    expect(html).toContain('<h1>Smith &amp; &quot;Sons&quot;</h1>');
    expect(html).toContain('All &lt;our&gt; links');
    expect(html).toContain('alt="A &quot;sign&quot;"');
    expect(html).toContain('<link rel="icon" href="https://assets.example.com/a.jpg?x=');
    expect(html).toContain('href="https://example.com/contact?a=1&amp;b=2">Contact &amp; map</a>');
    expect(html).toContain('src:url("https://fonts.example.com/brand.woff2")');
    expect(html).toContain('--font:Gallery,Georgia, serif;');
    const policy = headers['Content-Security-Policy'];
    expect(policy).toContain(
      'img-src https://assets.example.com; font-src https://fonts.example.com;',
    );
  });

  it('opens its policy for a picture or a typeface only when it has one', async () => {
    const plain = await draw({ picture: null, font: { family: 'serif', file: null } });
    expect(plain.headers['Content-Security-Policy']).not.toMatch(/img-src|font-src/);
    expect(plain.html).not.toMatch(/<img|@font-face|rel="icon"/);
  });
});

describe('the colours of the example, and of every configured site', () => {
  const modes = [EXAMPLE_GALLERY_SITE, ...configured].flatMap(({ name, light, dark }) => [
    [`${name}, light`, light] as [string, GalleryColours],
    [`${name}, dark`, dark] as [string, GalleryColours],
  ]);
  it.each(modes)('%s: text reaches 4.5:1, icons and focus rings 3:1', (_name, colours) => {
    const failures: string[] = [];
    const check = (need: number, ink: keyof GalleryColours, ground: keyof GalleryColours) => {
      // A gradient ground is judged at each of its colours
      for (const stop of colours[ground].match(/#[0-9A-F]{6}/gi) ?? []) {
        const ratio = contrast(colours[ink], stop);
        if (ratio < need) failures.push(`${ink} on ${ground} ${stop}: ${ratio.toFixed(2)}`);
      }
    };
    for (const ink of ['text', 'muted', 'link', 'groupTitle'] as const) check(4.5, ink, 'page');
    for (const ink of ['text', 'muted', 'link'] as const) check(4.5, ink, 'card');
    for (const ink of ['headerTitle', 'headerText'] as const) check(4.5, ink, 'header');
    for (const ink of ['leadLink', 'leadText', 'leadMuted', 'leadLabel'] as const) {
      check(4.5, ink, 'lead');
    }
    check(3, 'icon', 'iconGround');
    check(3, 'leadIcon', 'leadIconGround');
    check(3, 'ring', 'page');
    check(3, 'leadRing', 'page');
    expect(failures).toEqual([]);
  });
});
