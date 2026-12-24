import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

/**
 * The pnpm settings that must not disappear or loosen (v1.51.8). pnpm ignores
 * a setting in the wrong place with a warning at most, and after a new install
 * the lockfile agrees with whatever is left, so nothing else would notice.
 */
const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(resolve(root, path), 'utf8');
const workspace = parse(read('pnpm-workspace.yaml'));

test('package.json files hold no pnpm settings, and pnpm 12 is pinned by hash', () => {
  for (const directory of workspace.packages) {
    const manifest = JSON.parse(read(`${directory}/package.json`));
    assert.equal(Object.hasOwn(manifest, 'pnpm'), false, directory);
  }
  assert.match(
    JSON.parse(read('package.json')).packageManager,
    /^pnpm@12\.\d+\.\d+\+sha512\.[0-9a-f]{128}$/,
  );
});

test('every dependency floor is there, with a version', () => {
  const { '@napi-rs/canvas:optional': leftOut, ...floors } = workspace.overrides;
  assert.equal(leftOut, '-');
  assert.doesNotMatch(read('pnpm-lock.yaml'), /@napi-rs\/canvas@/);
  // By package, once per floor: the range in a selector moves with each advisory
  const packages = Object.keys(floors).map(selector =>
    selector.replace(/^.+(?<!@)>(?=[a-z@])/, '').replace(/(?!^)@.*$/, ''),
  );
  assert.deepEqual(packages.toSorted(), [
    '@babel/core',
    '@hono/node-server',
    'ajv',
    'body-parser',
    'brace-expansion',
    'cross-spawn',
    'devalue',
    'es-toolkit',
    'esbuild',
    'esbuild',
    'fast-uri',
    'flatted',
    'hono',
    'ip-address',
    'minimatch',
    'nanoid',
    'path-to-regexp',
    'picomatch',
    'picomatch',
    'postcss',
    'qs',
    'rollup',
    'sharp',
    'source-map-js',
    'undici',
    'undici',
    'vite',
    'ws',
    'yaml',
  ]);
  for (const [selector, range] of Object.entries(floors)) {
    assert.match(range, /\d+\.\d+/, selector);
  }
});

test('every patch file is applied', () => {
  assert.deepEqual(workspace.patchedDependencies, {
    'qrcode-svg@1.1.0': 'patches/qrcode-svg-1.1.0.patch',
  });
  assert.deepEqual(readdirSync(resolve(root, 'patches')), ['qrcode-svg-1.1.0.patch']);
});

test('only workerd may run an install script', () => {
  assert.deepEqual(workspace.allowBuilds, { esbuild: false, workerd: true });
});

test('no script starts on old packages, and the safe defaults stay on', () => {
  assert.equal(workspace.verifyDepsBeforeRun, 'error');
  assert.equal(workspace.minimumReleaseAgeStrict, true);
  assert.equal(workspace.minimumReleaseAgeIgnoreMissingTime, false);
  for (const setting of [
    'auditConfig',
    'blockExoticSubdeps',
    'dangerouslyAllowAllBuilds',
    'minimumReleaseAge',
    'permissions',
    'pmOnFail',
    'strictDepBuilds',
    'trustLockfile',
  ]) {
    assert.equal(Object.hasOwn(workspace, setting), false, setting);
  }
  // An exclusion names one exact version, never a package or a pattern
  for (const entry of workspace.minimumReleaseAgeExclude ?? []) {
    assert.match(entry, /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d+\.\d+\.\d+[a-z0-9.+-]*$/i);
  }
});

test('CI and the dashboard images take pnpm from one Corepack release, checked by its hash', () => {
  const installer = read('scripts/install-corepack.sh');
  assert.match(installer, /^version=\d+\.\d+\.\d+\nsha512=[0-9a-f]{128}$/m);
  // The build context leaves scripts/ out, but for this file
  assert.match(read('.dockerignore'), /^scripts\/\*\n!scripts\/install-corepack\.sh$/m);
  for (const [file, installs] of [
    ['.github/workflows/ci.yml', 1],
    ['.github/workflows/ci-cd.yml.example', 2],
    ['admin/Dockerfile', 1],
    ['admin/Dockerfile.tailscale', 1],
  ]) {
    const source = read(file);
    assert.equal(source.split(/\bsh \S*install-corepack\.sh\b/).length - 1, installs, file);
    assert.doesNotMatch(source, /corepack@|npm install --global/, file);
    // No second version of pnpm, and no setting through the environment
    assert.doesNotMatch(source, /pnpm@\d|pnpm\/action-setup|corepack prepare/, file);
    assert.doesNotMatch(source, /p?npm_config_/i, file);
  }
});

test('both dashboard images build on one Node image, by digest, of the version .nvmrc names', () => {
  const images = ['admin/Dockerfile', 'admin/Dockerfile.tailscale'].map(
    file => /^FROM (\S+) AS builder$/m.exec(read(file))?.[1] ?? '',
  );
  assert.equal(images[0], images[1]);
  assert.match(images[0], /^node:\d+\.\d+\.\d+-alpine@sha256:[0-9a-f]{64}$/);
  assert.equal(/^node:(\d+)/.exec(images[0])?.[1], read('.nvmrc').trim());
});
