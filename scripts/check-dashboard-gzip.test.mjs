/**
 * Dashboard size gate tests (v1.49.0): start-up code and on-demand files,
 * each under a fixed ceiling, the changelog chunk in neither part, and the
 * pdf.js data contract. A missing or malformed manifest or pdf.js data
 * directory must FAIL CLOSED, never pass for want of something to measure.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const {
  ALWAYS_LOADED,
  classifyFiles,
  htmlReferences,
  installedPdfjs,
  kib,
  main,
  measureDashboardGzip,
  NOT_SERVED,
  ON_DEMAND_GZIP_CEILING_BYTES,
  PDFJS_WORKER_FILE,
  pdfjsDataHash,
  pdfjsDataProblems,
  STARTUP_GZIP_CEILING_BYTES,
  sizeLine,
  startupFiles,
} = await import('./check-dashboard-gzip.mjs');

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'bifrost-dashboard-gzip-'));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * A minimal dashboard build: the entry chunk, the landing page, one lazy page,
 * the changelog route chunk, `index.html` and its manifest. No pdf.js data
 * (the runs that use it skip the data contract).
 */
async function fakeDist(dir, { entryText = 'console.log("app");', lazyText = 'export {}' } = {}) {
  const dist = join(dir, 'dist');
  await mkdir(join(dist, 'assets'), { recursive: true });
  await mkdir(join(dist, '.vite'), { recursive: true });
  await writeFile(join(dist, 'assets', 'index-abc.js'), entryText);
  await writeFile(join(dist, 'assets', 'dashboard-a.js'), 'export const d = 1;');
  await writeFile(join(dist, 'assets', 'routes-b.js'), lazyText);
  await writeFile(join(dist, 'assets', 'changelog-def.js'), 'export default 1;');
  await writeFile(
    join(dist, 'index.html'),
    '<script type="module" src="/assets/index-abc.js"></script>',
  );
  await writeFile(
    join(dist, '.vite', 'manifest.json'),
    JSON.stringify({
      'index.html': {
        file: 'assets/index-abc.js',
        isEntry: true,
        dynamicImports: [
          'src/pages/dashboard.tsx',
          'src/pages/routes.tsx',
          'src/pages/changelog.tsx',
        ],
      },
      'src/pages/dashboard.tsx': { file: 'assets/dashboard-a.js', isDynamicEntry: true },
      'src/pages/routes.tsx': { file: 'assets/routes-b.js', isDynamicEntry: true },
      'src/pages/changelog.tsx': { file: 'assets/changelog-def.js', isDynamicEntry: true },
    }),
  );
  return dist;
}

const fakeEnv = dist => ({ DASHBOARD_DIST_DIR: dist });
/** A fake build has no pdf.js data: the test, never the environment, turns the contract off. */
const noPdfjs = { pdfjs: false };

/** Quiet the gate's report lines for one run. */
function quietly(run) {
  const log = console.log;
  console.log = () => {};
  try {
    return run();
  } finally {
    console.log = log;
  }
}

test('start-up code past its ceiling fails; the same bytes on demand pass', async () => {
  await withTempDir(async dir => {
    const dist = await fakeDist(dir);
    const report = quietly(() => main(fakeEnv(dist), noPdfjs));
    assert.deepEqual(report.startup.files.toSorted(), [
      'assets/dashboard-a.js',
      'assets/index-abc.js',
      'index.html',
    ]);
    // Incompressible, so its gzip is about as large as itself
    const noise = randomBytes(STARTUP_GZIP_CEILING_BYTES + 4096);
    await writeFile(join(dist, 'assets', 'routes-b.js'), noise);
    assert.doesNotThrow(() => quietly(() => main(fakeEnv(dist), noPdfjs)));
    await writeFile(join(dist, 'assets', 'index-abc.js'), noise);
    assert.throws(
      () => quietly(() => main(fakeEnv(dist), noPdfjs)),
      /start-up code exceeds its ceiling/,
    );
  });
});

test('on-demand files past the ceiling fail', async () => {
  await withTempDir(async dir => {
    const dist = await fakeDist(dir);
    await writeFile(
      join(dist, 'assets', 'routes-b.js'),
      randomBytes(ON_DEMAND_GZIP_CEILING_BYTES + 4096),
    );
    assert.throws(
      () => quietly(() => main(fakeEnv(dist), noPdfjs)),
      /on-demand files exceed their ceiling/,
    );
  });
});

