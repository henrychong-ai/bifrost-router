import { MAX_ROUTE_KEY_BYTES, MAX_WILDCARD_DEPTH, NewRoutePathSchema } from '@bifrost/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getWildcardCandidates,
  lookupRoute,
  normalizePath,
  type RouteLookup,
} from '../../src/kv/lookup';
import { routeKey } from '../../src/kv/schema';
import { logInvalidServedRoute, readStoredRoute } from '../../src/kv/stored-route';
import type { KVRouteConfig } from '../../src/types';

/**
 * The limit on what one address can cost, and the proof that it changes no
 * answer: the lookup is compared with the one before it over generated addresses.
 */

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).byteLength;
/** The segments before the `/*` of a wildcard path. */
const depth = (wildcard: string) => wildcard.split('/').length - 2;

/** A store that answers at once and notes every key it is asked for. */
function recordingKv(records: ReadonlyMap<string, string> = new Map()) {
  const reads: string[] = [];
  const get = async (key: string) => {
    reads.push(key);
    return records.get(key) ?? null;
  };
  return { reads, kv: { get } as unknown as KVNamespace };
}

/** The candidates before the limit: one for every segment, whatever its length. */
function candidatesBefore(path: string): string[] {
  const segments = path.split('/').filter(Boolean);
  const candidates: string[] = [];
  for (let i = segments.length - 1; i >= 0; i--) {
    const prefixPart = segments.slice(0, i).join('/');
    candidates.push(prefixPart ? `/${prefixPart}/*` : '/*');
  }
  return candidates;
}

const atPath = (route: KVRouteConfig, path: string) =>
  route.path === path ? route : { ...route, path };

/** `lookupRoute` before the limit, kept as the measure of the new one. */
async function lookupBefore(
  kv: KVNamespace,
  domain: string,
  requestPath: string,
): Promise<RouteLookup> {
  const path = normalizePath(requestPath);
  const exact = await readStoredRoute(kv, routeKey(domain, path));
  if (exact.status === 'invalid') {
    logInvalidServedRoute(domain, 'exact');
    return { status: 'invalid' };
  }
  if (exact.status === 'ok' && exact.value.enabled !== false) {
    return { status: 'ok', route: atPath(exact.value, path) };
  }
  const candidates = candidatesBefore(path);
  const routes = await Promise.all(
    candidates.map(candidate => readStoredRoute(kv, routeKey(domain, candidate))),
  );
  for (const [index, wildcard] of routes.entries()) {
    if (wildcard.status === 'invalid') {
      logInvalidServedRoute(domain, 'wildcard');
      return { status: 'invalid' };
    }
    if (wildcard.status === 'ok' && wildcard.value.enabled !== false) {
      const routePath = candidates[index] ?? '';
      return { status: 'ok', route: atPath(wildcard.value, routePath) };
    }
  }
  return { status: 'missing' };
}

/** Where the link that answers is stored, or how the lookup ended. */
const foundAt = async (answer: Promise<RouteLookup>) => {
  const found = await answer;
  return found.status === 'ok' ? found.route.path : found.status;
};

const warn = vi.spyOn(console, 'warn');
beforeEach(() => {
  warn.mockReset();
  warn.mockImplementation(() => {});
});
afterEach(() => {
  warn.mockReset();
});

