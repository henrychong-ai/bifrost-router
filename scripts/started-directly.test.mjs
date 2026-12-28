/** Every script of this directory that can be imported runs when it is started, wherever from. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startedDirectly } from './started-directly.mjs';

const SCRIPTS = import.meta.dirname;

test('a script started through a symlinked directory or file runs', t => {
  const directory = mkdtempSync(join(tmpdir(), 'bifrost-started-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  symlinkSync(SCRIPTS, join(directory, 'scripts'));
  const script = 'check-public-sanitization.mjs';
  symlinkSync(join(SCRIPTS, script), join(directory, 'linked.mjs'));
  for (const path of [
    join(SCRIPTS, script),
    join(directory, 'scripts', script),
    join(directory, 'linked.mjs'),
  ]) {
    // An unknown mode: the script says how it is used, and fails
    const { status, stderr } = spawnSync(process.execPath, [path, '--no-such-mode'], {
      cwd: SCRIPTS,
      encoding: 'utf8',
    });
    assert.equal(status, 1, path);
    assert.match(stderr, /^Usage: /, path);
  }
});

test('an imported module is not the script that was started', () => {
  assert.equal(startedDirectly(import.meta.url), true);
  assert.equal(startedDirectly(new URL('./started-directly.mjs', import.meta.url).href), false);
});

test('no script has a start guard of its own', () => {
  const guarded = [];
  for (const name of readdirSync(SCRIPTS)) {
    if (!/\.(?:mjs|ts)$/.test(name) || name.endsWith('.test.mjs')) continue;
    if (name === 'started-directly.mjs') continue;
    const text = readFileSync(join(SCRIPTS, name), 'utf8');
    assert.doesNotMatch(text, /process\.argv\[1\]|import\.meta\.main/, name);
    if (text.includes('if (startedDirectly(import.meta.url))')) guarded.push(name);
  }
  assert.equal(guarded.length, 13, guarded.join(', '));
});
