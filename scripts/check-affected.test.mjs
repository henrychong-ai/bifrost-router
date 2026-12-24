import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { main, planFor, STATIC, SUITES, testFilesOf, unseenByImports } from './check-affected.mjs';

const root = resolve(import.meta.dirname, '..');
/** The amounts for root, admin, shared and mcp, and whether the script tests run. */
const short = (...paths) => {
  const plan = planFor(paths);
  return [...SUITES.map(suite => plan[suite]), plan.gates].join(' ');
};
const EVERYTHING = 'all all all all true';

describe('what a change asks for', () => {
  for (const [path, expected] of [
    ['docs/link-galleries.md', 'none none none none false'],
    ['README.md', 'none none none none false'],
    ['mcp/README.md', 'none none none none false'],
    ['src/kv/qr.ts', 'related none none none false'],
    ['test/routes/admin.test.ts', 'related none none none false'],
    ['test/helpers.ts', 'all none none none false'],
    ['mcp/src/tools/routes.ts', 'related none none related false'],
    ['mcp/src/tools/routes.test.ts', 'none none none related false'],
    ['admin/src/pages/storage.tsx', 'none related none none false'],
    ['admin/src/index.css', 'none related none none false'],
    ['admin/test/setup.ts', 'none all none none false'],
    ['admin/vite.config.ts', 'none all none none false'],
    ['shared/src/qr-render.test.ts', 'none none related none false'],
    ['scripts/check-affected.mjs', 'none none none none true'],
    ['.github/workflows/ci.yml', 'none none none none true'],
    // Everything imports it, or it changes how everything runs
    ['shared/src/types.ts', EVERYTHING],
    ['package.json', EVERYTHING],
    ['pnpm-lock.yaml', EVERYTHING],
    ['pnpm-workspace.yaml', EVERYTHING],
    ['patches/x.patch', EVERYTHING],
    ['wrangler.toml', EVERYTHING],
    ['tsconfig.json', EVERYTHING],
    ['test/tsconfig.json', EVERYTHING],
    ['vitest.config.ts', EVERYTHING],
    ['admin/vitest.config.ts', EVERYTHING],
    ['worker-configuration.d.ts', EVERYTHING],
    ['test-support/network/refusals.ts', EVERYTHING],
    ['drizzle/0030_x.sql', EVERYTHING],
    ['openapi/bifrost-api.yaml', EVERYTHING],
    ['a-new-folder/file.ts', EVERYTHING],
  ]) {
    test(`${path}: ${expected}`, () => assert.equal(short(path), expected));
  }

  test('several changes ask for the most any of them does', () => {
    assert.equal(short('src/a.ts', 'admin/src/b.tsx'), 'related related none none false');
    assert.equal(short('test/helpers.ts', 'src/a.ts'), 'all none none none false');
    assert.equal(short('src/a.ts', 'test/helpers.ts'), 'all none none none false');
    assert.equal(short('docs/a.md', 'wrangler.toml'), EVERYTHING);
  });
});

describe('tests that no import leads to', () => {
  test('one that reads files always runs; one that loads the Worker with its suite', () => {
    const texts = {
      'reads.test.ts': "import { readFileSync } from 'node:fs';",
      'raw.test.ts': "import text from '../docs/a.md?raw';",
      'glob.test.ts': "import.meta.glob('../src/**/*.ts')",
      'worker.test.ts': "import { env } from 'cloudflare:test';",
      'plain.test.ts': "import { a } from '../src/a';",
    };
    const readers = ['reads.test.ts', 'raw.test.ts', 'glob.test.ts'];
    assert.deepEqual(unseenByImports(texts, 'none'), readers);
    assert.deepEqual(unseenByImports(texts, 'related'), [...readers, 'worker.test.ts']);
  });

  test('this repository has both kinds, so the patterns still match something', () => {
    const own = testFilesOf('.');
    const texts = Object.fromEntries(
      own.map(path => [path, readFileSync(resolve(root, path), 'utf8')]),
    );
    const readers = unseenByImports(texts, 'none');
    assert.ok(readers.includes('test/supported-domains-consistency.test.ts'));
    assert.ok(unseenByImports(texts, 'related').length > readers.length);
    assert.ok(readers.length < own.length / 3, 'most tests must not count as readers');
  });
});

test('the static checks are steps of the full check, and it never stands in for that', () => {
  const { scripts } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  assert.equal(scripts['check:affected'], 'node scripts/check-affected.mjs');
  assert.ok(!scripts.check.includes('check:affected'));
  for (const step of STATIC) {
    // `shared` is built by whoever runs the full check
    if (step.includes('build')) continue;
    assert.ok(scripts.check.includes(`pnpm ${step.join(' ')}`), step.join(' '));
  }
  const hooksAndWorkflows = execFileSync('git', ['ls-files', '.github', '.husky'], {
    cwd: root,
    encoding: 'utf8',
  });
  for (const path of hooksAndWorkflows.split('\n').filter(Boolean)) {
    assert.doesNotMatch(readFileSync(resolve(root, path), 'utf8'), /check:affected/, path);
  }
});

test('unknown arguments are refused', () => {
  for (const args of [['--since'], ['src/a.ts'], ['--since', 'x', 'y']]) {
    assert.throws(() => main(args), /usage/);
  }
});
