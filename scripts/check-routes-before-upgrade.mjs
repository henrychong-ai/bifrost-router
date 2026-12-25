#!/usr/bin/env node
/**
 * The routes to look at before an upgrade to v1.60.0 or later: proxy routes, redirects
 * whose target is no longer allowed, wildcards too deep to be found, and every route that
 * a write cannot name as it is stored. The changelog of v1.60.0 explains each word. Read-only: one
 * GET of the route list. It judges by the Worker's own rules, so build `shared` first.
 *
 *   node scripts/check-routes-before-upgrade.mjs https://bifrost.example.com
 *
 * The admin key is asked for at a prompt that does not show it, or read from standard
 * input. It is never an argument, and neither it nor a target is ever printed.
 *
 * Anything but the whole list, as this version knows it, is an error (exit code 1): "none
 * to look at" is only said when every route was judged.
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';
import {
  ExistingRoutePathSchema,
  isInvalidRouteRow,
  isStoredRoute,
  isStoredWildcardTooDeep,
  normalizeRoutePath,
  redirectTargetUrl,
} from '@bifrost/shared';
import { startedDirectly } from './started-directly.mjs';

const TIMEOUT_MS = 30_000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The `meta.version` of the list this script knows (`SCHEMA_VERSION`, `src/kv/schema.ts`). */
export const LIST_VERSION = '2.0.0';

/**
 * A stored text as one printable field, from which the text can be read back: visible ASCII
 * as it is, `%` included, and any other character, a backslash and a quote as `\uXXXX` or
 * `\UXXXXXXXX`. That is how `$'…'` of Bash (4.2 or later) and zsh takes it.
 */
export const printable = value =>
  value.replace(/[^\x21-\x7e]|['\\]/gu, char => {
    const code = char.codePointAt(0);
    return code > 0xffff
      ? `\\U${code.toString(16).padStart(8, '0')}`
      : `\\u${code.toString(16).padStart(4, '0')}`;
  });

/**
 * Whether a write that names `storedPath` acts on the route stored there: the Worker takes
 * the path, and its own path function gives back exactly this path. Any other path it
 * refuses, or it acts on ANOTHER route.
 */
const actsOnItself = storedPath =>
  ExistingRoutePathSchema.safeParse(storedPath).success &&
  normalizeRoutePath(storedPath) === storedPath;

/**
 * What stands in the way of changing the route stored at `storedPath`: nothing (null),
 * capital letters alone, which normalize-case repairs, or anything else (`repair`).
 */
export function obstacle(storedPath) {
  if (actsOnItself(storedPath)) return null;
  return actsOnItself(storedPath.toLowerCase()) ? 'capitals' : 'repair';
}

/**
 * Why each route needs a look: rows of `{ kind, address }`, in the order of the list. A
 * listed path is the one of the stored key, so it is judged as it is.
 */
export function routesToLookAt(routes) {
  return routes.flatMap(route => {
    const kinds = [];
    if (isInvalidRouteRow(route)) kinds.push('unreadable');
    else {
      if (route.type === 'proxy') kinds.push('proxy');
      if (route.type === 'redirect' && !redirectTargetUrl(route.target)) kinds.push('target');
      if (isStoredWildcardTooDeep(route.path)) kinds.push('wildcard');
      const inTheWay = obstacle(route.path);
      if (inTheWay !== null) kinds.push(inTheWay);
    }
    const address = printable(`${route.domain}${route.path}`);
    return kinds.map(kind => ({ kind, address }));
  });
}

const isText = value => typeof value === 'string';
const isCount = value => Number.isSafeInteger(value) && value >= 0;

/** A listed route: a record that cannot be read, or one the Worker can, with its domain. */
const isKnown = route => isInvalidRouteRow(route) || (isStoredRoute(route) && isText(route.domain));

/**
 * The routes of a list answer. Throws unless it is the list of every domain, whole, in the
 * shape that `GET /api/routes` has had since before this upgrade.
 */
export function routesOfAnswer(body) {
  const { routes, meta, targetDomain, supportedDomains } = body?.data ?? {};
  if (body?.success !== true || !Array.isArray(routes)) {
    throw new Error('The answer is not a route list. Is this the address of the admin API?');
  }
  const hasEveryField =
    isText(targetDomain) &&
    Array.isArray(supportedDomains) &&
    supportedDomains.length > 0 &&
    supportedDomains.every(isText) &&
    isText(meta?.version) &&
    [meta.updatedAt, meta.count, meta.total, meta.offset].every(isCount) &&
    typeof meta.hasMore === 'boolean';
  if (!hasEveryField) throw new Error('The answer is a route list in an unknown shape.');
  if (meta.version !== LIST_VERSION) {
    throw new Error('The answer is a route list of an unknown version.');
  }
  if (targetDomain !== 'all') {
    throw new Error('The answer is the route list of one domain only. Does a proxy add X-Domain?');
  }
  const isWhole =
    !meta.hasMore &&
    meta.offset === 0 &&
    meta.count === routes.length &&
    meta.total === routes.length;
  if (!isWhole) throw new Error('The answer is not the whole route list.');
  if (!routes.every(isKnown)) throw new Error('The list holds a route in an unknown shape.');
  if (!routes.every(route => supportedDomains.includes(route.domain))) {
    throw new Error('The list holds a route of a domain that it does not name.');
  }
  return routes;
}

/** Read every route of the admin API at `base`. */
export async function readRoutes(base, key, fetcher = fetch) {
  let url;
  try {
    url = new URL(base);
  } catch {
    throw new Error('The first argument must be the address of the admin API.');
  }
  const isSafe =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!isSafe || url.username || url.password || url.pathname !== '/' || url.search) {
    throw new Error('The address must be https://, a host, and nothing after it.');
  }
  // Checked here, because the runtime's own refusal of a header repeats its value
  if (!/^[\x21-\x7e]+$/.test(key))
    throw new Error('That is no admin key: it is empty or has blanks.');
  // Its class or code only: an error's text can repeat the request
  let reason = 'unknown';
  const response = await fetcher(new URL('/api/routes', url), {
    headers: { 'X-Admin-Key': key },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(error => {
    reason = error?.cause?.code ?? error?.name ?? reason;
    return null;
  });
  if (response === null) throw new Error(`The admin API did not answer (${reason}).`);
  if (!response.ok) throw new Error(`The admin API answered HTTP ${response.status}.`);
  const body = await response.json().catch(() => null);
  return routesOfAnswer(body);
}

/** The key: typed at a prompt that does not show it, or standard input when it is no terminal. */
async function readKey() {
  if (!process.stdin.isTTY) return (await text(process.stdin)).trim();
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const prompt = createInterface({ input: process.stdin, output: silent, terminal: true });
  // After the terminal has stopped showing what is typed
  process.stderr.write('Admin key: ');
  try {
    return await new Promise((resolve, reject) => {
      prompt.once('line', line => resolve(line.trim()));
      prompt.once('close', () => reject(new Error('No key was given.')));
    });
  } finally {
    prompt.close();
    process.stderr.write('\n');
  }
}

async function main([base, ...rest]) {
  if (base === undefined || rest.length > 0) {
    throw new Error('Usage: node scripts/check-routes-before-upgrade.mjs https://<admin API host>');
  }
  const routes = await readRoutes(base, await readKey());
  const found = routesToLookAt(routes);
  for (const { kind, address } of found) console.log(`${kind}\t${address}`);
  const judged = `${routes.length} ${routes.length === 1 ? 'route' : 'routes'} read`;
  console.log(found.length === 0 ? `${judged}, none to look at.` : `${judged}. Look at the above.`);
}

if (startedDirectly(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
