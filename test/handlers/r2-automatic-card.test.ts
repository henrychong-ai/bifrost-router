/**
 * The automatic card: a recognised fetcher that asks for a PDF or a film whose
 * link nobody wrote a card for, on a domain the operator named. Through the
 * whole Worker; everybody else, and every other file, is served as before.
 */
import { env } from 'cloudflare:test';
import { AUTOMATIC_PICTURE_DOMAINS, automaticPictureKey } from '@bifrost/shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings, KVRouteConfig } from '../../src/types';
import { ownHostResolver } from '../../src/utils/og-own-host';
import {
  clearAllRoutes,
  clearR2,
  createLegacyRecorderTables,
  createSettlingExecutionContext,
  seedR2Object,
  seedRoute,
} from '../helpers';
import {
  DEFAULT_CARD_IMAGE,
  useAutomaticCards,
  useAutomaticPictures,
  usePreviewBuckets,
} from '../link-preview-config';

usePreviewBuckets();
const turnOn = useAutomaticCards();
const allowPictures = useAutomaticPictures();

const HOST = 'links.example.com';
const AGENTS = {
  whatsapp: 'WhatsApp/2.23.20.0 A',
  linkedin: 'LinkedInBot/1.0 (compatible; Mozilla/5.0)',
  slack: 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
  discord: 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
  telegram: 'TelegramBot (like TwitterBot)',
  imessage:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
};
const CHROME =
  'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36';

/** What each file holds, so that an answer shows which one it is. */
const FILES = {
  'store/north.pdf': 'application/pdf',
  'store/film.mp4': 'video/mp4',
  'store/page.html': 'text/html',
  'store/photo.png': 'image/png',
  'store/pack.zip': 'application/zip',
};

let requests = 0;
/** One request, at an address of its own unless it has a query: no answer is another's cache entry. */
async function send(path: string, agent: string, init: RequestInit = {}, host = HOST) {
  requests += 1;
  const address = path.includes('?') ? path : `${path}?n=${requests}`;
  const { default: worker } = await import('../../src/index');
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://${host}${address}`, {
      ...init,
      headers: { 'User-Agent': agent, ...(init.headers as Record<string, string>) },
      redirect: 'manual',
    }),
    env as unknown as Bindings,
    ctx,
  );
  const body = new TextDecoder().decode(await response.arrayBuffer());
  await settled();
  return { response, body, isCard: body.includes('property="og:title"') };
}
const link = (path: string, target: string, change: Partial<KVRouteConfig> = {}) =>
  seedRoute({ path, type: 'r2', target, createdAt: 1, updatedAt: 1, ...change }, HOST);
/** A stored record as text, for one written outside the API. */
const record = (path: string, change: object = {}) =>
  JSON.stringify({
    path,
    type: 'r2',
    target: 'store/north.pdf',
    createdAt: 1,
    updatedAt: 1,
    ...change,
  });
const downloads = async () =>
  (await env.DB.prepare('SELECT COUNT(*) AS n FROM file_downloads').first<{ n: number }>())?.n;

const panel = async (path: string) => {
  const answer = await ownHostResolver(env as unknown as Bindings).resolve(
    new URL(`https://${HOST}${path}`),
    AbortSignal.timeout(5_000),
  );
  return answer.kind === 'response' ? answer.response.text() : answer.kind;
};

