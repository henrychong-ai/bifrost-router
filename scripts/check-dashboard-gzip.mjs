#!/usr/bin/env node
/**
 * Dashboard size gate (v1.49.0): the built dashboard split into START-UP
 * CODE and ON-DEMAND FILES, each under its own fixed ceiling, plus the pdf.js
 * data contract. Every served file is in exactly one part, or is the
 * changelog route chunk, which keeps its own gate
 * (`scripts/check-changelog-chunk-size.mjs`) and is in neither part.
 *
 * START-UP CODE: what nearly every dashboard visit fetches. `index.html`,
 * every same-origin file it references, and the closure over STATIC imports
 * (each chunk's file, its CSS and its assets) of the Vite manifest's entry
 * chunks and of the lazy pages in ALWAYS_LOADED (the landing page). Read from
 * `admin/dist/.vite/manifest.json` (`build.manifest` in admin/vite.config.ts;
 * both Dockerfiles delete `dist/.vite/` after the build, so it is never
 * served and never counted).
 *
 * ON-DEMAND FILES: everything else that is served (the other lazy pages and
 * their CSS, the PDF renderer chunk, the pdf.js worker, character maps and
 * decoders, public files no page references). They cost a visitor nothing
 * until a page or an action asks for them.
 *
 * Both ceilings are written here, never a stored baseline: this template has
 * no production release to measure against, and a fork changes its own
 * dashboard. A ceiling is the measurement of the build that set it plus 8%,
 * rounded up to a whole 16 KiB, and raising one is an explicit, reviewed
 * edit with its reason in the commit, as for the changelog chunk's ceiling.
 * The split is what matters most: a change that pulls the PDF renderer into
 * start-up code moves about 1.6 MB into the start-up part and fails at
 * once.
 *
 * THE pdf.js DATA CONTRACT: the PDF renderer asks for its worker, character
 * maps and decoders under `assets/pdfjs-<version>-<hash>/`, and pdf.js
 * swallows a missing data file silently, so the gate checks the directory
 * (`pdfjsDataProblems`).
 *
 * Everything here FAILS CLOSED: a missing manifest or `index.html`, a
 * manifest of the wrong shape, a start-up file the build did not emit, a
 * changelog chunk that is not exactly one file, or a broken pdf.js directory
 * is an error, never a pass.
 *
 * Usage:
 *   node scripts/check-dashboard-gzip.mjs                 # admin/dist
 *   DASHBOARD_DIST_DIR=<path> node scripts/check-dashboard-gzip.mjs
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { CHANGELOG_CHUNK_PATTERN } from './check-changelog-chunk-size.mjs';
import { startedDirectly } from './started-directly.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The start-up ceiling (v1.49.0). Measured on the v1.49.0 build: 622,533
 * gzip bytes (level 9), of which the Inter font `index.html` preloads is
 * 351,777; the v1.48.1 build's start-up code was 621,872, so the image maker
 * and pdf.js add 661 bytes (the shared stored-type and film guards). Plus
 * 8%, rounded up to a whole 16 KiB: 688,128 bytes (672 KiB).
 */
export const STARTUP_GZIP_CEILING_BYTES = 688_128;

/**
 * The on-demand ceiling (v1.49.0). Measured on the v1.49.0 build: 2,382,933
 * gzip bytes (level 9), of which pdf.js (the renderer chunk, the worker, the
 * character maps, the decoders and the licences) is 1,632,241; the v1.48.1
 * build's on-demand files (the other lazy pages and the fonts no page
 * preloads) were 744,679. Plus 8%, rounded up to a whole 16 KiB: 2,588,672
 * bytes (2,528 KiB).
 */
export const ON_DEMAND_GZIP_CEILING_BYTES = 2_588_672;

/**
 * Lazy pages counted as start-up code: `lazyPage` routes (admin/src/App.tsx)
 * that nearly every visit fetches. Each must resolve in the manifest, else
 * the check fails (a renamed page would otherwise slip into on-demand
 * unseen).
 */
export const ALWAYS_LOADED = ['src/pages/dashboard.tsx'];

/**
 * Built files nginx never serves: Vite's `.vite/` manifest, which both
 * Dockerfiles delete after the build (`scripts/check-dashboard-security
 * .test.mjs` pins that).
 */
export const NOT_SERVED = [/^\.vite\//];

/** The measurement, as the report states it. */
export const MEASUREMENT_METHOD =
  'per-file gzip (level 9) of every served admin/dist file, split into start-up code (index.html, its references, the manifest closure of the entry and the always-loaded pages over static imports), on-demand files and the changelog route chunk';

function collectFiles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const path = resolve(directory, entry.name);
      return entry.isDirectory() ? collectFiles(path) : entry.isFile() ? [path] : [];
    })
    .toSorted();
}

