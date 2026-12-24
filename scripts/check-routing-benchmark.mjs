/**
 * How long the Worker's own code takes to look a route up, as information
 * (`pnpm run benchmark:routing`).
 *
 * The storage answers at once here (test/performance/route-lookup.bench.ts), so
 * what is measured is processor time: the one thing that
 * test/performance/request-work.test.ts, which counts reads, rounds and parses
 * and is the verdict, cannot see. The time has no limit, because it depends on
 * the machine and on what else runs there. This script fails only when it has no
 * measurement to show: a benchmark that is gone or does not run.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { runMeans } from './routing-benchmark-report.mjs';

const summaryPath = resolve('.ci-artifacts/benchmarks/routing/summary.json');
const outputPath = resolve(dirname(summaryPath), 'run.json');
const benchmarks = ['deep exact hit', 'deep root-wildcard hit', 'deep miss'];

await mkdir(dirname(summaryPath), { recursive: true });
// A report left by an earlier run must never stand in for this one
await rm(summaryPath, { force: true });
await rm(outputPath, { force: true });
const completed = spawnSync(
  process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
  [
    'exec',
    'vitest',
    'bench',
    '--run',
    'test/performance/route-lookup.bench.ts',
    // The JSON reporter carries each test's benchmarks; the default one stays on,
    // so the log still shows the table and any failure
    '--reporter=default',
    '--reporter=json',
    `--outputFile.json=${outputPath}`,
  ],
  { env: { ...process.env, CI: '1' }, stdio: 'inherit' },
);
if (completed.status !== 0) process.exit(completed.status ?? 1);

// One fresh, finite mean per expected name, or this fails (routing-benchmark-report.mjs)
const means = runMeans(JSON.parse(await readFile(outputPath, 'utf8')), benchmarks);
const results = Object.entries(means).map(([name, mean]) => ({
  name,
  meanMicroseconds: Number((mean * 1000).toFixed(2)),
}));
await writeFile(summaryPath, `${JSON.stringify({ results }, null, 2)}\n`);
for (const { name, meanMicroseconds } of results) {
  console.log(`Route lookup, for information: ${name}: ${meanMicroseconds} µs mean`);
}
