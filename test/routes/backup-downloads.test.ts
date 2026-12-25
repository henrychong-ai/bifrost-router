/**
 * A backup read through the Storage API (the Storage page, a script or an MCP tool)
 * leaves an `r2_download` audit row that names who read it, and no row in the visitors'
 * tables. Through the real Worker.
 */
import { env } from 'cloudflare:test';
import { ALL_R2_BUCKETS } from '@bifrost/shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import { ALL_BUCKET_BINDINGS, type Bindings } from '../../src/types';
import {
  createAuditLogsTable,
  createFileDownloadsTable,
  createSettlingExecutionContext,
} from '../helpers';

const BACKUPS = 'bifrost-backups';
const KEY = 'daily/20261225/manifest.json';
const BODY = '0123456789';

async function read(
  bucket: string,
  headers: Record<string, string> = {},
  { method = 'GET', key = KEY, bindings = {} as Partial<Bindings> } = {},
) {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://bifrost.example.com/api/storage/${bucket}/objects/${key}`, {
      method,
      headers: {
        'X-Admin-Key': 'test-api-key-12345',
        'CF-Connecting-IP': '203.0.113.7',
        ...headers,
      },
    }),
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com', ...bindings },
    ctx,
  );
  const body = await response.text();
  await settled();
  return { status: response.status, body };
}

const auditRows = async () =>
  (
    await env.DB.prepare(
      'SELECT domain, action, path, actor_login, actor_name, ip_address, details FROM audit_logs ORDER BY id',
    ).all<Record<string, string | null>>()
  ).results.map(row => ({ ...row, details: JSON.parse(row['details'] ?? 'null') as unknown }));

beforeAll(async () => {
  await createAuditLogsTable();
  await createFileDownloadsTable();
});

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM audit_logs').run();
  await env.DB.prepare('DELETE FROM file_downloads').run();
  await env.BACKUP_BUCKET?.put(KEY, BODY);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a backup read through the Storage API', () => {
  it('names who read it, the file and the address, and counts no visitor', async () => {
    const person = {
      'Tailscale-User-Login': 'reader@example.com',
      'Tailscale-User-Name': 'Reader Name',
    };
    expect(await read(BACKUPS, person)).toEqual({ status: 200, body: BODY });
    expect(await auditRows()).toEqual([
      {
        domain: 'storage',
        action: 'r2_download',
        path: `${BACKUPS}/${KEY}`,
        actor_login: 'reader@example.com',
        actor_name: 'Reader Name',
        ip_address: '203.0.113.7',
        details: { bucket: BACKUPS, key: KEY, size: BODY.length },
      },
    ]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM file_downloads').first('n')).toBe(0);
  });

  it('is recorded whatever the browser name, with the range that was sent', async () => {
    const monitor = { 'User-Agent': 'Cloudflare-Healthchecks/1.0' };
    expect(await read(BACKUPS, { ...monitor, Range: 'bytes=2-4' })).toEqual({
      status: 206,
      body: '234',
    });
    expect(await auditRows()).toMatchObject([
      {
        actor_login: 'api-key',
        details: { bucket: BACKUPS, key: KEY, size: BODY.length, range: '2-4' },
      },
    ]);
  });

  it('leaves no row where no byte is sent', async () => {
    expect((await read(BACKUPS, {}, { method: 'HEAD' })).status).toBe(200);
    expect((await read(BACKUPS, { Range: 'bytes=99-' })).status).toBe(416);
    expect((await read(BACKUPS, {}, { key: 'daily/none.json' })).status).toBe(404);
    expect((await read(BACKUPS, { 'X-Admin-Key': 'wrong' })).status).toBe(401);
    expect(await auditRows()).toEqual([]);
  });

  it('is sent all the same when the row cannot be written', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const DB = {
      prepare: () => {
        throw new Error('D1 is down');
      },
    } as unknown as D1Database;
    expect(await read(BACKUPS, {}, { bindings: { DB } })).toEqual({ status: 200, body: BODY });
    expect(errors.mock.calls.flat().join('\n')).toContain('Failed to record audit log');
    expect(errors.mock.calls.flat().join('\n')).not.toContain(KEY);
  });

  it('is sent whole while the row is still being written', async () => {
    let insert: (() => void) | undefined;
    const pending = new Promise<D1Result>(resolve => {
      insert = () => resolve({ success: true, results: [], meta: {} } as unknown as D1Result);
    });
    const statement = { bind: () => statement, run: () => pending, all: () => pending };
    const DB = { prepare: () => statement } as unknown as D1Database;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { ctx, settled } = createSettlingExecutionContext();
    const response = await worker.fetch(
      new Request(`https://bifrost.example.com/api/storage/${BACKUPS}/objects/${KEY}`, {
        headers: { 'X-Admin-Key': 'test-api-key-12345' },
      }),
      { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com', DB },
      ctx,
    );
    expect(await response.text()).toBe(BODY);
    const written = settled().then(() => 'written');
    expect(await Promise.race([written, scheduler.wait(5)])).toBeUndefined();
    insert?.();
    expect(await written).toBe('written');
  });

  // The test pool binds some of the buckets only, so one local bucket stands in for all
  const everyBucket = Object.fromEntries(
    Object.values(ALL_BUCKET_BINDINGS).map(binding => [binding, env.BACKUP_BUCKET]),
  ) as Partial<Bindings>;

  it.each(ALL_R2_BUCKETS)('%s: a row for the backups only', async bucket => {
    expect(await read(bucket, {}, { bindings: everyBucket })).toEqual({ status: 200, body: BODY });
    expect(await auditRows()).toMatchObject(
      bucket === BACKUPS ? [{ path: `${BACKUPS}/${KEY}` }] : [],
    );
  });
});
