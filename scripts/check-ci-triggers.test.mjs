/** What starts the workflows, `ci.yml` and the example: every change once, whoever sends it. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesGlob, resolve } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

/** Whether a push of `branch` starts a run: as GitHub does, the last pattern that matches decides. */
const runsOnPush = (on, branch) =>
  on.push.branches.reduce((runs, pattern) => {
    const isExclusion = pattern.startsWith('!');
    return matchesGlob(branch, isExclusion ? pattern.slice(1) : pattern) ? !isExclusion : runs;
  }, false);

for (const file of ['ci.yml', 'ci-cd.yml.example']) {
  const { on } = parse(
    readFileSync(resolve(import.meta.dirname, '../.github/workflows', file), 'utf8'),
  );

  test(`${file}: a push of any branch but one of Dependabot starts a run`, () => {
    for (const branch of ['main', 'develop', 'feature/a', 'a/b/c', 'dependabot-notes']) {
      assert.equal(runsOnPush(on, branch), true, branch);
    }
    for (const branch of [
      'dependabot/npm_and_yarn/hono-5.0.5',
      'dependabot/docker/admin/node-26',
    ]) {
      assert.equal(runsOnPush(on, branch), false, branch);
    }
  });

  test(`${file}: a pull request to main does, also from a fork and from Dependabot`, () => {
    assert.deepEqual(on.pull_request, { branches: ['main'] });
  });
}