const HTML_ORIGIN = 'https://dashboard.invalid';

/**
 * Local files `index.html` loads: every `src` or `href` (quoted or not) that
 * resolves, against the page at the site root, to a path on the dashboard's
 * own origin (`/a.js`, `./a.js` and `a.js` alike), without query or
 * fragment. Addresses with a scheme, protocol-relative ones and bare
 * fragments are not files of this build.
 */
export function htmlReferences(html) {
  const references = new Set();
  for (const match of html.matchAll(/\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!value || value.startsWith('#') || /^[a-z][a-z\d+.-]*:/i.test(value)) continue;
    const url = new URL(value, `${HTML_ORIGIN}/index.html`);
    if (url.origin !== HTML_ORIGIN) continue;
    const path = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (path) references.add(path);
  }
  return references;
}

/** A manifest list field: absent, or an array of strings; anything else throws. */
function names(chunk, field, key) {
  const value = chunk[field];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(name => typeof name !== 'string')) {
    throw new Error(`Dashboard build manifest: ${key}.${field} is not a list of names`);
  }
  return value;
}

/**
 * The start-up set: `index.html`, what it references, and the closure of
 * the manifest's entries and of `alwaysLoaded` over static `imports` (each
 * chunk's `file`, `css` and `assets`). Throws (fails closed) when the
 * manifest is not an object, has no entry, lacks an always-loaded page,
 * names a chunk that is not in it, or has a list field that is not a list
 * of names.
 */
export function startupFiles(manifest, html, alwaysLoaded = ALWAYS_LOADED) {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw new Error('Dashboard build manifest is not an object: build with build.manifest on');
  }
  const entries = Object.keys(manifest).filter(key => manifest[key]?.isEntry === true);
  if (entries.length === 0) throw new Error('Dashboard build manifest has no entry chunk');
  const absent = alwaysLoaded.filter(key => !Object.hasOwn(manifest, key));
  if (absent.length > 0) {
    throw new Error(
      `Dashboard build manifest has no ${absent.join(', ')}: update ALWAYS_LOADED in scripts/check-dashboard-gzip.mjs`,
    );
  }
  const files = new Set(['index.html', ...htmlReferences(html)]);
  const seen = new Set();
  const pending = [...entries, ...alwaysLoaded];
  while (pending.length > 0) {
    const key = pending.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    const chunk = Object.hasOwn(manifest, key) ? manifest[key] : undefined;
    if (typeof chunk !== 'object' || chunk === null || typeof chunk.file !== 'string') {
      throw new Error(`Dashboard build manifest names a chunk it does not describe: ${key}`);
    }
    files.add(chunk.file);
    for (const css of names(chunk, 'css', key)) files.add(css);
    for (const asset of names(chunk, 'assets', key)) files.add(asset);
    pending.push(...names(chunk, 'imports', key));
  }
  return files;
}

/**
 * Every served file in exactly one part: the changelog chunk (exactly one,
 * else it throws), start-up, or on-demand. A start-up file the build did not
 * emit throws: the manifest and the output disagree.
 */
export function classifyFiles(files, manifest, html, alwaysLoaded = ALWAYS_LOADED) {
  const served = files.filter(file => !NOT_SERVED.some(pattern => pattern.test(file.path)));
  const changelogFiles = served.filter(file => CHANGELOG_CHUNK_PATTERN.test(file.path));
  if (changelogFiles.length !== 1) {
    throw new Error(
      `expected exactly 1 changelog chunk matching ${CHANGELOG_CHUNK_PATTERN}, found ${
        changelogFiles.length
      }${changelogFiles.length ? `: ${changelogFiles.map(e => e.path).join(', ')}` : ''} — ` +
        'the split cannot be applied until the pattern matches the emitted chunk',
    );
  }
  const changelog = changelogFiles[0];
  const startupPaths = startupFiles(manifest, html, alwaysLoaded);
  const emitted = new Set(served.map(file => file.path));
  const missing = [...startupPaths].filter(path => !emitted.has(path));
  if (missing.length > 0) {
    throw new Error(`Dashboard start-up files missing from the build: ${missing.join(', ')}`);
  }
  const rest = served.filter(file => file !== changelog);
  return {
    changelog,
    startup: rest.filter(file => startupPaths.has(file.path)),
    onDemand: rest.filter(file => !startupPaths.has(file.path)),
  };
}

/** The pdf.js worker's served name in the data directory (admin/vite.config.ts). */
export const PDFJS_WORKER_FILE = 'pdf.worker.min.js';

