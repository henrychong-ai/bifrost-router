/**
 * The two commands of docs/backup-restore.md, on invented records: a downloaded backup
 * is checked and unpacked, then served by the Worker on this computer. The scan of the
 * archive itself is tested in test/backup/integrity.test.ts.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { SUPPORTED_DOMAINS } from '@bifrost/shared';
import { tsImport } from 'tsx/esm/api';

// TypeScript sources without extensions: Node alone does not resolve them
const drill = await tsImport('./backup-restore-drill.ts', import.meta.url);
const local = await tsImport('./backup-local-restore-check.ts', import.meta.url);

const root = await mkdtemp(join(tmpdir(), 'backup-restore-test-'));
after(() => rm(root, { recursive: true, force: true }));

/** A domain of this copy, whatever a fork calls its own; and one that nobody can have (RFC 2606). */
const [DOMAIN] = SUPPORTED_DOMAINS;
const UNSERVED = 'unserved.invalid';

const DAY = '20261005';
const PLANTED = 'planted-secret';
const times = { createdAt: 1_760_000_000_000, updatedAt: 1_760_000_000_000 };
const redirect = {
  path: '/invented',
  type: 'redirect',
  target: 'https://example.com/invented-target?a=1',
  statusCode: 301,
  enabled: true,
  ...times,
};
const code = {
  id: 'invented-code',
  domain: DOMAIN,
  type: 'wifi',
  payload: { ssid: 'Invented', auth: 'WPA', password: PLANTED },
  design: {},
  createdBy: 'test',
  ...times,
};
const RECORDS = {
  [`${DOMAIN}:/invented`]: redirect,
  [`${DOMAIN}:/file`]: { ...redirect, path: '/file', type: 'r2', target: 'a.pdf' },
  [`qr:${DOMAIN}:invented-code`]: code,
};

/** What a run of v1.62.0 names, beside the checksum. */
const NAMED = { skippedNotJson: 0, skippedOverLineLimit: 0, skippedLargeNumber: 0, runId: 'run' };

/**
 * A folder with a downloaded backup of `records`, whose manifest counts `count`. `kv`: more
 * for the manifest; a `sha256: true` in it is that of the archive.
 */
async function download(name, records, { count, manifest = {}, kv = {} } = {}) {
  const directory = join(root, name);
  await mkdir(directory);
  const lines = Object.entries(records).map(([key, value]) => JSON.stringify({ key, value }));
  const bytes = gzipSync(lines.join('\n'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(directory, 'kv-routes.ndjson.gz'), bytes);
  await writeFile(
    join(directory, 'manifest.json'),
    JSON.stringify({
      version: '2.0.0',
      timestamp: 1,
      date: DAY,
      kv: {
        domains: [DOMAIN],
        totalRoutes: count ?? lines.length,
        file: `daily/${DAY}/kv-routes.ndjson.gz`,
        ...kv,
        ...(kv.sha256 === true && { sha256 }),
      },
      ...manifest,
    }),
  );
  return directory;
}

const archive = name => join(root, name, 'kv-routes.ndjson.gz');

/** Starts one of the scripts as `pnpm run` does. */
function run(script, args, env = {}) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--import', 'tsx', join(import.meta.dirname, script), ...args],
    {
      cwd: resolve(import.meta.dirname, '..'),
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, ...env },
    },
  );
  return { status, stdout, stderr };
}
const runDrill = (...args) => run('backup-restore-drill.ts', args);
const runTrial = (args, env) => run('backup-local-restore-check.ts', args, env);
const unpacked = async (name, records) =>
  (await drill.runRestoreDrill({ directory: await download(name, records) }, root)).destination;
const restores = async () =>
  (await readdir(root)).filter(name => name.startsWith('bifrost-restore-'));