test('the gate runs the pdf.js data contract unless a test turns it off', async () => {
  await withTempDir(async dir => {
    const dist = await fakeDist(dir);
    assert.throws(
      () => quietly(() => main({ DASHBOARD_DIST_DIR: dist })),
      /exactly 1 assets\/pdfjs-.*found 0/,
    );
    // No environment variable turns it off
    assert.throws(
      () => quietly(() => main({ DASHBOARD_DIST_DIR: dist, DASHBOARD_SKIP_PDFJS_CHECK: '1' })),
      /exactly 1 assets\/pdfjs-.*found 0/,
    );
  });
});

test('the command line never skips the pdf.js data contract', async () => {
  await withTempDir(async dir => {
    const dist = await fakeDist(dir);
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'check-dashboard-gzip.mjs')],
      {
        env: { ...process.env, DASHBOARD_DIST_DIR: dist, DASHBOARD_SKIP_PDFJS_CHECK: '1' },
        encoding: 'utf8',
      },
    );
    assert.equal(run.status, 1);
    assert.match(run.stderr, /exactly 1 assets\/pdfjs-.*found 0/);
  });
});

test('the build manifest is required, and never counted', async () => {
  await withTempDir(async dir => {
    const dist = await fakeDist(dir);
    const report = measureDashboardGzip(dist, { pdfjs: false });
    assert.ok(
      !report.startup.files.some(path => path.startsWith('.vite/')),
      'the manifest is no start-up file',
    );
    const counted =
      report.startup.totalGzipBytes + report.onDemand.totalGzipBytes + report.changelogGzipBytes;
    assert.equal(report.totalGzipBytes, counted);
    // The report lists served files only, summing to its total
    assert.ok(!report.files.some(file => file.path.startsWith('.vite/')));
    assert.equal(
      report.files.reduce((total, file) => total + file.gzipBytes, 0),
      report.totalGzipBytes,
    );
    assert.ok(NOT_SERVED.some(pattern => pattern.test('.vite/manifest.json')));
    await rm(join(dist, '.vite'), { recursive: true });
    assert.throws(() => measureDashboardGzip(dist, { pdfjs: false }), /manifest missing/);
  });
});

test('a build with no index.html fails closed', async () => {
  await withTempDir(async dir => {
    const dist = await fakeDist(dir);
    await rm(join(dist, 'index.html'));
    assert.throws(() => measureDashboardGzip(dist, { pdfjs: false }), /no index\.html/);
  });
});

// The split
const manifest = {
  'index.html': {
    file: 'assets/index-a.js',
    isEntry: true,
    imports: ['_shared.js', '_zod.js'],
    dynamicImports: ['src/pages/guide.tsx', 'src/pages/changelog.tsx'],
    css: ['assets/index-a.css'],
  },
  '_shared.js': { file: 'assets/shared-b.js', imports: ['_zod.js'], assets: ['assets/logo.svg'] },
  '_zod.js': { file: 'assets/zod-c.js' },
  'src/pages/guide.tsx': {
    file: 'assets/guide-d.js',
    isDynamicEntry: true,
    imports: ['_shared.js'],
    css: ['assets/guide-d.css'],
  },
  'src/pages/changelog.tsx': { file: 'assets/changelog-e.js', isDynamicEntry: true },
  // The always-loaded landing page, with a chunk only it imports
  'src/pages/dashboard.tsx': {
    file: 'assets/dashboard-h.js',
    isDynamicEntry: true,
    imports: ['_shared.js', '_table.js'],
  },
  '_table.js': { file: 'assets/table-i.js' },
  'src/lib/preview-image-pdf.ts': { file: 'assets/preview-image-pdf-f.js', isDynamicEntry: true },
};
const html =
  '<link rel="icon" href="https://assets.example.com/x.ico"><script type="module" src="/assets/index-a.js"></script>' +
  '<link rel="modulepreload" href="/assets/zod-c.js?v=1"><link href="//cdn.example/y.css"><img src="/vite.svg#a">' +
  '<script src=zod-jitless.js></script>';
const file = (path, gzipBytes = 10) => ({ path, gzipBytes });
const build = [
  file('index.html'),
  file('vite.svg'),
  file('zod-jitless.js'),
  file('assets/index-a.js', 100),
  file('assets/index-a.css', 20),
  file('assets/shared-b.js', 50),
  file('assets/logo.svg', 5),
  file('assets/zod-c.js', 30),
  file('assets/guide-d.js', 40),
  file('assets/guide-d.css', 4),
  file('assets/changelog-e.js', 2),
  file('assets/preview-image-pdf-f.js', 134),
  file('assets/pdfjs-6.5.438-0123456789ab/pdf.worker.min.js', 380),
  file('assets/pdfjs-6.5.438-0123456789ab/cmaps/UniJIS-UCS2-H.bcmap', 17),
  file('assets/pdfjs-6.5.438-0123456789ab/wasm/openjpeg_nowasm_fallback.js', 90),
  file('assets/pdfjs-6.5.438-0123456789ab/wasm/jbig2_nowasm_fallback.js', 42),
  file('assets/dashboard-h.js', 12),
  file('assets/table-i.js', 3),
  file('.vite/manifest.json', 3),
];

