import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { HELPER_FILE, inventoryFailures, SCAN_TESTS, scanFailures } from './run-qr-scan.mjs';

const SHARED_TEST = resolve(import.meta.dirname, '../shared/test');
const FILES = Object.keys(SCAN_TESTS);

describe('the files under shared/test/', () => {
  const roots = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  /** The failures of a directory with the listed files, plus `added`, minus `removed`. */
  function failures({ added = [], removed = [] }) {
    const root = mkdtempSync(join(tmpdir(), 'qr-scan-'));
    roots.push(root);
    for (const path of [...FILES, HELPER_FILE, ...added]) {
      if (removed.includes(path)) continue;
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), '');
    }
    return inventoryFailures(root);
  }

  test('are exactly the listed ones and the helper in this repository', () => {
    assert.deepEqual(inventoryFailures(SHARED_TEST), []);
  });

  test('a missing one is named', () => {
    assert.deepEqual(failures({ removed: [FILES[1]] }), [`${FILES[1]} is missing`]);
  });

  test('any other is named, at any depth and whether or not Vitest would pick it up', () => {
    for (const path of [
      'qr-scan/extra/matrix.test.ts',
      'qr-scan/more.spec.ts',
      'other/a.test.ts',
    ]) {
      assert.deepEqual(failures({ added: [path] }), [
        `${path} is not on the list, so nothing makes sure that it runs`,
      ]);
    }
  });
});

const file = (path, count, status = 'passed') => ({
  name: join(SHARED_TEST, path),
  assertionResults: Array.from({ length: count }, () => ({ status })),
});
const complete = () => Object.entries(SCAN_TESTS).map(([path, count]) => file(path, count));
const reportFailures = (testResults, success = true) =>
  scanFailures({ success, testResults }, SHARED_TEST);

describe('the report', () => {
  test('of a complete run has no failures', () => {
    assert.deepEqual(reportFailures(complete()), []);
  });

  test('a file that did not run, or ran with another number of tests, is named', () => {
    const [first, ...rest] = complete();
    const count = SCAN_TESTS[FILES[0]];
    assert.deepEqual(reportFailures(rest), [`${FILES[0]}: 0 of ${count} tests ran and passed`]);
    first.assertionResults.pop();
    assert.deepEqual(reportFailures([first, ...rest]), [
      `${FILES[0]}: ${count - 1} of ${count} tests ran and passed`,
    ]);
  });

  test('a skipped test is not a test that ran', () => {
    const [, ...rest] = complete();
    const skipped = file(FILES[0], SCAN_TESTS[FILES[0]], 'skipped');
    assert.equal(reportFailures([skipped, ...rest]).length, 1);
  });

  test('a file that is not listed, and a run that did not succeed, are refused', () => {
    assert.deepEqual(reportFailures([...complete(), file('qr-scan/more.test.ts', 1)]), [
      'qr-scan/more.test.ts is not on the list',
    ]);
    assert.deepEqual(reportFailures(complete(), false), ['the run did not succeed']);
  });
});