beforeAll(createLegacyRecorderTables);
beforeEach(async () => {
  await clearAllRoutes();
  await clearR2();
  await env.DB.prepare('DELETE FROM file_downloads').run();
  for (const [key, type] of Object.entries(FILES)) await seedR2Object(key, key, type);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the automatic card', () => {
  it('is off as shipped: every app gets the file', async () => {
    await link('/annual-report', 'store/north.pdf');
    for (const agent of Object.values(AGENTS)) {
      expect((await send('/annual-report', agent)).body).toBe('store/north.pdf');
    }
  });

  it('is on for the named domain only', async () => {
    turnOn('secondary.example.net');
    await link('/annual-report', 'store/north.pdf');
    expect((await send('/annual-report', AGENTS.whatsapp)).isCard).toBe(false);
    await seedRoute(
      { path: '/annual-report', type: 'r2', target: 'store/north.pdf', createdAt: 1, updatedAt: 1 },
      'secondary.example.net',
    );
    const there = await send('/annual-report', AGENTS.whatsapp, {}, 'secondary.example.net');
    expect(there.isCard).toBe(true);
  });

  it('has a title from the address and the default image, and says nothing of the file', async () => {
    turnOn(HOST);
    await link('/brochures/garden-tools', 'store/north.pdf');
    const { response, body } = await send('/brochures/garden-tools?utm_source=x', AGENTS.whatsapp);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(body).toContain('<meta property="og:title" content="Garden tools">');
    expect(body).toContain('content="https://assets.example.com/previews/default.png"');
    expect(body).not.toContain('og:description');
    // Nor where the file is stored: that address outlives the link
    expect(body).not.toContain('north');
    expect(body).not.toContain('files.example.com');
    // A card somebody wrote gives it out, as before
    await link('/written', 'store/north.pdf', { previewTitle: 'Written' });
    expect((await send('/written', AGENTS.whatsapp)).body).toContain(
      'href="https://files.example.com/store/north.pdf"',
    );
  });

  it('takes its title from the link, never from what a visitor writes', async () => {
    turnOn(HOST);
    await link('/annual-report', 'store/north.pdf');
    const { body } = await send('/Annual-REPORT?title=Bankrupt', AGENTS.whatsapp);
    expect(body).toContain('content="Annual report"');
    expect(body).not.toContain('Bankrupt');
  });

  it('takes it from the key the link is served at, never from the record’s own path', async () => {
    turnOn(HOST);
    // Written outside the API: the record says another path than its key
    await env.ROUTES.put(`${HOST}:/annual-report`, record('/we-are-bankrupt'));
    const { body } = await send('/annual-report', AGENTS.whatsapp);
    expect(body).toContain('content="Annual report"');
    expect(body).not.toContain('bankrupt');
    // A wildcard is known by its key too, for a card somebody wrote as well
    await env.ROUTES.put(`${HOST}:/reports/*`, record('/reports'));
    await env.ROUTES.put(`${HOST}:/written/*`, record('/written', { previewTitle: 'Written' }));
    for (const path of ['/reports/2026', '/written/2026']) {
      expect(await send(path, AGENTS.whatsapp)).toMatchObject({
        isCard: false,
        body: 'store/north.pdf',
      });
      expect(await panel(path)).toBe('minimal');
    }
    expect(await panel('/annual-report')).toContain('content="Annual report"');
    // And the other way round: a record that calls itself a wildcard is one link
    await env.ROUTES.put(`${HOST}:/single-report`, record('/all/*'));
    expect((await send('/single-report', AGENTS.whatsapp)).body).toContain(
      'content="Single report"',
    );
  });

  it('a forced download keeps the card: it shows only the title and the image', async () => {
    turnOn(HOST);
    await link('/annual-report', 'store/north.pdf', { forceDownload: true });
    const { response, body, isCard } = await send('/annual-report', AGENTS.whatsapp);
    expect(isCard).toBe(true);
    expect(response.headers.get('Content-Disposition')).toBeNull();
    expect(body).not.toContain('north');
    const person = await send('/annual-report', CHROME);
    expect(person.body).toBe('store/north.pdf');
    expect(person.response.headers.get('Content-Disposition')).toContain('attachment');
  });

  it.each(['HEAD', 'GET with a range'])('%s gets the whole card too', async how => {
    turnOn(HOST);
    await link('/annual-report', 'store/north.pdf');
    const init = how === 'HEAD' ? { method: 'HEAD' } : { headers: { Range: 'bytes=0-3' } };
    const { response } = await send('/annual-report', AGENTS.linkedin, init);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
  });

  it.each<[keyof typeof AGENTS, boolean, boolean, boolean]>([
    ['whatsapp', true, true, true],
    ['linkedin', true, true, true],
    ['slack', true, false, false],
    ['discord', true, false, false],
    ['telegram', false, false, false],
    ['imessage', true, true, false],
  ])('%s: a card for the PDF %s, the film %s, the film by its ending %s', async (app, ...cards) => {
    turnOn(HOST);
    await link('/annual-report', 'store/north.pdf');
    await link('/garden-film', 'store/film.mp4');
    await link('/garden-film.mp4', 'store/film.mp4');
    const given: boolean[] = [];
    for (const path of ['/annual-report', '/garden-film', '/garden-film.mp4']) {
      const answer = await send(path, AGENTS[app]);
      expect(answer.response.status).toBe(200);
      given.push(answer.isCard);
    }
    expect(given).toEqual(cards);
    // A card somebody wrote goes to every app
    await link('/garden-film', 'store/film.mp4', { previewTitle: 'In the garden' });
    expect((await send('/garden-film', AGENTS[app])).body).toContain('content="In the garden"');
  });

  it('a person gets the same bytes and headers with and without it', async () => {
    await link('/annual-report', 'store/north.pdf');
    const answer = async (init = {}) => {
      const { response, body } = await send('/annual-report', CHROME, init);
      return { body, headers: Object.fromEntries(response.headers) };
    };
    const before = await answer();
    turnOn(HOST);
    expect(await answer()).toEqual(before);
    expect(before.headers).not.toHaveProperty('vary');
    // Nor does a browser that names itself like an app get a card
    const navigation = { headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } };
    expect((await send('/annual-report', AGENTS.whatsapp, navigation)).isCard).toBe(false);
  });

  it('never enters the cache, and a cached file is not given for it', async () => {
    turnOn(HOST);
    await link('/annual-report', 'store/north.pdf');
    expect((await send('/annual-report?same', CHROME)).isCard).toBe(false);
    expect((await send('/annual-report?same', AGENTS.whatsapp)).isCard).toBe(true);
    expect((await send('/annual-report?same', CHROME)).body).toBe('store/north.pdf');
  });

  it.each([
    ['a web page', 'store/page.html', {}],
    ['a picture', 'store/photo.png', {}],
    ['an archive', 'store/pack.zip', {}],
    ['the choice of no card', 'store/north.pdf', { previewMode: 'none' }],
    [
      'no card, beside a title stored out of band',
      'store/north.pdf',
      { previewMode: 'none', previewTitle: 'T' },
    ],
    ['a mode of another version', 'store/north.pdf', { previewMode: 'picture' }],
    ['a stored title that cannot be served', 'store/north.pdf', { previewTitle: ' T ' }],
  ])('%s: the bare file', async (_label, target, change) => {
    turnOn(HOST);
    await link('/annual-report', target, change);
    const { body, isCard } = await send('/annual-report', AGENTS.whatsapp);
    expect(isCard).toBe(false);
    expect(body).toBe(target);
  });

  it('a wildcard link, a disabled link and a missing file have none', async () => {
    turnOn(HOST);
    await link('/reports/*', 'store/north.pdf');
    await link('/off', 'store/north.pdf', { enabled: false });
    await link('/gone', 'store/not-there.pdf');
    expect((await send('/reports/we-are-bankrupt', AGENTS.whatsapp)).body).toBe('store/north.pdf');
    for (const path of ['/off', '/gone']) {
      const { response, isCard } = await send(path, AGENTS.whatsapp);
      expect([response.status, isCard]).toEqual([404, false]);
    }
  });

  it('logs that a card was automatic, never its title', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    turnOn(HOST);
    await link('/annual-report', 'store/north.pdf');
    await send('/annual-report', AGENTS.whatsapp);
    const lines = log.mock.calls.map(([line]) => String(line));
    const line = lines.find(text => text.includes('R2 link preview'));
    expect(JSON.parse(line ?? '{}')).toMatchObject({ platform: 'whatsapp', automatic: true });
    expect(line).not.toContain('Annual report');
  });
});

