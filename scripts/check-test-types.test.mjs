/**
 * `pnpm run typecheck` checks the root tests too, with no error allowed: this holds the
 * step to the compiler itself, as strict as for the Worker, over every file in `test/`.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { compiler } from './check-boundary-reads.mjs';

const root = resolve(import.meta.dirname, '..');
const text = path => readFileSync(resolve(root, path), 'utf8');
/** A project's file as it is written, and what the compiler makes of it. */
const written = project => compiler().readConfigFile(resolve(root, project)).config;
const read = project => {
  const { options, fileNames, errors } = compiler().parseConfigFile(resolve(root, project));
  assert.deepEqual(errors, [], project);
  return { options, files: fileNames.map(file => relative(root, file)) };
};

test('the step is the compiler itself, as strict as for the Worker', () => {
  const { scripts } = JSON.parse(text('package.json'));
  assert.equal(
    scripts.typecheck,
    'tsc --noEmit && tsc -p test/tsconfig.json && tsc -p scripts/tsconfig.json',
  );
  assert.ok(scripts.check.includes('pnpm run typecheck &&'));
  assert.equal(written('tsconfig.json').compilerOptions.strict, true);
  assert.equal(read('test/tsconfig.json').options.strict, true);
  // What the tests' own settings may change; anything else could switch a rule off
  const { compilerOptions } = written('test/tsconfig.json');
  assert.deepEqual(Object.keys(compilerOptions).toSorted(), [
    'allowImportingTsExtensions',
    'noEmit',
    'types',
  ]);
});

test('the TypeScript files in scripts/ are checked as well, as strictly', () => {
  const { options, files } = read('scripts/tsconfig.json');
  assert.equal(options.strict, true);
  assert.deepEqual(Object.keys(written('scripts/tsconfig.json').compilerOptions).toSorted(), [
    'allowJs',
    'types',
  ]);
  const own = readdirSync(resolve(root, 'scripts')).filter(name => name.endsWith('.ts'));
  assert.ok(own.length > 0);
  for (const name of own) assert.ok(files.includes(`scripts/${name}`), name);
});

test('every file in test/ is in the project, and none turns the check off', () => {
  // Also the kinds of file that no test has yet
  for (const extension of ['ts', 'tsx', 'mts', 'cts'])
    assert.ok(written('test/tsconfig.json').include.includes(`**/*.${extension}`), extension);
  const checked = new Set(read('test/tsconfig.json').files);
  const own = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', 'test'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\n')
    .filter(path => /\.[cm]?[jt]sx?$/.test(path));
  assert.ok(own.length > 100);
  assert.deepEqual(
    own.filter(path => !checked.has(path) || text(path).includes('@ts-nocheck')),
    [],
  );
});

describe('the loose type of a JSON answer stays with the tests', () => {
  const DECLARATION = 'test/loose-json.d.ts';
  const PROJECTS = [
    'tsconfig.json',
    'admin/tsconfig.app.json',
    'admin/tsconfig.node.json',
    'shared/tsconfig.json',
    'mcp/tsconfig.json',
  ];

  test('no project that checks what is deployed reads it', () => {
    assert.ok(read('test/tsconfig.json').files.includes(DECLARATION));
    for (const project of PROJECTS) {
      const { files } = read(project);
      assert.ok(files.length > 0, project);
      assert.equal(files.includes(DECLARATION), false, project);
    }
  });

  test('and none of their files declares it itself', () => {
    const loose = /\bjson\s*<\s*\w+\s*=\s*any\s*>|loose-json/;
    assert.match(text(DECLARATION), loose);
    for (const file of new Set(PROJECTS.flatMap(project => read(project).files)))
      assert.doesNotMatch(text(file), loose, file);
  });
});
