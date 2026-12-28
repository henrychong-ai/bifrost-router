/**
 * Does a restored backup serve? Loads what `backup-restore-drill.ts` unpacked into a
 * LOCAL store and asks the Worker of this checkout, run on this computer, for one
 * redirect and one QR code from it.
 *
 *   pnpm run backup:try <the folder that the drill printed as its `destination`>
 *
 * It cannot write to a deployment. It takes that folder and nothing else, the local
 * runtime gets no account, token or remote store, and the script refuses to run while a
 * CLOUDFLARE_ or CF_ variable is set. Every request of the Worker to the network is
 * refused.
 *
 * The local store holds the records as PLAINTEXT. It is a folder inside the drill's own
 * and is removed at the end; after an interrupted run it goes with the drill's folder.
 * The output is counts and fixed words, never a key, a value or a runtime error.
 *
 * It proves the stored records, not the files: proxy and file routes are not tried, nor
 * is a wildcard route. `none to try` means that the backup holds no redirect, or no QR
 * code, that one request can judge.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { StoredQRCodeSchema } from '@bifrost/shared';
import { redirectDestination, redirectStatus } from '../src/handlers/redirect';
import { normalizePath } from '../src/kv/lookup';
import { isRouteKey, parseQRKey, parseRouteKey, QR_KV_NAMESPACE } from '../src/kv/schema';
import { isStoredRoute } from '../src/kv/stored-route';
import { isSensitivePath } from '../src/middleware/sensitive-paths';
import { RESERVED_QR_IDS } from '../src/routes/qr';
import { isValidDomain } from '../src/types';
import { isRecord } from '../src/utils/boundary';
import { RECORDS_FILE } from './backup-restore-drill';
import { startedDirectly } from './started-directly.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url).href);
/** The host of the admin API in the local run; the backup need not know it. */
const ADMIN_HOST = 'bifrost.example.com';

/** This script's own failures: fixed texts, safe to print. */
export class LocalRestoreError extends Error {}

export type Outcome = 'works' | 'failed' | 'none to try';
export interface LocalRestoreResult {
  records: number;
  redirect: Outcome;
  qr: Outcome;
}

type Records = ReadonlyMap<string, unknown>;

/** The one argument, and an environment that names no Cloudflare account. */
export function parseCheckArgs(args: readonly string[], env: NodeJS.ProcessEnv): string {
  const [directory] = args;
  if (args.length !== 1 || !directory || directory.startsWith('-')) {
    throw new LocalRestoreError(
      'Usage: pnpm run backup:try <the folder that the drill printed as its destination>',
    );
  }
  const names = Object.keys(env).filter(name => /^(?:CLOUDFLARE|CF)_/.test(name));
  if (names.length > 0) {
    throw new LocalRestoreError(
      `This check is local only. Unset ${names.toSorted().join(', ')} and run it again.`,
    );
  }
  return resolve(directory);
}

/** The records that the drill unpacked, by key. */
export function parseRecords(text: string): Map<string, unknown> {
  const records = new Map<string, unknown>();
  // A byte order mark at the start is no part of the first record, as in the archive's check
  for (const line of text
    .replace(/^\uFEFF/, '')
    .split('\n')
    .filter(part => part.trim())) {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      record = undefined;
    }
    if (!isRecord(record) || typeof record['key'] !== 'string' || !('value' in record)) {
      throw new LocalRestoreError(`A line of ${RECORDS_FILE} is not a record of the drill`);
    }
    if (records.has(record['key'])) throw new LocalRestoreError(`${RECORDS_FILE} repeats a key`);
    records.set(record['key'], record['value']);
  }
  if (records.size === 0) throw new LocalRestoreError(`${RECORDS_FILE} holds no records`);
  return records;
}

interface Redirect {
  url: string;
  status: number;
  location: string;
}

/**
 * A redirect that a visit to its own address must reach: enabled, no wildcard, with a
 * target that the Worker opens, not at a path that the Worker answers or refuses itself
 * (`/health`), and not under a key that is never looked up (`/Upper`, or a domain with
 * capital letters: a request has it in lower case).
 */
export function findRedirect(records: Records): Redirect | undefined {
  for (const [key, route] of records) {
    if (!isRouteKey(key) || !isStoredRoute(route)) continue;
    if (route.type !== 'redirect' || route.enabled === false) continue;
    const [domain, path] = parseRouteKey(key);
    // An unpaired surrogate has no address
    if (path.includes('*') || !path.isWellFormed()) continue;
    const url = `https://${domain}${path.split('/').map(encodeURIComponent).join('/')}`;
    if (!URL.canParse(url)) continue;
    const { hostname, pathname } = new URL(url);
    if (hostname !== domain || normalizePath(pathname) !== path || isSensitivePath(pathname))
      continue;
    if (/^\/(?:health|api|api\/.*|\.well-known\/security\.txt)$/.test(path)) continue;
    const destination = redirectDestination(route, new URL(url));
    if (destination) return { url, status: redirectStatus(route), location: destination.href };
  }
  return undefined;
}

/**
 * A QR code that can be read, of a domain that this checkout still serves, and whose
 * address is its own: `/api/qr/from-route` answers something else.
 */
export function findQR(records: Records): { url: string; record: unknown } | undefined {
  for (const [key, value] of records) {
    if (!key.startsWith(QR_KV_NAMESPACE)) continue;
    const parsed = StoredQRCodeSchema.safeParse(value);
    if (!parsed.success) continue;
    const [domain, id] = parseQRKey(key);
    if (!isValidDomain(domain) || RESERVED_QR_IDS.has(id)) continue;
    const url = `https://${ADMIN_HOST}/api/qr/${encodeURIComponent(id)}?domain=${domain}`;
    return { url, record: JSON.parse(JSON.stringify(parsed.data)) as unknown };
  }
  return undefined;
}