test('a backup is checked, unpacked into a private folder, and then serves', async () => {
  const checked = runDrill(await download('whole', RECORDS, { kv: { ...NAMED, sha256: true } }));
  assert.equal(checked.status, 0, checked.stderr);
  const { destination, ...result } = JSON.parse(checked.stdout);
  assert.deepEqual(result, {
    date: DAY,
    records: 3,
    countSource: 'manifest',
    manifest: {
      skipped: { notJson: 0, overLineLimit: 0, largeNumber: 0 },
      sha256Matches: true,
    },
  });
  assert.match(checked.stderr, /^The manifest names this archive's checksum\.\n/);
  // It says that the plaintext stays, and where
  assert.match(checked.stderr, /PLAINTEXT/);
  assert.ok(checked.stderr.includes(`rm -r '${destination}'`));
  assert.doesNotMatch(checked.stdout + checked.stderr, new RegExp(PLANTED));
  const file = join(destination, 'kv-records.ndjson');
  assert.equal((await stat(destination)).mode & 0o777, 0o700);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const lines = (await readFile(file, 'utf8')).split('\n').map(line => JSON.parse(line));
  assert.deepEqual(Object.fromEntries(lines.map(({ key, value }) => [key, value])), RECORDS);

  const tried = runTrial([destination]);
  assert.equal(tried.status, 0, tried.stderr);
  // One line of counts and fixed words, and the stores with the plaintext are gone
  assert.equal(tried.stdout, `${JSON.stringify({ records: 3, redirect: 'works', qr: 'works' })}\n`);
  assert.equal(tried.stderr, '');
  assert.deepEqual(await readdir(destination), ['kv-records.ndjson']);
});

// Whoever needs a backup back may have nothing but a fresh checkout, where `@bifrost/shared`
// is not built. So the drill runs once where nobody can load what its build makes
test('the drill runs after a plain install, without a build of the shared package', async () => {
  const directory = await download('no-build', RECORDS);
  const hook = `
    import { registerHooks } from 'node:module';
    registerHooks({
      resolve(name, context, next) {
        if (/^@bifrost[/]shared|[/]shared[/]dist[/]/.test(name)) throw new Error('Needs a build');
        return next(name, context);
      },
    });`;
  const start = (...args) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', '--import', `data:text/javascript,${encodeURIComponent(hook)}`, ...args],
      {
        cwd: resolve(import.meta.dirname, '..'),
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: root, TMPDIR: root },
      },
    );
  const checked = start(join(import.meta.dirname, 'backup-restore-drill.ts'), directory);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).records, 3);
  // The control: each way of asking for it is refused there
  for (const source of [
    "import '@bifrost/shared';",
    "await import('@bifrost/shared');",
    "await import('./shared/dist/index.js');",
  ]) {
    const { status, stderr } = start('--input-type=module', '--eval', source);
    assert.notEqual(status, 0, source);
    assert.match(stderr, /Needs a build/, source);
  }
});

const mismatch = { message: drill.DRILL_ERRORS.mismatch };

test('the count of the archive decides, and a manifest that does not go with it is refused', async () => {
  const directory = await download('stale', RECORDS, { count: 2 });
  const refused = runDrill(directory);
  assert.deepEqual(
    [refused.status, refused.stdout, refused.stderr],
    [1, '', 'Backup record count does not match\n'],
  );
  const before = await restores();
  const { status, stdout, stderr } = runDrill(directory, '--route-count', '3');
  assert.deepEqual([status, stdout, stderr], [2, '', `${drill.DRILL_ERRORS.mismatch}\n`]);
  assert.deepEqual(await restores(), before, 'nothing is unpacked');
  // The right manifest does not help a wrong archive
  await assert.rejects(
    drill.runRestoreDrill({ directory: await download('short', RECORDS), routeCount: 4 }, root),
    { message: 'Backup record count does not match' },
  );
});

test('a checksum that the manifest names is compared, whatever else is wrong with it', async () => {
  const other = { ...NAMED, sha256: 'a'.repeat(64) };
  const directory = await download('sha-other', RECORDS, { kv: other });
  for (const options of [{}, { routeCount: 3 }]) {
    await assert.rejects(drill.runRestoreDrill({ directory, ...options }, root), mismatch);
  }
  const counts = await download('sha-count', RECORDS, { count: 5, kv: other });
  await assert.rejects(drill.runRestoreDrill({ directory: counts }, root), mismatch);
  // A damaged archive is named as that
  await writeFile(archive('sha-count'), 'broken');
  await assert.rejects(drill.runRestoreDrill({ directory: counts }, root), {
    message: 'Backup content verification failed',
  });
  const invalid = await download('sha-invalid', RECORDS, {
    kv: other,
    manifest: { version: '1.0.0' },
  });
  for (const options of [{}, { routeCount: 3 }]) {
    await assert.rejects(drill.runRestoreDrill({ directory: invalid, ...options }, root), mismatch);
  }
});