test('index.html references: same-origin paths only, without query or fragment', () => {
  assert.deepEqual([...htmlReferences(html)].toSorted(), [
    'assets/index-a.js',
    'assets/zod-c.js',
    'vite.svg',
    'zod-jitless.js',
  ]);
});

test('start-up is index.html, its references and the static closure of the entry and the landing page', () => {
  assert.deepEqual(ALWAYS_LOADED, ['src/pages/dashboard.tsx']);
  assert.deepEqual([...startupFiles(manifest, html)].toSorted(), [
    'assets/dashboard-h.js',
    'assets/index-a.css',
    'assets/index-a.js',
    'assets/logo.svg',
    'assets/shared-b.js',
    'assets/table-i.js',
    'assets/zod-c.js',
    'index.html',
    'vite.svg',
    'zod-jitless.js',
  ]);
});

/** The sorted paths of a part's files. */
const paths = part => part.map(f => f.path).toSorted();

test('every served file is in exactly one part; the manifest in none', () => {
  const parts = classifyFiles(build, manifest, html);
  assert.equal(parts.changelog.path, 'assets/changelog-e.js');
  assert.deepEqual(paths(parts.onDemand), [
    'assets/guide-d.css',
    'assets/guide-d.js',
    'assets/pdfjs-6.5.438-0123456789ab/cmaps/UniJIS-UCS2-H.bcmap',
    'assets/pdfjs-6.5.438-0123456789ab/pdf.worker.min.js',
    'assets/pdfjs-6.5.438-0123456789ab/wasm/jbig2_nowasm_fallback.js',
    'assets/pdfjs-6.5.438-0123456789ab/wasm/openjpeg_nowasm_fallback.js',
    'assets/preview-image-pdf-f.js',
  ]);
  const all = [...paths(parts.startup), ...paths(parts.onDemand), parts.changelog.path];
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(
    all.toSorted(),
    build
      .map(f => f.path)
      .filter(p => !p.startsWith('.vite/'))
      .toSorted(),
  );
});

test('the split fails closed on a missing changelog chunk, a missing start-up file or a bad manifest', () => {
  assert.throws(
    () =>
      classifyFiles(
        build.filter(f => f.path !== 'assets/changelog-e.js'),
        manifest,
        html,
      ),
    /exactly 1 changelog chunk/,
  );
  assert.throws(
    () => classifyFiles([...build, file('assets/changelog-z.js')], manifest, html),
    /found 2/,
  );
  assert.throws(
    () =>
      classifyFiles(
        build.filter(f => f.path !== 'assets/table-i.js'),
        manifest,
        html,
      ),
    /start-up files missing from the build: assets\/table-i.js/,
  );
  assert.throws(() => startupFiles(null, html), /not an object/);
  assert.throws(() => startupFiles([], html), /not an object/);
  assert.throws(() => startupFiles({ a: { file: 'a.js' } }, html), /no entry chunk/);
  const { 'src/pages/dashboard.tsx': _dashboard, ...noLanding } = manifest;
  assert.throws(() => startupFiles(noLanding, html), /update ALWAYS_LOADED/);
  const unknown = { ...manifest, 'index.html': { ...manifest['index.html'], imports: ['_x.js'] } };
  assert.throws(() => startupFiles(unknown, html), /does not describe: _x.js/);
  const inherited = {
    ...manifest,
    'index.html': { ...manifest['index.html'], imports: ['constructor'] },
  };
  assert.throws(() => startupFiles(inherited, html), /does not describe: constructor/);
  const badList = { ...manifest, '_zod.js': { file: 'assets/zod-c.js', css: 'x.css' } };
  assert.throws(() => startupFiles(badList, html), /_zod.js.css is not a list of names/);
});

