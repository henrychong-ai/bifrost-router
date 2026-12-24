/**
 * How long the dashboard's analytics summary takes, as information
 * (`pnpm run benchmark:analytics`): no limit, because the time depends on the
 * machine and on what else runs there. What the summary asks of the database is
 * counted in test/performance/analytics-work.test.ts, which is the verdict. This
 * script fails only when it has no time to show.
 */
import { spawnSync } from 'node:child_process';

const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const completed = spawnSync(
  command,
  [
    'exec',
    'vitest',
    'run',
    'test/performance/analytics-performance.test.ts',
    '--reporter=verbose',
    // Vitest 5 caches transformed modules on disk by default (fsModuleCache),
    // and the cached copy keeps the `import.meta.env` the file was first
    // transformed with: after a plain `pnpm test` the gate read the flag
    // below as unset and skipped the measurement
    '--fsModuleCache=false',
  ],
  {
    env: { ...process.env, CI: '1', VITE_RUN_ANALYTICS_PERFORMANCE_GATE: '1' },
    encoding: 'utf8',
  },
);

process.stdout.write(completed.stdout ?? '');
process.stderr.write(completed.stderr ?? '');
if (completed.status !== 0) process.exit(completed.status ?? 1);

const marker = 'ANALYTICS_PERFORMANCE_JSON:';
const line = (completed.stdout ?? '').split('\n').find(candidate => candidate.includes(marker));
if (!line) throw new Error('analytics benchmark result marker was not emitted');
const result = JSON.parse(line.slice(line.indexOf(marker) + marker.length));
console.log(
  `Analytics summary, for information: ${result.medianMs.toFixed(2)} ms median ` +
    `(${result.runTimesMs.map(value => value.toFixed(2)).join(', ')} ms).`,
);