test('a manifest of today that leaves something out is refused, one of an earlier version is not', async () => {
  const full = { ...NAMED, sha256: true };
  for (const name of ['sha256', 'runId', 'skippedNotJson', 'skippedOverLineLimit']) {
    const without = { ...full, [name]: undefined };
    const today = await download(`today-${name}`, RECORDS, { kv: without });
    await assert.rejects(drill.runRestoreDrill({ directory: today }, root), mismatch, name);
    const old = await download(`old-${name}`, RECORDS, {
      kv: { ...without, skippedLargeNumber: undefined },
    });
    assert.equal((await drill.runRestoreDrill({ directory: old }, root)).records, 3, name);
  }
});

test('no valid manifest is needed when the count of the archive is given', async () => {
  const spoil = {
    missing: file => rm(file),
    damaged: file => writeFile(file, `{"password":"${PLANTED}"`),
    folder: file => rm(file).then(() => mkdir(file)),
    large: async file => writeFile(file, (await readFile(file, 'utf8')).padEnd(256 * 1024 + 1)),
    pipe: file => rm(file).then(() => assert.equal(spawnSync('mkfifo', [file]).status, 0)),
  };
  for (const [what, change] of Object.entries(spoil)) {
    const directory = await download(`manifest-${what}`, RECORDS);
    await change(join(directory, 'manifest.json'));
    const { destination, ...result } = await drill.runRestoreDrill(
      { directory, routeCount: 3 },
      root,
    );
    assert.deepEqual(result, { date: null, records: 3, countSource: 'archive', manifest: null });
    assert.ok(destination.startsWith(root));
    // The count still decides, and without one there is nothing to check against
    await assert.rejects(drill.runRestoreDrill({ directory, routeCount: 4 }, root), {
      message: 'Backup record count does not match',
    });
    await assert.rejects(drill.runRestoreDrill({ directory }, root), what);
  }
  const { status, stderr } = runDrill(join(root, 'manifest-missing'), '--route-count', '3');
  assert.equal(status, 0);
  assert.match(stderr, /^There is no valid manifest: /);
});

test('it says what the backup job left out that night', async () => {
  const kv = {
    domains: [],
    totalRoutes: 3,
    file: `daily/${DAY}/kv-routes.ndjson.gz`,
    skippedNotJson: 1,
    skippedOverLineLimit: 2,
  };
  const directory = await download('skipped', RECORDS, { kv });
  const { manifest } = await drill.runRestoreDrill({ directory }, root);
  assert.deepEqual(manifest, {
    // An older version counted no such numbers, which is not the same as none
    skipped: { notJson: 1, overLineLimit: 2, largeNumber: null },
    sha256Matches: null,
  });
});

test('what is no backup is refused with a fixed text, and leaves nothing unpacked', async () => {
  const before = await restores();
  const cases = {
    'no folder': [join(root, 'not-there'), drill.DRILL_FAILED],
    'a manifest that is not JSON': [await download('bad-json', RECORDS), drill.DRILL_FAILED],
    'a day that is none': [
      await download('no-day', RECORDS, {
        manifest: {
          date: '20260230',
          kv: {
            domains: [DOMAIN],
            totalRoutes: 3,
            file: 'daily/20260230/kv-routes.ndjson.gz',
          },
        },
      }),
      drill.DRILL_FAILED,
    ],
    "another day's manifest": [
      await download('other-day', RECORDS, { manifest: { date: '20261006' } }),
      drill.DRILL_FAILED,
    ],
    'a cut archive': [await download('cut', RECORDS), 'Backup content verification failed'],
    'a folder in place of the archive': [
      await download('folder', RECORDS),
      drill.DRILL_ERRORS.notFile,
    ],
    'an archive over the limit': [await download('large', RECORDS), drill.DRILL_ERRORS.size],
  };
  await writeFile(join(root, 'bad-json', 'manifest.json'), `{"password":"${PLANTED}"`);
  await truncate(archive('cut'), 40);
  await rm(archive('folder'));
  await mkdir(archive('folder'));
  await truncate(archive('large'), 17 * 1024 * 1024);
  for (const [name, [directory, message]] of Object.entries(cases)) {
    await assert.rejects(drill.runRestoreDrill({ directory }, root), error => {
      assert.equal(drill.drillFailureMessage(error), message, name);
      return true;
    });
  }
  const { status, stdout, stderr } = runDrill(join(root, 'bad-json'));
  assert.deepEqual([status, stdout, stderr], [1, '', `${drill.DRILL_FAILED}\n`]);
  assert.deepEqual(await restores(), before);
});

