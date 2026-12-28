import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gzipCompress } from '../../src/backup/compress';
import { dueAt } from '../../src/backup/days';
import { checkBackupHealth } from '../../src/backup/health';
import { ArchiveExistsError, backupKV } from '../../src/backup/kv';
import { handleScheduled } from '../../src/backup/scheduled';
import type { BackupManifest } from '../../src/backup/types';
import { kvVerifiedArchiveStore } from '../../src/backup/verified-archive';
import type { Bindings } from '../../src/types';

/**
 * Clear all objects from the BACKUP_BUCKET
 */
async function clearBackupBucket(): Promise<void> {
  const objects = await env.BACKUP_BUCKET.list();
  for (const obj of objects.objects) {
    await env.BACKUP_BUCKET.delete(obj.key);
  }
}

/**
 * The bucket dates what is stored by the real clock, not by the frozen one here, so health
 * must not ask whether a backup came late.
 */
const HEALTH = { minExpectedRoutes: 0, dailyBackupScheduled: false };

/** Store a manifest for `date` as v1.61.0 did: beside an archive of any kind. */
async function putManifest(date: string, totalRoutes: number): Promise<void> {
  const file = `daily/${date}/kv-routes.ndjson.gz`;
  const kv = { domains: [], totalRoutes, file, skippedNotJson: 0 };
  await env.BACKUP_BUCKET.put(
    `daily/${date}/manifest.json`,
    JSON.stringify({ version: '2.0.0', timestamp: Date.now(), date, kv }),
  );
}

/**
 * Clear all keys from the ROUTES KV namespace
 */
async function clearKV(): Promise<void> {
  let cursor: string | undefined;
  do {
    const result = await env.ROUTES.list(cursor === undefined ? {} : { cursor });
    for (const key of result.keys) {
      await env.ROUTES.delete(key.name);
    }
    cursor = result.list_complete ? undefined : result.cursor;
  } while (cursor);
}

interface RecordedCall {
  op: string;
  name: string;
  options?: R2PutOptions;
}

/**
 * The real bucket, recording every put/get/delete (with put options); `failPut`
 * makes R2 refuse chosen puts.
 */
function recordingBucket(calls: RecordedCall[], failPut?: (key: string) => boolean): R2Bucket {
  return new Proxy(env.BACKUP_BUCKET, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== 'function') return value;
      if (property === 'put' || property === 'get' || property === 'delete') {
        return async (key: string, ...rest: unknown[]) => {
          const name = key.split('/').pop() ?? key;
          calls.push({
            op: String(property),
            name,
            ...(property === 'put' && { options: rest[1] as R2PutOptions }),
          });
          if (property === 'put' && failPut?.(key)) throw new Error('R2 refused the put');
          return (value as (...args: unknown[]) => Promise<unknown>).call(target, key, ...rest);
        };
      }
      return value.bind(target);
    },
  });
}

/** Today's backup date (UTC), as handleScheduled names it. */
function todayDate(): string {
  return new Date().toISOString().slice(0, 10).replaceAll('-', '');
}

/** Every key in the backup bucket, sorted. */
async function bucketKeys(): Promise<string[]> {
  return (await env.BACKUP_BUCKET.list()).objects.map(o => o.key).toSorted();
}