/** A pdf.js data directory of this version, named with `hash`. */
const named = hash => `assets/pdfjs-6.5.438-${hash}/`;
/** Every file the renderer asks for, under `base`. */
const pdfjsFiles = base => [
  `${base}${PDFJS_WORKER_FILE}`,
  `${base}cmaps/UniJIS-UCS2-H.bcmap`,
  `${base}cmaps/LICENSE`,
  `${base}wasm/openjpeg_nowasm_fallback.js`,
  `${base}wasm/jbig2_nowasm_fallback.js`,
];
/** A hash of the directory's files that matches its name. */
const right = () => '0123456789ab';

test('the pdf.js data contract: one hashed directory for the installed version, the worker, every map and both decoders', () => {
  const pdfjs = { version: '6.5.438', cmaps: ['UniJIS-UCS2-H.bcmap', 'LICENSE'] };
  const files = pdfjsFiles;
  const base = named('0123456789ab');
  const good = files(base);
  assert.deepEqual(pdfjsDataProblems(good, pdfjs, right), []);
  // A directory not named for its files' hash fails
  assert.match(
    pdfjsDataProblems(good, pdfjs, () => 'ffffffffffff').join(),
    /not named for the hash of its files \(ffffffffffff\)/,
  );
  // The unhashed name of before, and a second hashed directory, fail
  assert.match(
    pdfjsDataProblems(files('assets/pdfjs-6.5.438/'), pdfjs, right).join(),
    /another version: pdfjs-6.5.438.*exactly 1/,
  );
  assert.match(
    pdfjsDataProblems([...good, ...files(named('aaaaaaaaaaaa'))], pdfjs, right).join(),
    /found 2/,
  );
  assert.match(
    pdfjsDataProblems(
      good.filter(p => !p.endsWith(PDFJS_WORKER_FILE)),
      pdfjs,
      right,
    ).join(),
    /lacks 1 file\(s\).*pdf\.worker\.min\.js/,
  );
  assert.match(pdfjsDataProblems(good.slice(0, 2), pdfjs, right).join(), /lacks 3 file/);
  assert.match(
    pdfjsDataProblems(
      [...good, 'assets/pdfjs-6.4.0-0123456789ab/cmaps/x.bcmap'],
      pdfjs,
      right,
    ).join(),
    /another version: pdfjs-6.4.0/,
  );
  for (const unwanted of ['wasm/openjpeg.wasm', 'standard_fonts/Foxit.pfb', 'pdf.worker.min.mjs']) {
    assert.match(
      pdfjsDataProblems([...good, `${base}${unwanted}`], pdfjs, right).join(),
      /holds files it must not/,
      unwanted,
    );
  }
  // A build with no pdf.js data at all has no directory
  assert.match(pdfjsDataProblems([], pdfjs, right).join(), /found 0/);
});

test('the data hash changes with any byte or name, and not with order', () => {
  const a = new Map([
    ['pdf.worker.min.js', Buffer.from('worker')],
    ['cmaps/A.bcmap', Buffer.from('map')],
  ]);
  const reordered = new Map([...a].toReversed());
  assert.match(pdfjsDataHash(a), /^[0-9a-f]{12}$/);
  assert.equal(pdfjsDataHash(reordered), pdfjsDataHash(a));
  const patched = new Map(a).set('cmaps/A.bcmap', Buffer.from('map2'));
  assert.notEqual(pdfjsDataHash(patched), pdfjsDataHash(a));
  const renamed = new Map([...a].map(([k, v]) => [k === 'cmaps/A.bcmap' ? 'cmaps/B.bcmap' : k, v]));
  assert.notEqual(pdfjsDataHash(renamed), pdfjsDataHash(a));
});

test('the installed pdfjs-dist: its package and runtime versions agree, and its maps are listed', () => {
  const installed = installedPdfjs();
  assert.equal(installed.version, '6.5.438');
  assert.ok(installed.cmaps.length > 100);
});

test('the ceilings are whole 16 KiB steps', () => {
  for (const ceiling of [STARTUP_GZIP_CEILING_BYTES, ON_DEMAND_GZIP_CEILING_BYTES]) {
    assert.ok(Number.isSafeInteger(ceiling) && ceiling > 0);
    assert.equal(ceiling % 16_384, 0);
  }
  assert.ok(ON_DEMAND_GZIP_CEILING_BYTES > STARTUP_GZIP_CEILING_BYTES);
});

test('the gate prints the size line a CHANGELOG entry may carry', () => {
  assert.equal(
    sizeLine(343_578, 1_700_000),
    `Dashboard start-up code: 335.5 KiB gzip (ceiling ${kib(STARTUP_GZIP_CEILING_BYTES)} KiB); on-demand files 1660.2 KiB gzip (ceiling ${kib(ON_DEMAND_GZIP_CEILING_BYTES)} KiB)`,
  );
});
