/** The list of routes to look at before an upgrade: the rules, and no false "none to look at". */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ExistingRoutePathSchema, normalizeRoutePath } from '@bifrost/shared';
import {
  LIST_VERSION,
  obstacle,
  printable,
  readRoutes,
  routesOfAnswer,
  routesToLookAt,
} from './check-routes-before-upgrade.mjs';

const BASE = 'https://bifrost.example.com';
const KEY = 'stand-in-key';
const domain = 'links.example.com';
const redirect = (path, target) => ({ domain, path, type: 'redirect', target });
const answer = (routes, { meta = {}, data = {} } = {}) => ({
  success: true,
  data: {
    routes,
    meta: {
      version: LIST_VERSION,
      updatedAt: 1_766_620_800_000,
      count: routes.length,
      total: routes.length,
      offset: 0,
      hasMore: false,
      ...meta,
    },
    targetDomain: 'all',
    supportedDomains: ['example.com', domain],
    ...data,
  },
});
/** The words for one route. */
const kinds = route => routesToLookAt([route]).map(({ kind }) => kind);
const answering = body => async () => Response.json(body);

test('lists what an upgrade affects, by the rules of the Worker', () => {
  const deep = '/a'.repeat(9);
  const found = routesToLookAt([
    redirect('/ok', 'HTTPS://example.com/a'),
    // The URL parser drops the blank, so this one works
    redirect('/mail', ' mailto:a@example.com'),
    redirect('/word', 'ms-word:ofe|u|https://example.com/a.docx'),
    redirect('/slash', 'https:/example.com'),
    redirect('/port', 'https://example.com:99999/'),
    redirect(`${'/a'.repeat(8)}/*`, 'https://example.com/'),
    { ...redirect(`${deep}/*`, 'docs/a.pdf'), type: 'r2' },
    redirect(`/A${deep.slice(2)}/*`, 'https://example.com/'),
    redirect(deep, 'https://example.com/'),
    { domain, path: '/site/*', type: 'proxy', target: 'https://example.com/' },
    { domain, path: '/x', invalid: true },
    redirect('/\u001b[2jcaf\u00e9', 'ftp://example.com/'),
  ]);
  assert.deepEqual(
    found.map(({ kind, address }) => `${kind} ${address}`),
    [
      `target ${domain}/word`,
      `target ${domain}/slash`,
      `target ${domain}/port`,
      `wildcard ${domain}${deep}/*`,
      `wildcard ${domain}/A${deep.slice(2)}/*`,
      `capitals ${domain}/A${deep.slice(2)}/*`,
      `proxy ${domain}/site/*`,
      `unreadable ${domain}/x`,
      `target ${domain}/\\u001b[2jcaf\\u00e9`,
      `repair ${domain}/\\u001b[2jcaf\\u00e9`,
    ],
  );
});

test('judges a stored path as it is, and says when no write can name it', () => {
  const deep = '/a'.repeat(8);
  for (const mark of ['?', '#', '%']) {
    const wildcard = redirect(`${deep}/i${mark}x/*`, 'https://example.com/');
    assert.deepEqual(kinds(wildcard), ['wildcard', 'repair'], mark);
    assert.deepEqual(kinds(redirect(`/p${mark}x`, 'ftp://example.com/')), ['target', 'repair']);
    assert.deepEqual(kinds(redirect(`/p${mark}x`, 'https://example.com/')), ['repair']);
  }
  assert.deepEqual(kinds(redirect('/Promo', 'https://example.com/')), ['capitals']);
});

/** Repeatable random numbers (mulberry32), so a failure can be run again. */
function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Pieces of stored paths: ordinary ones, and each kind that a legacy key can hold. */
const ORDINARY = 'a promo docs café 森 😀 x.pdf * o"b a_b'.split(' ');
const LEGACY = [
  ...'Promo A É İ Σ %61 %41 %2f %2F %3f %25 %2561 %09 %zz % %c3%a9 ? # ?x=1 \\ \\u0009'.split(' '),
  ' ',
  "'",
  '\t',
  '\u0000',
  '\u007f',
];