describe('the work of one lookup has a fixed limit', () => {
  const DOMAIN = 'links.example.com';

  it.each([
    ['8,000 short segments', '/a'.repeat(8_000)],
    ['8,000 encoded slashes', `/${'a%2F'.repeat(8_000)}`],
    ['one segment of 16,000 characters', `/${'a'.repeat(16_000)}`],
    ['long segments', `/${'a'.repeat(100)}`.repeat(160)],
    ['multi-byte segments', `/${'%E6%A3%AE'.repeat(20)}`.repeat(80)],
    ['16,000 slashes', '/'.repeat(16_000)],
  ])('%s', async (_name, address) => {
    expect(getWildcardCandidates(normalizePath(address)).length).toBeLessThanOrEqual(
      MAX_WILDCARD_DEPTH + 1,
    );
    const { kv, reads } = recordingKv();
    expect(await lookupRoute(kv, DOMAIN, address)).toEqual({ status: 'missing' });
    expect(reads.length).toBeLessThanOrEqual(MAX_WILDCARD_DEPTH + 2);
    expect(new Set(reads).size).toBe(reads.length);
    for (const key of reads) expect(bytes(key)).toBeLessThanOrEqual(MAX_ROUTE_KEY_BYTES);
  });

  it('reads the exact key and nine wildcards at most, nearest first', async () => {
    const { kv, reads } = recordingKv();
    await lookupRoute(kv, DOMAIN, '/a'.repeat(30));
    expect(reads).toEqual([
      `${DOMAIN}:${'/a'.repeat(30)}`,
      ...[8, 7, 6, 5, 4, 3, 2, 1, 0].map(count => `${DOMAIN}:${'/a'.repeat(count)}/*`),
    ]);
  });

  it('a key over the limit is not asked for, counted in UTF-8', async () => {
    for (const letter of ['a', '\u00e9', '\u68ee', '\u{1F600}']) {
      const readsOf = async (extra: string) => {
        const room = MAX_ROUTE_KEY_BYTES - bytes(`${DOMAIN}:/`);
        const count = Math.floor(room / bytes(letter));
        const fits = letter.repeat(count) + 'a'.repeat(room - count * bytes(letter));
        const { kv, reads } = recordingKv();
        await lookupRoute(kv, DOMAIN, `/${fits}${extra}`);
        return reads;
      };
      expect(await readsOf('')).toHaveLength(2);
      expect(await readsOf('a')).toEqual([`${DOMAIN}:/*`]);
    }
  });
});

/** Repeatable random numbers (mulberry32), so a failure can be run again. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** One stored link, as a map takes it. */
const linkAt = (path: string): [string, string] => [
  routeKey('links.example.com', path),
  JSON.stringify({ path, type: 'redirect', target: 'https://example.com/' }),
];

