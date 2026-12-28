import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { BACKUP_ERRORS } from '../../src/backup/integrity';
import {
  type ArchiveIdentity,
  fetchManifest,
  isManifestOf,
  MAX_MANIFEST_BYTES,
  MAX_WRITTEN_MANIFEST_BYTES,
  writeManifest as write,
} from '../../src/backup/manifest';
import type { BackupManifest, KVBackupResult } from '../../src/backup/types';

/**
 * Clear all objects from the BACKUP_BUCKET
 */
async function clearBackupBucket(): Promise<void> {
  const objects = await env.BACKUP_BUCKET.list();
  for (const obj of objects.objects) {
    await env.BACKUP_BUCKET.delete(obj.key);
  }
}

const writeManifest = (bucket: R2Bucket, date: string, kv: KVBackupResult) =>
  write(bucket, date, kv, { ...kv, date, routeCount: 150, records: 150 });

describe('writeManifest', () => {
  const kvResult: KVBackupResult = {
    domains: ['links.example.com', 'example.com'],
    totalRoutes: 150,
    file: 'daily/20260219/kv-routes.ndjson.gz',
    skippedNotJson: 0,
    skippedOverLineLimit: 0,
    skippedOverLineLimitKeys: [],
    skippedLargeNumber: 0,
    sha256: 'a'.repeat(64),
    isEarly: false,
    runId: 'run-a',
  };

  beforeEach(async () => {
    await clearBackupBucket();
  });

  it('writes a manifest JSON file to R2', async () => {
    const manifest = await writeManifest(env.BACKUP_BUCKET, '20260219', kvResult);

    // Verify the manifest was returned
    expect(manifest).toBeDefined();
    expect(manifest.version).toBe('2.0.0');
    expect(manifest.date).toBe('20260219');

    // Verify the R2 object exists
    const obj = await env.BACKUP_BUCKET.head('daily/20260219/manifest.json');
    expect(obj).not.toBeNull();
    expect(obj!.size).toBeGreaterThan(0);
  });

  it('returns manifest with correct structure', async () => {
    const manifest = await writeManifest(env.BACKUP_BUCKET, '20260219', kvResult);

    expect(manifest.version).toBe('2.0.0');
    expect(manifest.timestamp).toBeTypeOf('number');
    expect(manifest.timestamp).toBeGreaterThan(0);
    expect(manifest.date).toBe('20260219');

    // KV section
    expect(manifest.kv.domains).toEqual(['links.example.com', 'example.com']);
    expect(manifest.kv.totalRoutes).toBe(150);
    expect(manifest.kv.file).toBe('daily/20260219/kv-routes.ndjson.gz');
  });

  it('stores manifest content that can be read back as JSON', async () => {
    await writeManifest(env.BACKUP_BUCKET, '20260219', kvResult);

    // Read the manifest back from R2
    const obj = await env.BACKUP_BUCKET.get('daily/20260219/manifest.json');
    expect(obj).not.toBeNull();

    const stored = await obj!.json<BackupManifest>();
    expect(stored.version).toBe('2.0.0');
    expect(stored.date).toBe('20260219');
    expect(stored.kv.totalRoutes).toBe(150);
  });

  it('writes R2 object with correct custom metadata', async () => {
    await writeManifest(env.BACKUP_BUCKET, '20260219', kvResult);

    const obj = await env.BACKUP_BUCKET.head('daily/20260219/manifest.json');
    expect(obj).not.toBeNull();
    expect(obj!.customMetadata).toEqual({
      date: '20260219',
      type: 'manifest',
    });
  });

  it('uses the correct R2 key path format', async () => {
    const date = '20260115';
    await writeManifest(env.BACKUP_BUCKET, date, {
      ...kvResult,
      file: `daily/${date}/kv-routes.ndjson.gz`,
    });

    const key = `daily/${date}/manifest.json`;
    const obj = await env.BACKUP_BUCKET.head(key);
    expect(obj).not.toBeNull();
  });
});