/**
 * The hash in the pdf.js data directory's name: the first 12 hex digits of
 * a SHA-256 over every file in it, in name order, each as its name, a NUL,
 * its bytes and a NUL. `admin/vite.config.ts` (`pdfjsDataHash`) names the
 * directory with the same hash, so nginx's year-long immutable cache of
 * `/assets/` never serves an older file at an unchanged address.
 */
export function pdfjsDataHash(files) {
  const hash = createHash('sha256');
  for (const name of [...files.keys()].toSorted()) {
    hash.update(name);
    hash.update('\0');
    hash.update(files.get(name));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

/**
 * The pdf.js data contract: the renderer asks for its worker, character maps
 * and decoders under `assets/pdfjs-<version>-<hash>/`, with `<version>` the
 * pdfjs-dist version and `<hash>` its files' `pdfjsDataHash`, and pdf.js
 * swallows a missing data file silently. So the build must hold exactly one
 * such directory, for the installed version, named with the hash of what it
 * holds (`hashOf(dir)` computes it over the built files), with the worker,
 * every character map pdfjs-dist ships (`cmaps`, its file names), both
 * JavaScript decoders, no `.wasm` file, no `.mjs` file (nginx serves `.mjs`
 * as a type a browser will not run) and no font data. Returns the reasons it
 * does not; empty when it does.
 */
export function pdfjsDataProblems(paths, { version, cmaps }, hashOf) {
  const problems = [];
  const directories = new Set(
    paths.filter(path => /^assets\/pdfjs-[^/]+\//.test(path)).map(path => path.split('/')[1]),
  );
  const name = new RegExp(`^pdfjs-${version.replaceAll('.', '\\.')}-[0-9a-f]{12}$`);
  const ourDirs = [...directories].filter(directory => name.test(directory));
  const others = [...directories].filter(directory => !name.test(directory));
  if (others.length > 0) problems.push(`pdf.js data for another version: ${others.join(', ')}`);
  if (ourDirs.length !== 1) {
    problems.push(
      `expected exactly 1 assets/pdfjs-${version}-<hash>/ directory, found ${ourDirs.length}`,
    );
    return problems;
  }
  const directory = ourDirs[0];
  const base = `assets/${directory}/`;
  const expectedHash = hashOf(base);
  if (directory !== `pdfjs-${version}-${expectedHash}`) {
    problems.push(`${base} is not named for the hash of its files (${expectedHash})`);
  }
  const ours = new Set(
    paths.filter(path => path.startsWith(base)).map(path => path.slice(base.length)),
  );
  const missing = [
    PDFJS_WORKER_FILE,
    ...cmaps.map(file => `cmaps/${file}`),
    'wasm/openjpeg_nowasm_fallback.js',
    'wasm/jbig2_nowasm_fallback.js',
  ].filter(file => !ours.has(file));
  if (missing.length > 0) {
    problems.push(
      `${base} lacks ${missing.length} file(s) the renderer asks for: ${missing.slice(0, 5).join(', ')}`,
    );
  }
  const unwanted = [...ours].filter(
    file => file.endsWith('.wasm') || file.endsWith('.mjs') || file.startsWith('standard_fonts/'),
  );
  if (unwanted.length > 0) problems.push(`${base} holds files it must not: ${unwanted.join(', ')}`);
  return problems;
}

/** The installed pdfjs-dist: its version and its character map file names. */
export function installedPdfjs(root = repoRoot) {
  const require = createRequire(resolve(root, 'admin/package.json'));
  const base = dirname(require.resolve('pdfjs-dist/package.json'));
  const { version } = JSON.parse(readFileSync(resolve(base, 'package.json'), 'utf8'));
  // The runtime version the renderer reports must be the package's
  const runtime = readFileSync(resolve(base, 'build/pdf.mjs'), 'utf8').match(
    /^const version = "([^"]+)";$/m,
  )?.[1];
  if (runtime !== version) {
    throw new Error(`pdfjs-dist ${version} reports runtime version ${runtime ?? 'none'}`);
  }
  return { version, cmaps: readdirSync(resolve(base, 'cmaps')) };
}

const sum = files => files.reduce((total, file) => total + file.gzipBytes, 0);

/**
 * The build at `directory`, measured and split. A build without a manifest or
 * an `index.html` throws, and so does one whose pdf.js data breaks the
 * contract (`pdfjsDataProblems`, against the installed pdfjs-dist unless
 * `pdfjs` is given; `pdfjs: false` skips the check, for measuring a build
 * from before the PDF renderer).
 */
export function measureDashboardGzip(directory, { pdfjs } = {}) {
  const root = resolve(directory);
  if (!statSync(root).isDirectory()) throw new Error(`${root} is not a directory`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(resolve(root, '.vite/manifest.json'), 'utf8'));
  } catch {
    throw new Error(
      `dashboard build manifest missing or not JSON (${resolve(root, '.vite/manifest.json')}): build the dashboard first`,
    );
  }
  let html;
  try {
    html = readFileSync(resolve(root, 'index.html'), 'utf8');
  } catch {
    throw new Error('dashboard build has no index.html: build the dashboard first');
  }
  const files = collectFiles(root).map(path => ({
    path: relative(root, path).replaceAll('\\', '/'),
    gzipBytes: gzipSync(readFileSync(path), { level: 9 }).byteLength,
  }));
  const parts = classifyFiles(files, manifest, html);
  // The report lists served files only, so they sum to its totals
  const served = files.filter(file => !NOT_SERVED.some(pattern => pattern.test(file.path)));
  if (pdfjs !== false) {
    const hashOf = base =>
      pdfjsDataHash(
        new Map(
          served
            .filter(file => file.path.startsWith(base))
            .map(file => [file.path.slice(base.length), readFileSync(resolve(root, file.path))]),
        ),
      );
    const problems = pdfjsDataProblems(
      served.map(file => file.path),
      pdfjs ?? installedPdfjs(),
      hashOf,
    );
    if (problems.length > 0) throw new Error(`dashboard build: ${problems.join('; ')}`);
  }
  return {
    method: MEASUREMENT_METHOD,
    changelogChunk: parts.changelog.path,
    startup: {
      ceilingBytes: STARTUP_GZIP_CEILING_BYTES,
      totalGzipBytes: sum(parts.startup),
      files: parts.startup.map(file => file.path),
    },
    onDemand: {
      ceilingBytes: ON_DEMAND_GZIP_CEILING_BYTES,
      totalGzipBytes: sum(parts.onDemand),
    },
    changelogGzipBytes: parts.changelog.gzipBytes,
    totalGzipBytes: sum(parts.startup) + sum(parts.onDemand) + parts.changelog.gzipBytes,
    files: served,
  };
}