/** `count` paths of up to four segments, with slashes too many, trailing ones, and wildcards. */
function storedPaths(count, random) {
  const pick = list => list[Math.floor(random() * list.length)];
  return Array.from({ length: count }, () => {
    let path = '';
    for (let left = 1 + Math.floor(random() * 4); left > 0; left--) {
      path += random() < 0.1 ? '//' : '/';
      // Mostly ordinary pieces, so that every answer comes up often
      for (let parts = random() < 0.2 ? 2 : 1; parts > 0; parts--) {
        path += pick(random() < 0.8 ? ORDINARY : LEGACY);
      }
    }
    return path + pick(['', '', '', '', '/', '/*']);
  });
}

/** The stored path that a write of the API would act on when it is sent `path`, if any. */
const actedOn = path =>
  ExistingRoutePathSchema.safeParse(path).success ? normalizeRoutePath(path) : undefined;

test('the word for a stored path is what the path function of the Worker does with it', () => {
  const seen = { null: 0, capitals: 0, repair: 0 };
  for (const path of storedPaths(2_000, randomFrom(160))) {
    const word = obstacle(path);
    seen[word] += 1;
    const context = JSON.stringify({ path, word });
    // No word: a write acts on this route. Any word: it acts on no route, or on another
    assert.equal(actedOn(path) === path, word === null, context);
    if (word === null) continue;
    // `capitals`: once it is in lowercase, a write acts on it. `repair`: not then either
    const lower = path.toLowerCase();
    assert.equal(lower !== path && actedOn(lower) === lower, word === 'capitals', context);
  }
  assert.ok(
    Object.values(seen).every(count => count > 50),
    JSON.stringify(seen),
  );
});

test('names the legacy forms one by one', () => {
  for (const path of ['/shop/', '/a//b', '/p%61', '/a%2fb', '/p?x', '/p#x', '/p%09x', '/p\tx']) {
    assert.equal(obstacle(path), 'repair', path);
  }
  for (const path of ['/Shop/', '/A//b', '/P%61']) assert.equal(obstacle(path), 'repair', path);
  for (const path of ['/', '/*', '/shop', '/a/b/*', '/caf\u00e9', '/a b']) {
    assert.equal(obstacle(path), null, path);
  }
});

/** The text that `printable` was given. */
const back = text =>
  text
    .replace(/\\U([0-9a-f]{8})/g, (_all, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\\u([0-9a-f]{4})/g, (_all, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));

test('prints a path from which the stored one can be read back', () => {
  assert.equal(printable('/p%09x'), '/p%09x');
  assert.equal(printable('/p\tx'), '/p\\u0009x');
  assert.equal(printable('/p\\u0009x'), '/p\\u005cu0009x');
  for (const path of storedPaths(500, randomFrom(161))) {
    assert.match(printable(path), /^[\x21-\x7e]+$/);
    assert.equal(back(printable(path)), path);
  }
});

test('knows the version of the list that this Worker sends', () => {
  const schema = readFileSync(join(import.meta.dirname, '../src/kv/schema.ts'), 'utf8');
  assert.equal(/export const SCHEMA_VERSION = '([^']+)'/.exec(schema)?.[1], LIST_VERSION);
});

test('a readable route that holds `invalid: true` is a route', () => {
  const routes = [
    { ...redirect('/site/*', 'https://example.com/'), type: 'proxy', invalid: true },
    { ...redirect('/word', 'ms-word:x'), invalid: true },
    { ...redirect('/fine', 'https://example.com/'), invalid: true },
    { domain, path: '/broken', invalid: true },
  ];
  assert.deepEqual(routesOfAnswer(answer(routes)), routes);
  assert.deepEqual(
    routesToLookAt(routes).map(({ kind, address }) => `${kind} ${address}`),
    [`proxy ${domain}/site/*`, `target ${domain}/word`, `unreadable ${domain}/broken`],
  );
});