describe('the size of a manifest (v1.62.0)', () => {
  const DATE = '20260219';
  const kv = {
    domains: [],
    totalRoutes: 1,
    file: `daily/${DATE}/kv-routes.ndjson.gz`,
    skippedOverLineLimit: 60,
  };
  // JSON writes each of these characters with six
  const keys = Array.from({ length: 50 }, (_, i) => `${i}`.padEnd(512, '\u0001'));
  const stored = async () => env.BACKUP_BUCKET.get(`daily/${DATE}/manifest.json`);
  beforeEach(clearBackupBucket);

  it('cuts the keys it names until it is under 64 KiB, and keeps the full count', async () => {
    const full = { ...kv, skippedOverLineLimitKeys: keys };
    const manifest = await write(env.BACKUP_BUCKET, DATE, full, {});
    const object = await stored();
    expect(object?.size).toBeLessThan(MAX_WRITTEN_MANIFEST_BYTES);
    expect(object?.size).toBeGreaterThan(MAX_WRITTEN_MANIFEST_BYTES - 6 * 512 - 100);
    expect(await object?.json()).toEqual(manifest);
    expect(manifest.kv.skippedOverLineLimit).toBe(60);
    const named = manifest.kv.skippedOverLineLimitKeys ?? [];
    expect(named).toEqual(keys.slice(0, named.length));
    // One that fits is left whole
    await clearBackupBucket();
    const few = { ...kv, skippedOverLineLimitKeys: keys.slice(0, 5) };
    expect((await write(env.BACKUP_BUCKET, DATE, few, {})).kv).toEqual(few);
  });

  it('writes none that the health check could not read back', async () => {
    const domains = [' '.repeat(MAX_WRITTEN_MANIFEST_BYTES)];
    for (const wrong of [{ domains }, { runId: 'x'.repeat(65) }, { file: 'another' }]) {
      await expect(write(env.BACKUP_BUCKET, DATE, { ...kv, ...wrong }, {})).rejects.toThrow(
        BACKUP_ERRORS.storedArchive,
      );
      expect(await stored()).toBeNull();
    }
  });

  it('reads one that an earlier version wrote with all of them, and none over 256 KiB', async () => {
    const text = JSON.stringify(
      { version: '2.0.0', timestamp: 1, date: DATE, kv: { ...kv, skippedOverLineLimitKeys: keys } },
      null,
      2,
    );
    expect(text.length).toBeGreaterThan(2 * MAX_WRITTEN_MANIFEST_BYTES);
    const key = `daily/${DATE}/manifest.json`;
    for (const [size, status] of [
      [text.length, 'valid'],
      [MAX_MANIFEST_BYTES, 'valid'],
      [MAX_MANIFEST_BYTES + 1, 'missing-or-invalid'],
    ] as const) {
      await env.BACKUP_BUCKET.put(key, text.padEnd(size));
      expect([size, (await fetchManifest(env.BACKUP_BUCKET, DATE)).read.status]).toEqual([
        size,
        status,
      ]);
    }
  });
});

describe('isManifestOf (v1.62.0)', () => {
  const DATE = '20261231';
  /** What a run of v1.62.0 names in the manifest and in the archive. */
  const kv = {
    domains: [],
    totalRoutes: 2,
    file: 'f',
    skippedNotJson: 0,
    skippedOverLineLimit: 0,
    skippedLargeNumber: 0,
    runId: 'run-a',
    sha256: 'a',
  };
  const archive: ArchiveIdentity = {
    date: DATE,
    routeCount: 2,
    skippedNotJson: 0,
    skippedOverLineLimit: 0,
    skippedLargeNumber: 0,
    runId: 'run-a',
    sha256: 'a',
    records: 2,
  };
  const fits = (manifest: object, other: ArchiveIdentity) =>
    isManifestOf({ date: DATE, kv: { ...kv, ...manifest } }, { ...archive, ...other });
  /** What a version before it left out. */
  const OLD = { skippedLargeNumber: undefined };

  it.each([
    ['of today', {}],
    ['of an earlier version', OLD],
  ])('takes files %s that name the same', (_what, old) => {
    expect(fits(old, old)).toBe(true);
    expect(fits(old, { ...old, date: DATE })).toBe(true);
    // Nobody counted: the count it names is what there is
    expect(fits(old, { ...old, records: undefined })).toBe(true);
  });

  it.each([
    ['of today', {}],
    ['of an earlier version', OLD],
  ])('refuses any difference in files %s', (_what, old) => {
    for (const other of [
      { routeCount: 3 },
      { skippedNotJson: 1 },
      { skippedOverLineLimit: 1 },
      { runId: 'run-b' },
      { sha256: 'b' },
      { records: 3 },
      { date: '20261230' },
    ]) {
      expect([other, fits(old, { ...old, ...other })]).toEqual([other, false]);
    }
    expect(fits({}, { skippedLargeNumber: 1 })).toBe(false);
  });

  it('takes what one leaves out only when neither file is of today', () => {
    for (const name of [
      'date',
      'routeCount',
      'skippedNotJson',
      'skippedOverLineLimit',
      'runId',
      'sha256',
    ] as const) {
      const without = { [name]: undefined };
      expect([name, fits({}, without)]).toEqual([name, false]);
      expect([name, fits(OLD, { ...OLD, ...without })]).toEqual([name, true]);
      if (name === 'date' || name === 'routeCount') continue;
      expect([name, fits(without, {})]).toEqual([name, false]);
      expect([name, fits({ ...OLD, ...without }, OLD)]).toEqual([name, true]);
    }
    // One of the two is of today: the other must be too
    expect(fits(OLD, {})).toBe(false);
    expect(fits({}, OLD)).toBe(false);
  });
});
