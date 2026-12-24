#!/usr/bin/env node
// The QR decoder tests, in a CI step of their own (`pnpm run test:qr-scan`).
//
// The tests in shared/test/qr-scan/ render QR codes and read them back with a
// real decoder. That is most of the shared package's test time, several times
// over under coverage, where it measures nothing the unit tests do not. So
// `test:coverage:all` leaves this directory out, and this step runs it without
// coverage, split over several files to use several cores.
//
// Nothing else in CI runs these tests, so the step fails unless exactly the
// listed files ran, with exactly the number of tests written here, all passed.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The tests of each file under shared/test/. A new file or test changes this list. */
export const SCAN_TESTS = {
  'qr-scan/matrix.test.ts': 87,
  'qr-scan/warning-1.test.ts': 4,
  'qr-scan/warning-2.test.ts': 3,
  'qr-scan/warning-3.test.ts': 2,
};
/** The one other file allowed there: what the tests share. */
export const HELPER_FILE = 'qr-scan/support.ts';

const posix = path => path.split(sep).join('/');

/** What is wrong with the files under shared/test/ (`directory`); empty when they are the listed ones. */
export function inventoryFailures(directory) {
  const listed = Object.keys(SCAN_TESTS);
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory() && entry.name !== '.DS_Store')
    .map(entry => posix(relative(directory, join(entry.parentPath, entry.name))));
  return [
    ...listed.filter(path => !files.includes(path)).map(path => `${path} is missing`),
    ...files
      .filter(path => !listed.includes(path) && path !== HELPER_FILE)
      .toSorted()
      .map(path => `${path} is not on the list, so nothing makes sure that it runs`),
  ];
}

/** What is wrong with a Vitest JSON report of the scan tests; empty when all of them ran and passed. */
export function scanFailures(report, directory) {
  const passed = new Map(
    report.testResults.map(file => [
      posix(relative(directory, file.name)),
      file.assertionResults.filter(({ status }) => status === 'passed').length,
    ]),
  );
  return [
    ...(report.success === true ? [] : ['the run did not succeed']),
    ...Object.entries(SCAN_TESTS)
      .filter(([path, count]) => passed.get(path) !== count)
      .map(([path, count]) => `${path}: ${passed.get(path) ?? 0} of ${count} tests ran and passed`),
    ...[...passed.keys()]
      .filter(path => !Object.hasOwn(SCAN_TESTS, path))
      .map(path => `${path} is not on the list`),
  ];
}

function failOn(failures) {
  if (failures.length > 0) throw new Error(`QR decoder tests:\n${failures.join('\n')}`);
}

function main() {
  const shared = resolve(import.meta.dirname, '../shared');
  const directory = join(shared, 'test');
  failOn(inventoryFailures(directory));
  // A folder of its own for each run, so that none can read another's report
  const run = mkdtempSync(join(tmpdir(), 'qr-scan-'));
  try {
    const output = join(run, 'tests.json');
    execFileSync(
      process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
      [
        'exec',
        'vitest',
        'run',
        'test/qr-scan/',
        '--reporter=default',
        '--reporter=json',
        `--outputFile.json=${output}`,
      ],
      { cwd: shared, stdio: 'inherit' },
    );
    failOn(scanFailures(JSON.parse(readFileSync(output, 'utf8')), directory));
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