/** Bytes as KiB with one decimal, as the size line shows them. */
export const kib = bytes => (bytes / 1024).toFixed(1);

/** The line a release's CHANGELOG entry may carry: both parts and their ceilings. */
export function sizeLine(startupBytes, onDemandBytes) {
  return (
    `Dashboard start-up code: ${kib(startupBytes)} KiB gzip (ceiling ${kib(STARTUP_GZIP_CEILING_BYTES)} KiB); ` +
    `on-demand files ${kib(onDemandBytes)} KiB gzip (ceiling ${kib(ON_DEMAND_GZIP_CEILING_BYTES)} KiB)`
  );
}

/**
 * Measure the build and throw when a part is past its ceiling; returns the
 * report. `options` goes to `measureDashboardGzip`: only a test passes
 * `{ pdfjs: false }` for a fake build with no pdf.js data. The command line
 * never skips the pdf.js data contract, whatever the environment says.
 */
export function main(env = process.env, options = {}) {
  const directory = resolve(repoRoot, env.DASHBOARD_DIST_DIR || 'admin/dist');
  const report = measureDashboardGzip(directory, options);
  const { startup, onDemand } = report;

  console.log(
    `Dashboard start-up code gzip: ${startup.totalGzipBytes} bytes ` +
      `(${kib(startup.totalGzipBytes)} KiB; ceiling ${startup.ceilingBytes}).`,
  );
  console.log(
    `Dashboard on-demand files gzip: ${onDemand.totalGzipBytes} bytes ` +
      `(${kib(onDemand.totalGzipBytes)} KiB; ceiling ${onDemand.ceilingBytes}).`,
  );
  console.log(`Size line: ${sizeLine(startup.totalGzipBytes, onDemand.totalGzipBytes)}`);

  const failures = [];
  if (startup.totalGzipBytes > startup.ceilingBytes) {
    failures.push(
      `start-up code exceeds its ceiling by ${startup.totalGzipBytes - startup.ceilingBytes} bytes — ` +
        'check that no on-demand code (the PDF renderer, a lazy page) is now imported statically; ' +
        'raising STARTUP_GZIP_CEILING_BYTES is an explicit decision (scripts/check-dashboard-gzip.mjs)',
    );
  }
  if (onDemand.totalGzipBytes > onDemand.ceilingBytes) {
    failures.push(
      `on-demand files exceed their ceiling by ${onDemand.totalGzipBytes - onDemand.ceilingBytes} bytes — ` +
        'raising ON_DEMAND_GZIP_CEILING_BYTES is an explicit decision (scripts/check-dashboard-gzip.mjs)',
    );
  }
  if (failures.length > 0) throw new Error(failures.join('; '));
  return report;
}

if (startedDirectly(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`✗ Dashboard size gate failed: ${error.message}`);
    process.exitCode = 1;
  }
}
