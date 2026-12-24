/** What starts `.github/workflows/ci.yml`: every change once, whoever sends it. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesGlob, resolve } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const { on } = parse(
  readFileSync(resolve(import.meta.dirname, '../.github/workflows/ci.yml'), 'utf8'),
);

/** Whether a push of `branch` starts a run: as GitHub does, the last pattern that matches decides. */
const runsOnPush = branch =>
  on.push.branches.reduce((runs, pattern) => {
    const isExclusion = pattern.startsWith('!');
    return matchesGlob(branch, isExclusion ? pattern.slice(1) : pattern) ? !isExclusion : runs;
  }, false);

test('a push of any branch but one of Dependabot starts a run', () => {
  for (const branch of ['main', 'develop', 'feature/a', 'a/b/c', 'dependabot-notes']) {
    assert.equal(runsOnPush(branch), true, branch);
  }
  for (const branch of ['dependabot/npm_and_yarn/hono-5.0.5', 'dependabot/docker/admin/node-26']) {
    assert.equal(runsOnPush(branch), false, branch);
  }
});

test('a pull request to main does, also from a fork and from Dependabot', () => {
  assert.deepEqual(on.pull_request, { branches: ['main'] });
});
