/**
 * What starts the workflows, `ci.yml` and the example: every change once, whoever
 * sends it. And what the example may deploy: only what passed the checks of
 * `ci.yml`, and only `main` or a version tag.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesGlob, resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { parse } from 'yaml';

/** Whether a push of `branch` starts a run: as GitHub does, the last pattern that matches decides. */
const runsOnPush = (on, branch) =>
  on.push.branches.reduce((runs, pattern) => {
    const isExclusion = pattern.startsWith('!');
    return matchesGlob(branch, isExclusion ? pattern.slice(1) : pattern) ? !isExclusion : runs;
  }, false);

const workflow = file =>
  parse(readFileSync(resolve(import.meta.dirname, '../.github/workflows', file), 'utf8'));

for (const file of ['ci.yml', 'ci-cd.yml.example']) {
  const { on } = workflow(file);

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

const ci = workflow('ci.yml');
const example = workflow('ci-cd.yml.example');
const CHECKS = {
  ci: 'lint-format-typecheck-and-test',
  'dashboard-container': 'dashboard-container',
};
const DEPLOYMENTS = Object.keys(example.jobs).filter(name => !Object.hasOwn(CHECKS, name));

/** The value of a workflow expression, with or without its `${{ }}`: the operators are JavaScript's. */
const evaluate = (expression, github) =>
  runInNewContext(String(expression).replace(/^\$\{\{|\}\}$/g, ''), {
    github,
    startsWith: (text, start) => text.toLowerCase().startsWith(start.toLowerCase()),
  });
const event = (event_name, ref, run_id = 1) => ({ event_name, ref, run_id });

/** A step without the version of its action: Dependabot raises that in ci.yml only. */
const plain = step => ({ ...step, uses: step.uses?.replace(/@.*/, '') });

test('the example runs every step of ci.yml, in its order', () => {
  for (const [job, original] of Object.entries(CHECKS)) {
    const steps = example.jobs[job].steps.map(plain);
    let from = 0;
    for (const step of ci.jobs[original].steps.map(plain)) {
      const at = steps.findIndex((candidate, index) => {
        if (index < from) return false;
        try {
          assert.deepEqual(candidate, step);
          return true;
        } catch {
          return false;
        }
      });
      assert.notEqual(at, -1, `ci-cd.yml.example, job ${job}: "${step.name}" of ci.yml is missing`);
      from = at + 1;
    }
    // Neither the job nor a step of it may be skipped, or fail without failing the run
    for (const part of [example.jobs[job], ...example.jobs[job].steps]) {
      assert.equal(part['continue-on-error'] ?? part.if, undefined, part.name);
    }
  }
});

test('both pin the version of the secret scanner', () => {
  for (const [job, { jobs }] of [
    [CHECKS.ci, ci],
    ['ci', example],
  ]) {
    const scan = jobs[job].steps.find(step => step.uses?.startsWith('gitleaks/'));
    assert.match(scan.env.GITLEAKS_VERSION, /^\d+\.\d+\.\d+$/);
  }
});

test('the example deploys only main, by hand, or a version tag, and only after the checks', () => {
  assert.deepEqual(DEPLOYMENTS, ['deploy-worker', 'build-and-push-container', 'deploy-to-vps']);
  /** Every job that has to succeed before `name` starts. */
  const before = name =>
    [example.jobs[name].needs ?? []].flat().flatMap(need => [need, ...before(need)]);
  for (const name of DEPLOYMENTS) {
    const { if: condition, steps } = example.jobs[name];
    // `always()` and the like would start it after a failed check
    assert.doesNotMatch(condition, /always|failure|cancelled/, name);
    for (const check of Object.keys(CHECKS)) assert.ok(before(name).includes(check), name);
    for (const [github, deploys] of [
      [event('push', 'refs/tags/v1.2.3'), true],
      [event('workflow_dispatch', 'refs/tags/v1.2.3'), true],
      [event('workflow_dispatch', 'refs/heads/main'), true],
      [event('workflow_dispatch', 'refs/heads/feature/a'), false],
      [event('workflow_dispatch', 'refs/heads/v2'), false],
      [event('push', 'refs/heads/main'), false],
      [event('push', 'refs/heads/feature/a'), false],
      [event('pull_request', 'refs/pull/1/merge'), false],
    ]) {
      assert.equal(evaluate(condition, github), deploys, `${name}: ${JSON.stringify(github)}`);
    }
    for (const step of steps) assert.equal(step['continue-on-error'], undefined, step.name);
  }
  // No other tag starts a run: `vnext` is no version
  assert.deepEqual(example.on.push.tags, ['v[0-9]*']);
});

test('no run that can deploy is cancelled by a later one, or put in its place', () => {
  const { group, 'cancel-in-progress': cancels } = example.concurrency;
  const groupOf = github => evaluate(group.replace(/^ci-cd-/, ''), github);
  for (const [name, ref] of [
    ['push', 'refs/tags/v1.2.3'],
    ['workflow_dispatch', 'refs/tags/v1.2.3'],
    ['workflow_dispatch', 'refs/heads/main'],
    ['push', 'refs/heads/main'],
  ]) {
    assert.notEqual(groupOf(event(name, ref, 1)), groupOf(event(name, ref, 2)), `${name} ${ref}`);
    assert.equal(evaluate(cancels, event(name, ref)), false, `${name} ${ref}`);
  }
  // A branch still runs its newest push only
  assert.equal(
    groupOf(event('push', 'refs/heads/a', 1)),
    groupOf(event('push', 'refs/heads/a', 2)),
  );
  assert.equal(evaluate(cancels, event('push', 'refs/heads/a')), true);

  const groups = DEPLOYMENTS.map(name => example.jobs[name].concurrency);
  for (const own of groups) assert.equal(own['cancel-in-progress'], false);
  assert.equal(new Set(groups.map(own => own.group)).size, DEPLOYMENTS.length);
});
