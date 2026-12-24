#!/usr/bin/env node
// `pnpm run check:affected [--since <ref>]`: the quick check of work in progress.
//
// The static checks, and of the four packages' tests those that the uncommitted changes
// can reach, or with --since everything since the branch left <ref>. Without coverage.
//
// It is never a condition for a commit, a push or a release: that is `pnpm run check`. It
// can miss what no import shows, so whatever it does not recognise makes it run everything.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(import.meta.dirname, '..');

/** The packages with tests, and the word for each amount of their tests. */
export const SUITES = ['.', 'admin', 'shared', 'mcp'];
const ALL = 'all';
const RELATED = 'related';
const NONE = 'none';
const MORE = [NONE, RELATED, ALL];
const EVERYTHING = { '.': ALL, admin: ALL, shared: ALL, mcp: ALL, gates: true };

/**
 * What a changed path asks for; the first rule that matches decides. A suite that is left
 * out still runs its tests that read files from disk: no import says which files.
 */
const RULES = [
  // How a package is built and tested, in any directory
  [/(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vitest\.config\.ts)$/, EVERYTHING],
  // Text that only tests that read files look at
  [/^docs\/|^(?:[^/]+\/)?[^/]*\.md$/, {}],
  // Tests themselves: no other file imports them
  [/^test\/.*\.test\.tsx?$/, { '.': RELATED }],
  [/^(admin|shared|mcp)\/(?:src|test)\/.*\.test\.tsx?$/, name => ({ [name]: RELATED })],
  // Source, by the imports. The root tests also call the MCP tools
  [/^src\/.*\.ts$/, { '.': RELATED }],
  [/^mcp\/src\/.*\.ts$/, { '.': RELATED, mcp: RELATED }],
  [/^admin\/src\/.*\.(?:tsx?|css)$/, { admin: RELATED }],
  // What a whole suite stands on
  [/^test\//, { '.': ALL }],
  [/^admin\//, { admin: ALL }],
  // Tested by the Node tests of the scripts
  [/^(?:scripts|\.github|\.husky)\/|^(?:\.oxlintrc|biome)\.json$/, { gates: true }],
];

/** The amount of each suite, and whether the Node tests of the scripts run. */
export function planFor(paths) {
  const plan = { '.': NONE, admin: NONE, shared: NONE, mcp: NONE, gates: false };
  for (const path of paths) {
    // shared/, the lockfile, wrangler.toml, migrations, settings and whatever is new here
    const [pattern, rule] = RULES.find(([each]) => each.test(path)) ?? [null, EVERYTHING];
    const asks = typeof rule === 'function' ? rule(pattern.exec(path)[1]) : rule;
    for (const suite of SUITES) {
      if (MORE.indexOf(asks[suite] ?? NONE) > MORE.indexOf(plan[suite])) plan[suite] = asks[suite];
    }
    plan.gates ||= asks.gates === true;
  }
  return plan;
}

/** A test that reads files or globs them. */
const READS_FILES =
  /node:fs|\breadFile(?:Sync)?\b|\?raw\b|import\.meta\.glob|unstable_readConfig|inject\(/;
/**
 * A test that takes anything from the runtime, if only `env`: that loads the whole Worker,
 * `main` in vitest.config.ts, and Vitest does not count it as an import.
 */
const LOADS_WORKER = /['"]cloudflare:(?:test|workers)['"]/;

/** The test files of a suite that run although no import leads to them. */
export function unseenByImports(texts, amount) {
  return Object.keys(texts).filter(
    path => READS_FILES.test(texts[path]) || (amount !== NONE && LOADS_WORKER.test(texts[path])),
  );
}

const git = (...args) =>
  execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const pathsOf = text => text.split('\0').filter(Boolean);

/** The commit to compare with, and every path that differs from it, new files included. */
function changedSince(ref) {
  const base = ref ? git('merge-base', ref, 'HEAD').trim() : 'HEAD';
  const changed = pathsOf(git('diff', '--name-only', '--no-renames', '-z', base));
  const added = pathsOf(git('ls-files', '--others', '--exclude-standard', '-z'));
  return { base, changed: [...new Set([...changed, ...added])].toSorted() };
}

/** The Vitest files of each suite, by its directory; paths from the repository. */
export function testFilesOf(directory) {
  const own = /\.test\.tsx?$/;
  return pathsOf(git('ls-files', '-z', '--cached', '--others', '--exclude-standard')).filter(
    path =>
      own.test(path) &&
      existsSync(join(repoRoot, path)) &&
      (directory === '.' ? path.startsWith('test/') : path.startsWith(`${directory}/`)),
  );
}

/** The test files the changes reach by imports; undefined when Vitest cannot say. */
function relatedTests(directory, base) {
  try {
    const listed = execFileSync(
      'pnpm',
      ['exec', 'vitest', 'list', '--filesOnly', '--json', '--changed', base],
      { cwd: join(repoRoot, directory), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    return JSON.parse(listed.slice(listed.indexOf('['))).map(({ file }) => file);
  } catch {
    return undefined;
  }
}

/** The files a suite runs, from its directory; ALL for the whole suite. */
function filesFor(directory, amount, base) {
  if (amount === ALL) return ALL;
  const texts = Object.fromEntries(
    testFilesOf(directory).map(path => [path, readFileSync(join(repoRoot, path), 'utf8')]),
  );
  const chosen = new Set(unseenByImports(texts, amount));
  if (amount === RELATED) {
    const related = relatedTests(directory, base);
    if (!related) return ALL;
    for (const file of related) chosen.add(file.slice(realpathSync(repoRoot).length + 1));
  }
  const prefix = directory === '.' ? '' : `${directory}/`;
  return [...chosen].toSorted().map(path => path.slice(prefix.length));
}

/** Quick checks of the gate, run whole whatever has changed. */
export const STATIC = [
  ['-C', 'shared', 'build'],
  ['run', 'redaction:check'],
  ['run', 'lint'],
  ['run', 'boundary:check'],
  ['run', 'names:check'],
  ['run', 'format:check'],
  ['run', 'typecheck'],
  ['run', '-r', 'typecheck'],
  ['run', 'changelog:check'],
  ['run', 'public:check'],
];

/** Run one command; the first that fails ends the check with its exit code. */
function run(args, cwd = repoRoot) {
  console.log(`\nAffected: pnpm ${args.slice(0, 6).join(' ')}${args.length > 6 ? ' ...' : ''}`);
  const { status } = spawnSync('pnpm', args, { cwd, stdio: 'inherit' });
  if (status !== 0) {
    console.error(`\nAffected: FAILED: pnpm ${args.slice(0, 6).join(' ')}`);
    process.exit(status ?? 1);
  }
}

export function main(args) {
  const [option, ref, ...rest] = args;
  if (rest.length > 0 || (option !== undefined && (option !== '--since' || !ref))) {
    throw new Error('usage: pnpm run check:affected [--since <ref>]');
  }
  const { base, changed } = changedSince(ref);
  if (changed.length === 0) {
    console.log(
      ref
        ? `Affected: nothing has changed since ${ref}, so nothing was tested.`
        : 'Affected: nothing is uncommitted, so nothing was tested. For what is committed: pnpm run check:affected --since <ref>',
    );
    return;
  }
  console.log(`Affected: ${changed.length} changed file(s)`);
  const plan = planFor(changed);
  for (const step of STATIC) run(step);
  if (plan.gates) run(['run', 'test:gates']);
  for (const directory of SUITES) {
    const files = filesFor(directory, plan[directory], base);
    const name = directory === '.' ? 'root' : directory;
    console.log(
      `\nAffected: ${name} tests: ${files === ALL ? 'the whole suite' : `${files.length} file(s)`}`,
    );
    if (files.length > 0) {
      run(
        ['exec', 'vitest', 'run', '--reporter=dot', ...(files === ALL ? [] : files)],
        join(repoRoot, directory),
      );
    }
  }
  console.log('\nAffected: passed. Not the gate: run pnpm run check before a push.');
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Affected: ${error instanceof Error ? error.message : 'failed'}`);
    process.exitCode = 1;
  }
}