/** Lowercase hex of `bytes`. */
function hex(bytes: Uint8Array): string {
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Lowercase hex SHA-256 of `bytes`. */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

/** An object's bytes, or null when it does not exist. */
async function readBytes(key: string): Promise<Uint8Array | null> {
  const object = await env.BACKUP_BUCKET.get(key);
  return object ? new Uint8Array(await object.arrayBuffer()) : null;
}

describe('handleScheduled', () => {
  beforeEach(async () => {
    await clearKV();
    await clearBackupBucket();
    // Freeze the date (only Date: timers and I/O run as normal), so a run that
    // straddles UTC midnight cannot name a different day than todayDate()
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(dueAt('20261005') + 30_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    // The console spies some cases install
    vi.restoreAllMocks();
  });

  it('completes a full backup cycle successfully', async () => {
    // Seed KV routes
    await env.ROUTES.put(
      'links.example.com:/github',
      JSON.stringify({ path: '/github', type: 'redirect', target: 'https://github.com' }),
    );

    const result = await handleScheduled(env as unknown as Bindings);

    expect(result.success).toBe(true);
    expect(result.manifest).toBeDefined();
    expect(result.duration).toBeGreaterThanOrEqual(0);

    // Verify manifest content
    const manifest = result.manifest!;
    expect(manifest.kv.totalRoutes).toBe(1);
    expect(manifest.kv.domains).toContain('links.example.com');
    // The frozen clock names the day
    expect(manifest.date).toBe('20261005');
    expect(todayDate()).toBe('20261005');
  });

  it('writes a manifest file to R2 after backup', async () => {
    const result = await handleScheduled(env as unknown as Bindings);
    expect(result.success).toBe(true);

    // Get today's date to find the manifest
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const day = String(now.getUTCDate()).padStart(2, '0');
    const date = `${year}${month}${day}`;

    const manifestObj = await env.BACKUP_BUCKET.get(`daily/${date}/manifest.json`);
    expect(manifestObj).not.toBeNull();

    const manifest = await manifestObj!.json<BackupManifest>();
    expect(manifest.version).toBe('2.0.0');
    expect(manifest.date).toBe(date);
  });

  it('writes KV backup file to R2', async () => {
    await env.ROUTES.put(
      'links.example.com:/test',
      JSON.stringify({ path: '/test', type: 'redirect', target: 'https://example.com' }),
    );

    const result = await handleScheduled(env as unknown as Bindings);
    expect(result.success).toBe(true);

    const manifest = result.manifest!;

    // Verify KV backup file exists
    const kvObj = await env.BACKUP_BUCKET.head(manifest.kv.file);
    expect(kvObj).not.toBeNull();
  });

  // v1.38.0: a value that is not JSON no longer fails every nightly backup
  it('backs up the readable records past a value that is not JSON, counted in the manifest', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await env.ROUTES.put(
      'links.example.com:/github',
      JSON.stringify({ path: '/github', type: 'redirect', target: 'https://github.com' }),
    );
    await env.ROUTES.put('links.example.com:/broken', 'not json at all');

    const result = await handleScheduled(env as unknown as Bindings);
    expect(result.success).toBe(true);
    expect(result.manifest?.kv).toMatchObject({ totalRoutes: 1, skippedNotJson: 1 });
    const stored = await env.BACKUP_BUCKET.get(`daily/${result.manifest?.date}/manifest.json`);
    expect(await stored?.json()).toMatchObject({ kv: { totalRoutes: 1, skippedNotJson: 1 } });
  });

  it('succeeds with empty KV', async () => {
    const result = await handleScheduled(env as unknown as Bindings);

    expect(result.success).toBe(true);
    expect(result.manifest).toBeDefined();
    expect(result.manifest!.kv.totalRoutes).toBe(0);
  });

  it('returns error when BACKUP_BUCKET is not configured', async () => {
    // Create an env without BACKUP_BUCKET
    const envWithout = {
      ...env,
      BACKUP_BUCKET: undefined,
    } as unknown as Bindings;

    const result = await handleScheduled(envWithout);

    expect(result.success).toBe(false);
    expect(result.error).toBe('BACKUP_BUCKET not configured');
  });

  it('verifies in memory, then writes the archive once with sha256 and routeCount, then the manifest', async () => {
    await env.ROUTES.put(
      'qr:example.com:verified',
      JSON.stringify({ id: 'verified', type: 'text', payload: { text: 'x' } }),
    );
    const calls: RecordedCall[] = [];
    const result = await handleScheduled({
      ...env,
      BACKUP_BUCKET: recordingBucket(calls),
    } as unknown as Bindings);

    expect(result.success).toBe(true);
    expect(calls.map(c => `${c.op} ${c.name}`)).toEqual([
      'put kv-routes.ndjson.gz',
      'put manifest.json',
    ]);
    const archiveKey = `daily/${todayDate()}/kv-routes.ndjson.gz`;
    const stored = await readBytes(archiveKey);
    // The raw digest is handed to R2, which checks the body against it
    const sent = calls[0]?.options?.sha256;
    expect(sent).toBeInstanceOf(ArrayBuffer);
    expect(hex(new Uint8Array(sent as ArrayBuffer))).toBe(await sha256Hex(stored!));
    const checksum = (await env.BACKUP_BUCKET.head(archiveKey))?.checksums.sha256;
    expect(checksum && hex(new Uint8Array(checksum))).toBe(await sha256Hex(stored!));
    // v1.40.0: what the run skipped, and its run id, travel with the archive
    expect(calls[0]?.options?.customMetadata).toEqual({
      date: todayDate(),
      type: 'kv-routes',
      dueAt: String(dueAt('20261005')),
      routeCount: '1',
      runId: expect.any(String),
      skippedNotJson: '0',
      skippedOverLineLimit: '0',
      skippedLargeNumber: '0',
    });
    // v1.62.0: both are stored only under a name that is free
    expect(calls.map(c => new Headers(c.options?.onlyIf as Headers).get('If-None-Match'))).toEqual([
      '*',
      '*',
    ]);
    expect(result.manifest?.kv.sha256).toBe(await sha256Hex(stored!));
    expect((await env.BACKUP_BUCKET.head(archiveKey))?.customMetadata?.['routeCount']).toBe('1');
    expect(await bucketKeys()).toEqual([archiveKey, `daily/${todayDate()}/manifest.json`]);
  });

  // v1.40.0 review round 2: the whole store past the cap still FAILS the run
  it('writes nothing to R2 when the verification in memory fails', async () => {
    await env.ROUTES.put('links.example.com:/a', '{"a":1}');
    // Compression that loses the records: only reading them back can tell
    const Real = CompressionStream;
    class Losing extends TransformStream<Uint8Array, Uint8Array> {
      constructor() {
        const gzip = new Real('gzip');
        const writer = gzip.writable.getWriter();
        super({
          transform: () => {},
          flush: async controller => {
            void writer.close();
            for await (const chunk of gzip.readable) controller.enqueue(chunk);
          },
        });
      }
    }
    vi.stubGlobal('CompressionStream', Losing);
    const calls: RecordedCall[] = [];
    const result = await handleScheduled({
      ...env,
      BACKUP_BUCKET: recordingBucket(calls),
    } as unknown as Bindings);
    vi.unstubAllGlobals();
    expect(result).toMatchObject({ success: false, error: 'Backup record count does not match' });
    expect(calls).toEqual([]);
    expect(await bucketKeys()).toEqual([]);
  });

  it('writes nothing to R2 when the records pass the size limit', async () => {
    // Records that together take the serialised records past the 16 MiB cap,
    // each under the 1 MiB record line limit
    for (let i = 0; i < 17; i += 1) {
      await env.ROUTES.put(`links.example.com:/huge${i}`, JSON.stringify('a'.repeat(1_000_000)));
    }
    const calls: RecordedCall[] = [];
    const result = await handleScheduled({
      ...env,
      BACKUP_BUCKET: recordingBucket(calls),
    } as unknown as Bindings);

    expect(result.success).toBe(false);
    // Stopped while reading KV, before any gzip or verification
    expect(result.error).toBe('Backup exceeds the size limit (MAX_BACKUP_BYTES)');
    expect(calls).toEqual([]);
    expect(await bucketKeys()).toEqual([]);
  });

  // v1.40.0: the counts travel in the archive's own metadata. v1.62.0: a run whose manifest
  // write failed is completed from them, without reading KV again
  it('reports a skipped record even when the manifest write failed, and after it was made up for', async () => {
    // One record over the 1 MiB line limit
    await env.ROUTES.put(
      'links.example.com:/huge',
      JSON.stringify({ target: `https://example.com/${'a'.repeat(1_100_000)}` }),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = await handleScheduled({
      ...env,
      BACKUP_BUCKET: recordingBucket([], key => key.endsWith('manifest.json')),
    } as unknown as Bindings);
    expect(first.success).toBe(false);
    const leftOut = {
      severity: 'critical',
      message: '1 stored record over the record line limit (MAX_RECORD_LINE_BYTES) not backed up',
    };
    const before = await checkBackupHealth(env.BACKUP_BUCKET, HEALTH);
    expect(before.issues).toContainEqual(leftOut);

    // The record is gone by then: what the archive lacks stays the same
    await env.ROUTES.delete('links.example.com:/huge');
    expect(await handleScheduled(env as unknown as Bindings)).toMatchObject({
      success: true,
      manifest: { kv: { totalRoutes: 0, skippedOverLineLimit: 1 } },
    });
    const health = await checkBackupHealth(env.BACKUP_BUCKET, HEALTH);
    expect(health.issues).toEqual([leftOut]);
    // Which one it was is in the log of the first run only
    expect(health.lastBackup?.skipped).toMatchObject({ source: 'archive', overLineLimit: 1 });
    expect(health.lastBackup?.skipped?.overLineLimitKeys).toBeUndefined();
  });

  it('names the skipped keys when the manifest is the same run’s', async () => {
    await env.ROUTES.put(
      'links.example.com:/huge',
      JSON.stringify({ target: `https://example.com/${'a'.repeat(1_100_000)}` }),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await handleScheduled(env as unknown as Bindings)).success).toBe(true);
    const health = await checkBackupHealth(env.BACKUP_BUCKET, HEALTH);
    expect(health.lastBackup?.skipped?.overLineLimitKeys).toEqual(['links.example.com:/huge']);
  });

  // v1.40.0: an archive is verified once, while its ETag holds. v1.62.0: the result is kept
  // in KV, so that every isolate has it
  it('verifies an unchanged archive once, and again once it changes', async () => {
    await env.ROUTES.put(
      'links.example.com:/a',
      JSON.stringify({ path: '/a', type: 'redirect', target: 'https://example.com/a' }),
    );
    expect((await handleScheduled(env as unknown as Bindings)).success).toBe(true);
    const archiveGets: { conditional: boolean; body: boolean }[] = [];
    const bucket = new Proxy(env.BACKUP_BUCKET, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== 'function') return value;
        if (property === 'get') {
          return async (key: string, options?: R2GetOptions) => {
            const object = await target.get(key, options);
            if (key.endsWith('.ndjson.gz')) {
              archiveGets.push({
                conditional: options?.onlyIf !== undefined,
                body: object !== null && 'body' in object,
              });
            }
            return object;
          };
        }
        return value.bind(target);
      },
    });

    const look = () =>
      checkBackupHealth(bucket, HEALTH, { verified: kvVerifiedArchiveStore(env.ROUTES) });
    const first = await look();
    const second = await look();
    expect(first.status).toBe('healthy');
    expect(second).toMatchObject({
      status: 'healthy',
      lastBackup: { archive: first.lastBackup?.archive, files: first.lastBackup?.files },
      checks: { contentVerified: true },
    });
    // The second read came back without a body: nothing was streamed
    expect(archiveGets).toEqual([
      { conditional: false, body: true },
      { conditional: true, body: false },
    ]);

    // A changed archive (corrupt here) has a new ETag and is verified again
    const date = todayDate();
    await env.BACKUP_BUCKET.put(`daily/${date}/kv-routes.ndjson.gz`, 'not gzip', {
      customMetadata: { date, type: 'kv-routes', routeCount: '1' },
    });
    const third = await look();
    expect(archiveGets.at(-1)).toEqual({ conditional: true, body: true });
    expect(third.status).toBe('critical');
    expect(third.issues).toContainEqual({
      severity: 'critical',
      message: 'Backup content verification failed',
    });
  });

  it('tries a refused archive write twice, stores nothing, and logs the step', async () => {
    const calls: RecordedCall[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await handleScheduled({
      ...env,
      BACKUP_BUCKET: recordingBucket(calls, key => key.endsWith('kv-routes.ndjson.gz')),
    } as unknown as Bindings);

    expect(result.success).toBe(false);
    // v1.37.1: the result is fixed text; the platform error is logged once,
    // by its class only (v1.39.0)
    expect(result.error).toBe('Storage or platform error');
    expect(errorLog.mock.calls).toEqual([['[Backup] Platform error at step archive: Error']]);
    expect(calls.map(c => `${c.op} ${c.name}`)).toEqual([
      'put kv-routes.ndjson.gz',
      'put kv-routes.ndjson.gz',
    ]);
    expect(await bucketKeys()).toEqual([]);
  });

  // v1.62.0: a repeated run used to replace the archive and the manifest
  it('leaves the first archive and manifest of a day byte-identical when it runs again', async () => {
    const date = todayDate();
    const files = [`daily/${date}/kv-routes.ndjson.gz`, `daily/${date}/manifest.json`];
    await env.ROUTES.put('links.example.com:/first', '{"target":"https://example.com/1"}');
    const first = await handleScheduled(env as unknown as Bindings);
    expect(first.success).toBe(true);
    const before = await Promise.all(files.map(readBytes));

    await env.ROUTES.put('links.example.com:/second', '{"target":"https://example.com/2"}');
    const calls: RecordedCall[] = [];
    const again = await handleScheduled({
      ...env,
      BACKUP_BUCKET: recordingBucket(calls),
    } as unknown as Bindings);
    expect(again).toMatchObject({ success: true, manifest: first.manifest });
    expect(calls.filter(({ op }) => op !== 'get')).toEqual([]);
    expect(await Promise.all(files.map(readBytes))).toEqual(before);
    // Nor does R2 let a run through that did not look first
    await expect(backupKV(env.ROUTES, env.BACKUP_BUCKET, date)).rejects.toThrow(ArchiveExistsError);
    expect(await Promise.all(files.map(readBytes))).toEqual(before);
    expect(await bucketKeys()).toEqual(files);
    expect(await checkBackupHealth(env.BACKUP_BUCKET, HEALTH)).toMatchObject({
      status: 'healthy',
      issues: [],
    });
  });

  // v1.40.0 review: an empty manifest object is not JSON, so it reads as
  // missing or invalid without a separate size check
  it('reports an empty manifest object as missing and invalid', async () => {
    expect((await handleScheduled(env as unknown as Bindings)).success).toBe(true);
    const date = todayDate();
    await env.BACKUP_BUCKET.put(`daily/${date}/manifest.json`, '');
    const health = await checkBackupHealth(env.BACKUP_BUCKET, HEALTH);
    expect(health.checks.manifestValid).toBe(false);
    expect(health.issues).toContainEqual({
      severity: 'critical',
      message: 'Backup manifest is missing or invalid',
    });
    expect(health.issues).toContainEqual({
      severity: 'critical',
      message: `Missing backup files: daily/${date}/manifest.json`,
    });
  });

  it('verifies a legacy archive without routeCount metadata against its manifest', async () => {
    const date = todayDate();
    await env.BACKUP_BUCKET.put(
      `daily/${date}/kv-routes.ndjson.gz`,
      await gzipCompress('{"key":"a","value":1}\n{"key":"b","value":2}'),
    );
    await putManifest(date, 2);
    const health = await checkBackupHealth(env.BACKUP_BUCKET, HEALTH);
    expect(health.status).toBe('healthy');
    expect(health.lastBackup?.archive?.records).toBe(2);
  });

  it.each([
    [
      'a count that differs from its routeCount',
      '{"key":"a","value":1}',
      '2',
      'Backup record count does not match',
    ],
    [
      'a duplicate key',
      '{"key":"a","value":1}\n{"key":"a","value":2}',
      '2',
      'Backup contains a duplicate key',
    ],
  ])(
    'reports %s as critical, with its fixed message',
    async (_label, text, routeCount, message) => {
      const date = todayDate();
      await env.BACKUP_BUCKET.put(`daily/${date}/kv-routes.ndjson.gz`, await gzipCompress(text), {
        customMetadata: { date, type: 'kv-routes', routeCount },
      });
      await putManifest(date, 2);
      const health = await checkBackupHealth(env.BACKUP_BUCKET, HEALTH);
      expect(health.status).toBe('critical');
      expect(health.issues).toContainEqual({ severity: 'critical', message });
      expect(health.lastBackup?.archive).toBeNull();
    },
  );

  it('reports correct duration', async () => {
    const result = await handleScheduled(env as unknown as Bindings);

    expect(result.success).toBe(true);
    expect(result.duration).toBeTypeOf('number');
    expect(result.duration).toBeGreaterThanOrEqual(0);
  });
});