describe('downloads', () => {
  it('an app that gets a card downloads nothing; one that gets the file does, as before', async () => {
    await link('/annual-report', 'store/north.pdf');
    await link('/garden-film', 'store/film.mp4');
    // Off: nothing changes in anybody's figures
    await send('/annual-report', AGENTS.whatsapp);
    expect(await downloads()).toBe(1);
    turnOn(HOST);
    expect((await send('/annual-report', AGENTS.whatsapp)).isCard).toBe(true);
    expect((await send('/annual-report', AGENTS.slack)).isCard).toBe(true);
    expect(await downloads()).toBe(1);
    expect((await send('/garden-film', AGENTS.slack)).isCard).toBe(false);
    expect(await downloads()).toBe(2);
    await send('/annual-report', CHROME);
    expect(await downloads()).toBe(3);
  });
});

describe('the dashboard’s own preview of a link', () => {
  it('shows the automatic card, and none where there is none', async () => {
    await link('/annual-report', 'store/north.pdf');
    await link('/plain', 'store/north.pdf', { previewMode: 'none', previewTitle: 'T' });
    await link('/page', 'store/page.html');
    expect(await panel('/annual-report')).toBe('minimal');
    turnOn(HOST);
    const card = await panel('/annual-report');
    expect(card).toContain('content="Annual report"');
    expect(card).not.toContain('files.example.com');
    expect(await panel('/plain')).toBe('minimal');
    expect(await panel('/page')).toBe('minimal');
  });
});

