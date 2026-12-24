/**
 * No test of any suite reaches the network, and one that tries fails. Names under
 * .invalid exist nowhere, so a guard that stopped working still reaches nobody. The
 * guards print no address (CI logs are public), so neither do these checks expect
 * one. The dashboard's own guards are tested in admin/test/ too.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { takeBlockedRequests } from '../admin/test/network-guard.ts';
import reportOutbound, { refuseOutbound } from '../test-support/network/outbound.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const GUARD = resolve(REPO_ROOT, 'test-support/network/node-tests.ts');

/** Runs Node with `args` in a clean environment; its exit code and all it printed. */
function node(args, env = {}) {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !/^(?:VITEST|NODE_TEST|NODE_V8_COVERAGE|NODE_OPTIONS)/.test(name),
  );
  return new Promise(done => {
    execFile(
      process.execPath,
      args,
      { cwd: REPO_ROOT, env: { ...Object.fromEntries(inherited), ...env, NO_COLOR: '1' } },
      (error, stdout, stderr) => done({ code: error ? error.code : 0, output: stdout + stderr }),
    );
  });
}

const vitest = (suite, fixture, env = {}) =>
  node(
    [
      resolve(REPO_ROOT, 'node_modules/vitest/vitest.mjs'),
      'run',
      '--config',
      'test-support/network/fixtures/suite.config.ts',
    ],
    { NETWORK_GUARD_SUITE: suite, NETWORK_GUARD_FIXTURE: fixture, ...env },
  );

describe('a live request fails its test, even when the code swallows the refusal', () => {
  for (const [suite, refusal] of [
    ['.', 'fetch: out of the Worker'],
    ['shared', 'socket: non-loopback address'],
    ['mcp', 'socket: non-loopback address'],
    ['admin', 'fetch: non-local host'],
  ]) {
    test(`in the suite of ${suite}`, async () => {
      const { code, output } = await vitest(suite, 'swallowed.fixture.ts');
      assert.equal(code, 1, output);
      assert.match(output, /FAIL .*swallows the refusal of a live request/);
      assert.ok(output.includes(`blocked request(s) were attempted:\n  ${refusal}`), output);
    });
  }

  test('also for a DNS name looked up through a named import', async () => {
    const { code, output } = await vitest('shared', 'lookup.fixture.ts');
    assert.equal(code, 1, output);
    assert.ok(output.includes('2 blocked request(s) were attempted:'), output);
    assert.ok(output.includes('  dns: non-loopback name'), output);
    // Its own checks held: only the hook after the test failed it
    assert.doesNotMatch(output, /AssertionError/);
  });

  test('also for a WebSocket and an EventSource in the Workers runtime', async () => {
    const { code, output } = await vitest('.', 'streams.fixture.ts');
    assert.equal(code, 1, output);
    assert.ok(output.includes('  WebSocket: out of the Worker'), output);
    assert.ok(output.includes('  EventSource: out of the Worker'), output);
    assert.doesNotMatch(output, /AssertionError/);
  });

  test('and fails the file for a request made after its last test', async () => {
    for (const suite of ['.', 'shared']) {
      const { code, output } = await vitest(suite, 'late.fixture.ts');
      assert.equal(code, 1, output);
      assert.match(output, /1 passed/);
      assert.match(output, /1 blocked request\(s\) were attempted/);
    }
  });

  test('in a Node test under scripts/', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'network-guard-'));
    try {
      const file = join(directory, 'live.test.mjs');
      await writeFile(
        file,
        "import { test } from 'node:test';\ntest('swallows', () => fetch('http://live.invalid/').catch(() => {}));\n",
      );
      const { code, output } = await node(['--import', GUARD, '--test', file]);
      assert.equal(code, 1, output);
      assert.match(output, /socket: non-loopback address/);
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  test('and in this very file: the guard is loaded for every test:gates run', async () => {
    const refused = new Promise(done => {
      http.get('http://live.invalid/').on('error', done);
    });
    assert.match(String(await refused), /socket: non-loopback address is blocked in tests/);
    assert.deepEqual(takeBlockedRequests(), [{ api: 'socket', reason: 'non-loopback address' }]);
    const { scripts } = JSON.parse(await readFile(resolve(REPO_ROOT, 'package.json'), 'utf8'));
    assert.equal(
      scripts['test:gates'],
      'node --import ./test-support/network/node-tests.ts --test scripts/*.test.mjs',
    );
  });
});

describe('what leaves a Worker below the guard on fetch', () => {
  test('raw TCP connections reach nothing, not even this machine', async () => {
    let heard = 0;
    const server = net.createServer(socket => {
      heard += 1;
      socket.destroy();
    });
    await new Promise(listening => {
      server.listen(0, '127.0.0.1', listening);
    });
    try {
      const { code, output } = await vitest('.', 'sockets.fixture.ts', {
        VITE_NETWORK_GUARD_PORT: String(server.address().port),
      });
      assert.equal(heard, 0, output);
      assert.equal(code, 1, output);
      assert.match(output, /5 blocked request\(s\) were attempted/);
    } finally {
      await new Promise(closed => {
        server.close(closed);
      });
    }
  });

  test('is refused, and fails the run', async () => {
    const { code, output } = await vitest('.', 'below.fixture.ts');
    assert.equal(code, 1, output);
    assert.match(output, /1 passed/); // the test itself does not notice
    assert.match(output, /1 request\(s\) left a Worker and were blocked/);
  });

  test('is reported once, by whichever copy of the module ends the run', async () => {
    const copy = await import('../test-support/network/outbound.ts?copy');
    assert.throws(() => copy.refuseOutbound(), /out of the Worker is blocked in tests/);
    assert.throws(() => refuseOutbound(), /is blocked/);
    const end = reportOutbound();
    assert.throws(end, /2 request\(s\) left a Worker/);
    assert.doesNotThrow(end);
  });
});