test('the drill reads its arguments strictly', () => {
  assert.deepEqual(drill.parseDrillArgs(['/d']), { directory: '/d' });
  assert.deepEqual(drill.parseDrillArgs(['/d', '--route-count', '120']), {
    directory: '/d',
    routeCount: 120,
  });
  for (const args of [
    [],
    ['--route-count', '1'],
    ['/d', '--route-count'],
    ['/d', '--route-count', '-1'],
    ['/d', '--route-count', '1e3'],
    ['/d', '--count', '1'],
    ['/d', '--route-count', '1', 'extra'],
  ]) {
    assert.throws(() => drill.parseDrillArgs(args), { message: drill.DRILL_ERRORS.usage });
  }
});

test('records that one request cannot judge are passed over, never counted as a proof', async () => {
  const at = (path, record = {}, domain = DOMAIN) => ({
    [`${domain}:${path}`]: { ...redirect, path, ...record },
  });
  const passedOver = {
    ...at('/off', { enabled: false }),
    // Answered or refused by the Worker itself, whatever the record says
    ...at('/health'),
    ...at('/api/x'),
    ...at('/.git/x'),
    // A target that no redirect may lead to
    ...at('/a-program', { target: 'ms-word:ofe|u|https://example.com/a.docx' }),
    // Never looked up under this key, or more than one address
    ...at('/Invented'),
    ...at('/half-\ud800'),
    ...at('/capitals', {}, DOMAIN.toUpperCase()),
    ...at('/many/*'),
    ...at('/proxied', { type: 'proxy', target: 'https://example.com' }),
    [`${DOMAIN}:/unreadable`]: { type: 'redirect' },
    // A domain that this checkout does not serve, and a record that cannot be read
    [`qr:${UNSERVED}:invented-code`]: { ...code, domain: UNSERVED },
    [`qr:${DOMAIN}:unreadable`]: { id: 'unreadable' },
  };
  const count = Object.keys(passedOver).length;
  const none = runTrial([await unpacked('nothing-to-try', passedOver)]);
  assert.equal(none.status, 1);
  assert.deepEqual(JSON.parse(none.stdout), {
    records: count,
    redirect: 'none to try',
    qr: 'none to try',
  });
  assert.match(none.stderr, /^Not proven: /);

  // With one good record behind them; a backup without a QR code is no failure
  // Its path ends with a space, which its address needs in an encoded form
  const one = { ...passedOver, ...at('/invented ') };
  const { status, stdout, stderr } = runTrial([await unpacked('one-to-try', one)]);
  assert.equal(status, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), {
    records: count + 1,
    redirect: 'works',
    qr: 'none to try',
  });
});

test('a QR code with a name of the API is no sample: its address answers something else', async () => {
  const reserved = { [`qr:${DOMAIN}:from-route`]: { ...code, id: 'from-route' } };
  assert.equal(local.findQR(new Map(Object.entries(reserved))), undefined);
  const { status, stdout, stderr } = runTrial([
    await unpacked('reserved', { ...reserved, ...RECORDS }),
  ]);
  assert.equal(status, 0, stdout + stderr);
  assert.deepEqual(JSON.parse(stdout), { records: 4, redirect: 'works', qr: 'works' });
});