/** `src/index.ts` as one module. esbuild and the local runtime are those Wrangler brings. */
async function bundleWorker(wranglerRequire: NodeJS.Require): Promise<string> {
  const { build } = wranglerRequire('esbuild');
  const bundle = await build({
    entryPoints: [join(ROOT, 'src/index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['module', 'main'],
    external: ['node:*', 'cloudflare:*'],
    logLevel: 'silent',
    write: false,
  });
  return bundle.outputFiles[0].text;
}

/**
 * Runs `use` on what `start` makes with its stores in a new folder under `directory`. The
 * folder holds the plaintext, so it goes whatever fails: the start, the use or the stop.
 */
export async function withLocalStores<M extends { dispose(): Promise<void> }, R>(
  directory: string,
  start: (state: string) => M,
  use: (runtime: M) => Promise<R>,
): Promise<R> {
  const state = await mkdtemp(join(directory, 'local-stores-'));
  try {
    const runtime = start(state);
    try {
      return await use(runtime);
    } finally {
      await runtime.dispose();
    }
  } finally {
    await rm(state, { recursive: true, force: true });
  }
}

/** What the Worker is deployed with, from the text of wrangler.toml. */
export function runtimeSettings(toml: string) {
  const date = /^compatibility_date\s*=\s*["'](\d{4}-\d{2}-\d{2})["']/m.exec(toml)?.[1];
  if (!date) throw new LocalRestoreError('wrangler.toml has no compatibility_date');
  const flags = /^compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(toml)?.[1] ?? '';
  return {
    compatibilityDate: date,
    compatibilityFlags: [...flags.replace(/#.*$/gm, '').matchAll(/["']([^"']+)["']/g)].map(
      ([, flag]) => flag,
    ),
  };
}

async function outcome<T>(
  found: T | undefined,
  works: (item: T) => Promise<boolean>,
): Promise<Outcome> {
  if (found === undefined) return 'none to try';
  return (await works(found).catch(() => false)) ? 'works' : 'failed';
}

/** Loads the drill's records into a local store and tries one of each kind. */
export async function checkLocalRestore(directory: string): Promise<LocalRestoreResult> {
  const records = parseRecords(await readFile(join(directory, RECORDS_FILE), 'utf8'));
  const require = createRequire(join(ROOT, 'package.json'));
  const wranglerRequire = createRequire(require.resolve('wrangler/package.json'));
  const { Miniflare, NoOpLog, convertV4MiniflareOptions } = wranglerRequire('miniflare');
  const script = await bundleWorker(wranglerRequire);
  const settings = runtimeSettings(await readFile(join(ROOT, 'wrangler.toml'), 'utf8'));
  const adminKey = randomBytes(32).toString('hex');
  const start = (state: string) =>
    new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script,
        ...settings,
        log: new NoOpLog(),
        // The Worker's own log lines are not this check's output
        handleStructuredLogs: () => {},
        // No request.cf from the network, and nothing of the Worker's reaches it
        cf: false,
        outboundService: () => new Response('refused by the local check', { status: 502 }),
        resourcePersistencePath: state,
        resourceTmpPath: state,
        kvNamespaces: ['ROUTES'],
        d1Databases: ['DB'],
        bindings: {
          ENVIRONMENT: 'production',
          ADMIN_API_DOMAIN: ADMIN_HOST,
          ADMIN_API_KEY: adminKey,
        },
      }),
    );
  return withLocalStores(directory, start, async runtime => {
    const kv = await runtime.getKVNamespace('ROUTES');
    for (const [key, value] of records) await kv.put(key, JSON.stringify(value));
    let loaded = 0;
    let cursor: string | undefined;
    do {
      const page = await kv.list({ cursor });
      loaded += page.keys.length;
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    if (loaded !== records.size) {
      throw new LocalRestoreError('The local store does not hold every record');
    }

    const get = (url: string, headers: Record<string, string> = {}): Promise<Response> =>
      runtime.dispatchFetch(url, { headers, redirect: 'manual' });
    return {
      records: records.size,
      redirect: await outcome(findRedirect(records), async ({ url, status, location }) => {
        const response = await get(url);
        return response.status === status && response.headers.get('location') === location;
      }),
      qr: await outcome(findQR(records), async ({ url, record }) => {
        const response = await get(url, { 'X-Admin-Key': adminKey });
        const body: unknown = await response.json();
        return response.status === 200 && isRecord(body) && isDeepStrictEqual(body['data'], record);
      }),
    };
  });
}

/** What a failed check prints: its own fixed texts, or a generic line. */
export function checkFailureMessage(error: unknown): string {
  return error instanceof LocalRestoreError
    ? error.message
    : 'The local check could not run. Nothing outside its folder was changed.';
}

async function main(): Promise<void> {
  const result = await checkLocalRestore(parseCheckArgs(process.argv.slice(2), process.env));
  console.log(JSON.stringify(result));
  const outcomes = [result.redirect, result.qr];
  if (outcomes.includes('failed') || !outcomes.includes('works')) {
    console.error('Not proven: this backup did not show that it serves.');
    process.exitCode = 1;
  }
}

if (startedDirectly(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(checkFailureMessage(error));
    process.exitCode = 1;
  });
}
