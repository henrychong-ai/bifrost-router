/**
 * Reads one run of the route-lookup benchmark from Vitest 5's JSON reporter
 * (`testResults[].assertionResults[].benchmarks[].tasks[]`) for the routing
 * gate (`scripts/check-routing-benchmark.mjs`).
 *
 * Only a fresh measurement counts. A task marked `fromStore: true` holds
 * timings read back from a saved run (`bench.from()`), so a report holding
 * one is refused whatever its name; each expected name must appear exactly
 * once with a finite, positive `latency.mean` (milliseconds). Anything else
 * throws an error naming what is wrong, before any ratio is computed.
 */

/** Every benchmark task in a JSON report, in report order. */
function reportTasks(report) {
  if (!Array.isArray(report?.testResults)) {
    throw new Error('The benchmark report has no testResults list');
  }
  return report.testResults.flatMap(file =>
    (file?.assertionResults ?? []).flatMap(test =>
      (test?.benchmarks ?? []).flatMap(benchmark => benchmark?.tasks ?? []),
    ),
  );
}

/**
 * The mean of each expected benchmark in one report, by name.
 *
 * @param {unknown} report the parsed JSON report
 * @param {readonly string[]} names the benchmark names the gate needs
 * @returns {Record<string, number>}
 */
export function runMeans(report, names) {
  const tasks = reportTasks(report);
  const problems = [];

  const stored = tasks.filter(task => task?.fromStore === true).map(task => String(task?.name));
  if (stored.length > 0) {
    problems.push(`stored timings, not measured in this run: ${stored.join(', ')}`);
  }

  const means = {};
  for (const name of names) {
    const entries = tasks.filter(task => task?.name === name);
    if (entries.length === 0) {
      problems.push(`missing: ${name}`);
      continue;
    }
    if (entries.length > 1) {
      problems.push(`${entries.length} entries for: ${name}`);
      continue;
    }
    const mean = entries[0]?.latency?.mean;
    if (typeof mean !== 'number' || !Number.isFinite(mean) || mean <= 0) {
      problems.push(`no finite, positive mean for: ${name}`);
      continue;
    }
    means[name] = mean;
  }

  if (problems.length > 0) {
    throw new Error(`The benchmark report cannot be used: ${problems.join('; ')}`);
  }
  return means;
}
