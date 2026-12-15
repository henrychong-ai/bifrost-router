import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { runMeans } from './routing-benchmark-report.mjs';

const NAMES = ['deep exact hit', 'reference: one KV read'];

/** A report shaped as Vitest 5's JSON reporter writes one, holding `tasks`. */
const report = tasks => ({
  testResults: [{ assertionResults: [{ benchmarks: [{ name: 'route lookup', tasks }] }] }],
});
const task = (name, mean, extra = {}) => ({ name, latency: { mean }, ...extra });

describe('routing benchmark report', () => {
  test('reads one fresh mean per expected name', () => {
    const means = runMeans(
      report([task('deep exact hit', 3.4), task('reference: one KV read', 3.3), task('other', 9)]),
      NAMES,
    );
    assert.deepEqual(means, { 'deep exact hit': 3.4, 'reference: one KV read': 3.3 });
  });

  test('refuses a report of stored timings only', () => {
    assert.throws(
      () =>
        runMeans(
          report([
            task('deep exact hit', 3.4, { fromStore: true }),
            task('reference: one KV read', 3.3, { fromStore: true }),
          ]),
          NAMES,
        ),
      /stored timings, not measured in this run: deep exact hit, reference: one KV read/,
    );
  });

  test('refuses a stored task beside fresh ones, whatever its name', () => {
    assert.throws(
      () =>
        runMeans(
          report([
            task('deep exact hit', 3.4),
            task('reference: one KV read', 3.3),
            task('saved baseline', 3.2, { fromStore: true }),
          ]),
          NAMES,
        ),
      /stored timings, not measured in this run: saved baseline/,
    );
  });

  test('names a missing benchmark', () => {
    assert.throws(
      () => runMeans(report([task('deep exact hit', 3.4)]), NAMES),
      /missing: reference: one KV read/,
    );
  });

  test('refuses a name that appears twice', () => {
    assert.throws(
      () =>
        runMeans(
          report([
            task('deep exact hit', 3.4),
            task('deep exact hit', 3.5),
            task('reference: one KV read', 3.3),
          ]),
          NAMES,
        ),
      /2 entries for: deep exact hit/,
    );
  });

  for (const mean of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, '3.4', undefined]) {
    test(`refuses a mean of ${String(mean)}`, () => {
      assert.throws(
        () =>
          runMeans(
            report([task('deep exact hit', mean), task('reference: one KV read', 3.3)]),
            NAMES,
          ),
        /no finite, positive mean for: deep exact hit/,
      );
    });
  }

  test('refuses a report with no testResults list', () => {
    assert.throws(() => runMeans({}, NAMES), /no testResults list/);
  });

  test('lists every problem at once', () => {
    assert.throws(
      () => runMeans(report([task('deep exact hit', Number.NaN)]), NAMES),
      /no finite, positive mean for: deep exact hit; missing: reference: one KV read/,
    );
  });
});