describe('the same answer as before for every address', () => {
  const HOSTS = ['links.example.com', 'example.com', 'bifrost.example.com', 'unknown.example'];
  const SEGMENTS = (
    'a b Docs docs REPORT.pdf * . a* a%20b caf%C3%A9 CAF%C3%89 café 森林 %E6%A3%AE 😀 İstanbul ' +
    'a%2Fb %2F %2f%2F %ZZ 50% %253F x%3Fy x%23y %0A %62'
  ).split(' ');

  const make = (random: () => number) => {
    const below = (limit: number) => Math.floor(random() * limit);
    const pick = <T>(list: readonly T[]): T => list[below(list.length)] as T;
    const segment = () => {
      const kind = random();
      if (kind < 0.9) return pick(SEGMENTS);
      // Long ones, so that keys end on both sides of 512 bytes
      return pick(['a', 'é', '森', '😀', '%C3%A9']).repeat(1 + below(kind < 0.97 ? 60 : 300));
    };
    const address = () => {
      const count = random() < 0.85 ? below(7) : below(40);
      let path = '';
      for (let i = 0; i < count; i++) path += `${random() < 0.1 ? '//' : '/'}${segment()}`;
      return `${path}${random() < 0.3 ? '/' : ''}` || '/';
    };
    return { below, pick, address, random };
  };

  /** Links around `path` on `host`: at it, at wildcards above it, and beside it. */
  const linksAround = (
    { pick, random }: ReturnType<typeof make>,
    host: string,
    path: string,
    maxDepth: number,
  ) => {
    const records = new Map<string, string>();
    const add = (at: string, on = host) => {
      const route = { path: at, type: 'redirect', target: `https://example.com/${records.size}` };
      const text = pick([
        JSON.stringify(route),
        JSON.stringify(route),
        JSON.stringify({ ...route, enabled: false }),
        // The record names another path than its key
        JSON.stringify({ ...route, path: '/other' }),
        '{"broken"',
      ]);
      // Nothing can be stored under a longer key
      if (bytes(routeKey(on, at)) <= MAX_ROUTE_KEY_BYTES) records.set(routeKey(on, at), text);
    };
    const stored = normalizePath(path);
    if (random() < 0.25) add(stored);
    for (const wildcard of candidatesBefore(stored)) {
      if (depth(wildcard) <= maxDepth && random() < 0.25) add(wildcard);
    }
    if (random() < 0.3) add('/*', pick(HOSTS));
    return records;
  };

  it('over 3,000 generated addresses and stores: route, precedence, log lines', async () => {
    const generated = make(randomFrom(910));
    const seen = { exact: 0, wildcard: 0, none: 0, invalid: 0, deep: 0, long: 0 };
    for (let round = 0; round < 3_000; round++) {
      const host = generated.pick(HOSTS);
      const address = generated.address();
      const records = linksAround(generated, host, address, MAX_WILDCARD_DEPTH);

      warn.mockClear();
      const before = recordingKv(records);
      const expected = await lookupBefore(before.kv, host, address);
      const expectedLog = warn.mock.calls.map(String);
      warn.mockClear();
      const now = recordingKv(records);
      const actual = await lookupRoute(now.kv, host, address);

      const context = `round ${round}: ${host}${address}`;
      expect({ context, actual, log: warn.mock.calls.map(String) }).toEqual({
        context,
        actual: expected,
        log: expectedLog,
      });
      // The same reads in the same order, without the wildcards deeper than the limit.
      // The first is the exact key, unless that is too long to be read at all
      const path = normalizePath(address);
      const readable = bytes(routeKey(host, path)) <= MAX_ROUTE_KEY_BYTES;
      const within = before.reads.filter(
        (key, index) =>
          (readable && index === 0) || depth(key.slice(host.length + 1)) <= MAX_WILDCARD_DEPTH,
      );
      expect({ context, reads: now.reads }).toEqual({ context, reads: within });

      if (expected.status === 'invalid') seen.invalid++;
      else if (expected.status === 'missing') seen.none++;
      else if (expected.route.path === path) seen.exact++;
      else seen.wildcard++;
      if (within.length < before.reads.length) seen.deep++;
      if (!readable) seen.long++;
    }
    // The comparison met every kind of answer, often
    expect(Object.entries(seen).filter(([, count]) => count <= 50)).toEqual([]);
  });

  it('a wildcard that is accepted is found from below; a deeper one is refused', async () => {
    const generated = make(randomFrom(911));
    /** The wildcards that did not end as they should, of each kind. */
    const wrong: string[] = [];
    const seen = { found: 0, refused: 0 };
    for (let round = 0; round < 1_000; round++) {
      const base = generated.address().replace(/\/+$/, '');
      const wildcard = `${base}/*`;
      const stored = normalizePath(wildcard);
      const key = routeKey('links.example.com', stored);
      const accepted = NewRoutePathSchema.safeParse(wildcard).success;
      if (depth(stored) > MAX_WILDCARD_DEPTH) {
        seen.refused++;
        if (accepted) wrong.push(`accepted: ${wildcard}`);
      }
      if (!accepted || bytes(key) > MAX_ROUTE_KEY_BYTES) continue;
      const route = { path: stored, type: 'redirect', target: 'https://example.com/' };
      const { kv } = recordingKv(new Map([[key, JSON.stringify(route)]]));
      const found = await foundAt(lookupRoute(kv, 'links.example.com', `${base}/x/y/z`));
      if (found !== stored) wrong.push(`${found}: ${wildcard}`);
      seen.found++;
    }
    expect(wrong).toEqual([]);
    expect(seen.found).toBeGreaterThan(50);
    expect(seen.refused).toBeGreaterThan(50);
  });

  it('a deeper wildcard written straight to the store: the nearest one within the limit answers', async () => {
    const deep = `${'/a'.repeat(9)}/*`;
    const { kv } = recordingKv(new Map([linkAt(deep), linkAt('/a/*')]));
    const below = '/a'.repeat(12);
    expect(await foundAt(lookupBefore(kv, 'links.example.com', below))).toBe(deep);
    expect(await foundAt(lookupRoute(kv, 'links.example.com', below))).toBe('/a/*');
  });
});