test('the trial takes no option, and refuses an environment that names an account', () => {
  for (const args of [[], ['--remote'], [root, '--remote'], ['--remote', root]]) {
    assert.throws(() => local.parseCheckArgs(args, {}), /^Error: Usage: /);
  }
  for (const name of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CF_API_TOKEN']) {
    const { status, stdout, stderr } = runTrial([join(root, 'not-there')], { [name]: PLANTED });
    assert.deepEqual(
      [status, stdout, stderr],
      [1, '', `This check is local only. Unset ${name} and run it again.\n`],
    );
  }
  assert.equal(local.parseCheckArgs([root], { PATH: 'x' }), root);
});

test('a link is asked for at its address as a browser sends it', () => {
  for (const [path, sent] of [
    ['/promo ', '/promo%20'],
    ['/caf\u00e9/a', '/caf%C3%A9/a'],
    ['/a?b', '/a%3Fb'],
    ['/a%2fb', '/a%252fb'],
  ]) {
    const records = new Map([[`${DOMAIN}:${path}`, { ...redirect, path }]]);
    assert.equal(local.findRedirect(records)?.url, `https://${DOMAIN}${sent}`, path);
  }
});

test('the local Worker runs with the settings of wrangler.toml, however they are quoted', () => {
  const flags = 'compatibility_flags = [\n  "nodejs_compat", # why\n  \'other_flag\',\n]\n';
  for (const quote of ['"', "'"]) {
    const date = `compatibility_date = ${quote}2026-07-22${quote} # why\n`;
    assert.deepEqual(local.runtimeSettings(date), {
      compatibilityDate: '2026-07-22',
      compatibilityFlags: [],
    });
    assert.deepEqual(local.runtimeSettings(`${date}# compatibility_flags = ["no"]\n${flags}`), {
      compatibilityDate: '2026-07-22',
      compatibilityFlags: ['nodejs_compat', 'other_flag'],
    });
  }
  assert.throws(() => local.runtimeSettings('name = "x"'), /has no compatibility_date/);
});

test('a byte order mark before the first record is dropped, as the check of the archive does', async () => {
  const directory = await download('marked', RECORDS);
  const lines = Object.entries(RECORDS).map(([key, value]) => JSON.stringify({ key, value }));
  await writeFile(archive('marked'), gzipSync(`\uFEFF${lines.join('\n')}`));
  const { destination, records } = await drill.runRestoreDrill({ directory }, root);
  assert.equal(records, 3);
  const unpackedRecords = local.parseRecords(
    await readFile(join(destination, 'kv-records.ndjson'), 'utf8'),
  );
  assert.deepEqual([...unpackedRecords.keys()], Object.keys(RECORDS));
});

test('a file that the drill did not write gives a fixed text', async () => {
  for (const text of [PLANTED, '{"key":1,"value":2}', `{"key":"${PLANTED}"}`, 'null']) {
    assert.throws(() => local.parseRecords(text), {
      message: 'A line of kv-records.ndjson is not a record of the drill',
    });
  }
  assert.throws(() => local.parseRecords(''), /holds no records/);
  assert.throws(
    () => local.parseRecords('{"key":"a","value":1}\n{"key":"a","value":2}'),
    /repeats a key/,
  );
  await assert.rejects(local.checkLocalRestore(join(root, 'not-there')), error => {
    assert.match(local.checkFailureMessage(error), /^The local check could not run\./);
    return true;
  });
});

const fails = text => async () => {
  throw new Error(text);
};
const stop = async () => {};

test('the local stores are removed when the runtime fails to start, to run or to stop', async () => {
  const folder = await mkdtemp(join(root, 'stores-'));
  const stores = [];
  const runtime = dispose => state => {
    stores.push(state);
    writeFileSync(join(state, 'plaintext'), 'x');
    return { dispose };
  };
  const start = state => {
    runtime(stop)(state);
    throw new Error('start');
  };
  assert.equal(await local.withLocalStores(folder, runtime(stop), async () => 'result'), 'result');
  await assert.rejects(local.withLocalStores(folder, start, stop), /start/);
  await assert.rejects(local.withLocalStores(folder, runtime(stop), fails('use')), /use/);
  await assert.rejects(local.withLocalStores(folder, runtime(fails('stop')), stop), /stop/);
  assert.equal(new Set(stores).size, 4);
  assert.deepEqual(await readdir(folder), []);
});
