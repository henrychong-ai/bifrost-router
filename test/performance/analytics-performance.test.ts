import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db';
import { getAnalyticsSummary } from '../../src/db/queries';
import {
  createSchema,
  LEGACY_ROWS_PER_STREAM,
  SUMMARY_OPTIONS,
  seedDeterministicRows,
  UNIFIED_ROWS,
} from './analytics-seed';

/**
 * How long the dashboard's summary takes on the seeded data, as information: it
 * has no limit, because it depends on the machine and on what else runs there.
 * analytics-work.test.ts is the verdict. Runs only in its own step
 * (scripts/check-analytics-performance.mjs), alone.
 */

const SUMMARY_RUNS = 3;
const TEST_ENV = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env;
const RUN_BENCHMARK = TEST_ENV['VITE_RUN_ANALYTICS_PERFORMANCE_GATE'] === '1';

describe.skipIf(!RUN_BENCHMARK)('analytics summary time, for information', () => {
  beforeAll(async () => {
    await createSchema();
    await seedDeterministicRows();
  });

  // The long limit is for a busy machine: no time may fail the check here
  it('times three runs after a warm-up', { timeout: 120_000 }, async () => {
    const db = createDb(env.DB);
    await getAnalyticsSummary(db, SUMMARY_OPTIONS);
    const runTimesMs: number[] = [];
    for (let run = 0; run < SUMMARY_RUNS; run += 1) {
      const startedAt = performance.now();
      await getAnalyticsSummary(db, SUMMARY_OPTIONS);
      runTimesMs.push(performance.now() - startedAt);
    }
    expect(runTimesMs).toHaveLength(SUMMARY_RUNS);
    const result = {
      seedRows: LEGACY_ROWS_PER_STREAM * 4 + UNIFIED_ROWS,
      runTimesMs,
      medianMs: runTimesMs.toSorted((a, b) => a - b)[Math.floor(SUMMARY_RUNS / 2)],
    };
    console.log(`ANALYTICS_PERFORMANCE_JSON:${JSON.stringify(result)}`);
  });
});