test('takes the whole list and nothing else', () => {
  const routes = [redirect('/a', 'https://example.com/')];
  assert.deepEqual(routesOfAnswer(answer(routes)), routes);
  assert.deepEqual(routesOfAnswer(answer([])), []);
  for (const body of [
    null,
    [],
    'text',
    { success: false, error: 'Unauthorized' },
    { success: true, data: { routes: {} } },
    { success: true, data: { routes } },
    // The list of one domain, empty or not
    answer([], { data: { targetDomain: domain } }),
    answer(routes, { data: { targetDomain: domain } }),
    // Numbers that disagree, with each other or with the list
    answer(routes, { meta: { hasMore: true } }),
    answer(routes, { meta: { total: 2 } }),
    answer(routes, { meta: { count: 0 } }),
    answer(routes, { meta: { count: 2, total: 2 } }),
    answer(routes, { meta: { offset: 1 } }),
    // Another version, or none
    answer(routes, { meta: { version: '3.0.0' } }),
    answer(routes, { meta: { version: '' } }),
    // A route of a domain that the answer does not name
    answer(routes, { data: { supportedDomains: ['example.com'] } }),
    answer([{ domain: 'other.example', path: '/x', invalid: true }]),
    // A field that is missing or of another type
    ...['version', 'updatedAt', 'count', 'total', 'offset', 'hasMore'].flatMap(field => [
      answer([], { meta: { [field]: undefined } }),
      answer([], { meta: { [field]: null } }),
    ]),
    answer([], { data: { meta: undefined } }),
    answer([], { data: { targetDomain: undefined } }),
    answer([], { data: { supportedDomains: undefined } }),
    answer([], { data: { supportedDomains: [] } }),
    answer([null]),
    answer([{ ...routes[0], domain: undefined }]),
    answer([{ ...routes[0], type: 'other' }]),
    answer([{ ...routes[0], target: undefined }]),
    answer([{ ...routes[0], enabled: 'yes' }]),
    answer([{ domain, path: '/a', invalid: 'yes' }]),
  ]) {
    assert.throws(
      () => routesOfAnswer(body),
      /route list|unknown shape|does not name/,
      JSON.stringify(body),
    );
  }
});

test('asks once, with the key in a header, and follows no redirect', async () => {
  const asked = [];
  const routes = await readRoutes(BASE, KEY, async (url, init) => {
    asked.push([String(url), init.headers, init.redirect]);
    return Response.json(answer([]));
  });
  assert.deepEqual(routes, []);
  assert.deepEqual(asked, [[`${BASE}/api/routes`, { 'X-Admin-Key': KEY }, 'error']]);
});

test('fails, without the key in the message, when the list cannot be read', async () => {
  const cases = [
    [BASE, KEY, async () => new Response('no', { status: 401 }), /HTTP 401/],
    [BASE, KEY, async () => new Response('<html>'), /not a route list/],
    [BASE, KEY, async () => Promise.reject(new TypeError(`failed ${KEY}`)), /did not answer/],
    [BASE, '', answering(answer([])), /no admin key/],
    [BASE, `${KEY} \u2028`, answering(answer([])), /no admin key/],
    ['http://bifrost.example.com', KEY, answering(answer([])), /must be https/],
    [`${BASE}/api`, KEY, answering(answer([])), /must be https/],
    ['bifrost', KEY, answering(answer([])), /address of the admin API/],
  ];
  for (const [base, key, fetcher, message] of cases) {
    await assert.rejects(readRoutes(base, key, fetcher), error => {
      assert.match(error.message, message);
      assert.ok(!error.message.includes(KEY));
      return true;
    });
  }
});

test('ends with exit code 1 and says why, never with an empty success', () => {
  const script = join(import.meta.dirname, 'check-routes-before-upgrade.mjs');
  for (const [args, input] of [
    [[], ''],
    [[BASE], ''],
    [[BASE, KEY], KEY],
  ]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
      input,
      encoding: 'utf8',
    });
    assert.equal(status, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /^(?:Usage: |That is no admin key)/);
    assert.ok(!stderr.includes(KEY));
  }
});