const addressOf = (key: string) => `https://files.example.com/${key}`;
const nameOf = async (file: string) =>
  automaticPictureKey(
    (await env.FILES_BUCKET.head(file))?.etag ?? '',
    '#FFFFFF',
    new TextEncoder().encode('jpeg').buffer,
  );

describe('a picture of the file on the card', () => {
  const FILE = 'store/north.pdf';
  const PATH = '/annual-report';
  const DEFAULT = `https://assets.example.com/${DEFAULT_CARD_IMAGE.key}`;

  /** The picture of `file` as it is now, stored and named by the link. */
  const withPicture = async (file: string, change: Partial<KVRouteConfig> = {}) => {
    const key = await nameOf(file);
    await seedR2Object(key, 'jpeg', 'image/jpeg');
    await link(PATH, file, {
      previewImageBucket: 'files',
      previewImageKey: key,
      previewImageWidth: 1200,
      previewImageHeight: 630,
      ...change,
    });
    return key;
  };

  /** The image a fetcher and the dashboard's panel are given: always the same. */
  const imageOf = async () => {
    const image = /property="og:image" content="([^"]+)"/;
    const given = image.exec((await send(PATH, AGENTS.whatsapp)).body)?.[1];
    expect(image.exec(await panel(PATH))?.[1]).toBe(given);
    return given;
  };

  beforeEach(() => {
    turnOn(HOST);
    allowPictures(HOST);
  });

  it('shows it with the automatic title, and beside a written one', async () => {
    const key = await withPicture(FILE);
    expect(await imageOf()).toBe(addressOf(key));
    const { body } = await send(PATH, AGENTS.whatsapp);
    expect(body).toContain('<meta property="og:title" content="Annual report">');
    expect(body).toContain('<meta property="og:image:width" content="1200">');
    await withPicture(FILE, { previewTitle: 'Mine' });
    expect(await imageOf()).toBe(addressOf(key));
  });

  it('is given to no app that shows the file itself', async () => {
    await withPicture('store/film.mp4');
    expect((await send(PATH, AGENTS.discord)).body).toBe('store/film.mp4');
    expect((await send(PATH, AGENTS.whatsapp)).isCard).toBe(true);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the file was replaced', () => seedR2Object(FILE, 'other bytes', 'application/pdf')],
    [
      'the link leads to another file',
      async () => {
        await seedR2Object('store/b.pdf', 'other bytes', 'application/pdf');
        await withPicture(FILE, { target: 'store/b.pdf' });
      },
    ],
    ['the picture is gone', async () => env.FILES_BUCKET.delete(await nameOf(FILE))],
    [
      'the operator took the domain out',
      async () => void (AUTOMATIC_PICTURE_DOMAINS as string[]).splice(0),
    ],
  ])('the default image shows when %s', async (_label, change) => {
    await withPicture(FILE);
    await change();
    expect(await imageOf()).toBe(DEFAULT);
    const text = (await env.ROUTES.get(`${HOST}:${PATH}`)) ?? '{}';
    await seedRoute({ ...(JSON.parse(text) as KVRouteConfig), previewTitle: 'Mine' }, HOST);
    expect(await imageOf()).toBe(DEFAULT);
  });

  it('a renamed file keeps it: the same bytes', async () => {
    const key = await withPicture(FILE);
    await seedR2Object('store/renamed.pdf', FILE, 'application/pdf');
    await withPicture(FILE, { target: 'store/renamed.pdf' });
    expect(await imageOf()).toBe(addressOf(key));
  });

  it('an image somebody chose is compared with nothing', async () => {
    await withPicture(FILE, { previewTitle: 'Mine', previewImageKey: 'previews/chosen.jpg' });
    await seedR2Object(FILE, 'other bytes', 'application/pdf');
    expect(await imageOf()).toBe(addressOf('previews/chosen.jpg'));
  });

  it('a failed look at the picture costs the card nothing but it', async () => {
    const key = await withPicture(FILE);
    const real = env.FILES_BUCKET.head.bind(env.FILES_BUCKET);
    vi.spyOn(env.FILES_BUCKET, 'head').mockImplementation(async asked => {
      if (asked === key) throw new Error('R2 is away');
      return real(asked);
    });
    expect(await imageOf()).toBe(DEFAULT);
  });
});
