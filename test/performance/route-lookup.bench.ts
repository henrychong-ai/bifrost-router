import { test } from 'vitest';
import { lookupRoute } from '../../src/kv/lookup';
import { routeKey } from '../../src/kv/schema';
import type { KVRouteConfig } from '../../src/types';
import { DEEP_PATH } from './route-lookup-fixture';

const DOMAIN = 'benchmark.example.com';
const BENCH_OPTIONS = { time: 1_000, warmupTime: 200 };

const exactRoute: KVRouteConfig = {
  path: DEEP_PATH,
  type: 'redirect',
  target: 'https://example.com/exact',
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
};

const rootWildcardRoute: KVRouteConfig = {
  path: '/*',
  type: 'redirect',
  target: 'https://example.com/wildcard',
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
};

/**
 * A KV binding that answers at once, so what is measured is the lookup's own
 * processor time: the wildcard candidates, and parsing and validating the
 * record. How often and in which order it reads is counted in
 * request-work.test.ts instead, without a clock. Like the real binding, a read
 * returns the stored JSON as text.
 */
function createKv(routes: ReadonlyMap<string, KVRouteConfig>): KVNamespace {
  const texts = new Map([...routes].map(([key, route]) => [key, JSON.stringify(route)]));
  return { get: async (key: string) => texts.get(key) ?? null } as unknown as KVNamespace;
}

const exactHitKv = createKv(new Map([[routeKey(DOMAIN, DEEP_PATH), exactRoute]]));
const rootWildcardHitKv = createKv(new Map([[routeKey(DOMAIN, '/*'), rootWildcardRoute]]));
const missKv = createKv(new Map());

// Vitest 5: `bench` is a fixture of a test in a `*.bench.ts` file, and the
// benchmarks of one `bench.compare` run one after another. Each keeps its own
// name, which the script reads from the JSON reporter's `benchmarks` field.
test('route lookup, processor time', async ({ bench }) => {
  await bench.compare(
    bench('deep exact hit', async () => {
      await lookupRoute(exactHitKv, DOMAIN, DEEP_PATH);
    }),
    bench('deep root-wildcard hit', async () => {
      await lookupRoute(rootWildcardHitKv, DOMAIN, DEEP_PATH);
    }),
    bench('deep miss', async () => {
      await lookupRoute(missKv, DOMAIN, DEEP_PATH);
    }),
    BENCH_OPTIONS,
  );
});
