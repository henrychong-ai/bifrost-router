/**
 * The cache purge that follows a storage write leaves one audit row of its own, with what
 * came of it, and changes nothing about the write.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOUDFLARE_ZONE_IDS, R2_BUCKET_CUSTOM_DOMAINS } from '../../src/types';
import {
  clearAllRoutes,
  clearR2,
  createAuditLogsTable,
  createFileCommentsTable,
  seedRoute,
} from '../helpers';
import { call, files, putJson, replace } from './storage-harness';

const TOKEN = { CLOUDFLARE_API_TOKEN: 'test-cloudflare-api-token' };
interface Row {
  action: string;
  path: string;
  actor_login: string;
  details: Record<string, unknown>;
}
const rows = async (): Promise<Row[]> => {
  const { results } = await env.DB.prepare(
    'SELECT action, path, actor_login, details FROM audit_logs ORDER BY id',
  ).all<Omit<Row, 'details'> & { details: string }>();
  return results.map(row => ({ ...row, details: JSON.parse(row.details) }));
};
const purges = async () => (await rows()).filter(({ action }) => action === 'r2_cache_purge');
/** Cloudflare's answer to each batch of addresses. */
let answer: (addresses: string[]) => Promise<Response>;
const done = async () => Response.json({ success: true });

beforeEach(async () => {
  await clearAllRoutes();
  await clearR2();
  await createAuditLogsTable();
  await createFileCommentsTable();
  await env.DB.prepare('DELETE FROM audit_logs').run();
  CLOUDFLARE_ZONE_IDS['example.com'] = 'test-zone-id';
  R2_BUCKET_CUSTOM_DOMAINS['files'] = ['files.example.com'];
  R2_BUCKET_CUSTOM_DOMAINS['assets'] = ['assets.example.com'];
  answer = done;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_input, init) =>
      answer((JSON.parse(String(init?.body)) as { files: string[] }).files),
    ),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await files.put('a.txt', 'first');
});
afterEach(() => {
  delete CLOUDFLARE_ZONE_IDS['example.com'];
  delete R2_BUCKET_CUSTOM_DOMAINS['files'];
  delete R2_BUCKET_CUSTOM_DOMAINS['assets'];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const rename = putJson({ oldKey: 'a.txt', newKey: 'b.txt' });
const move = putJson({ key: 'a.txt', destinationBucket: 'assets' });
const post = (init: RequestInit): RequestInit => ({ ...init, method: 'POST' });

describe('the purge after a storage write', () => {
  it('a rename: one row for both places, counts only', async () => {
    await seedRoute(
      { path: '/planted-route', type: 'r2', target: 'a.txt', bucket: 'files' },
      'links.example.com',
    );
    expect((await call('rename', post(rename), TOKEN)).status).toBe(200);
    const [row, ...more] = await purges();
    expect(more).toEqual([]);
    expect(row).toMatchObject({ path: 'files/b.txt', actor_login: 'api-key' });
    expect(row?.details).toEqual({ automatic: true, purged: 3, failed: 0, skipped: 0 });
  });

  it.each<[string, string, RequestInit, string, number]>([
    ['delete', 'objects/a.txt', { method: 'DELETE' }, 'r2_delete', 1],
    ['replacement', 'upload', replace('a.txt', 'second'), 'r2_replace', 1],
    [
      'change of its settings',
      'metadata/a.txt',
      putJson({ cacheControl: 'no-cache' }),
      'r2_metadata_update',
      1,
    ],
    ['rename', 'rename', post(rename), 'r2_rename', 2],
    ['move', 'move', post(move), 'r2_move', 2],
  ])(
    'a %s: one row at its own path, and a purge without an answer changes nothing',
    async (_name, path, init, action, failed) => {
      answer = () => Promise.reject(new TypeError('fetch failed: https://files.example.com/x'));
      expect((await call(path, init, TOKEN)).status).toBeLessThan(300);
      const all = await rows();
      expect(all.map(row => row.action).toSorted()).toEqual([action, 'r2_cache_purge'].toSorted());
      const [row] = await purges();
      expect(row?.path).toBe(all.find(each => each.action === action)?.path);
      expect(row?.details).toEqual({ automatic: true, purged: 0, failed, skipped: 0 });
    },
  );

  it('a link on a domain without a zone id is skipped, and counted', async () => {
    const link = { path: '/planted-route', type: 'r2', target: 'a.txt' } as const;
    await seedRoute(link, 'secondary.example.net');
    expect((await call('objects/a.txt', { method: 'DELETE' }, TOKEN)).status).toBe(200);
    expect((await purges())[0]?.details).toMatchObject({ purged: 1, failed: 0, skipped: 1 });
  });

  it('says when the links could not be listed', async () => {
    vi.spyOn(env.ROUTES, 'list').mockRejectedValue(new Error('KV down'));
    const settings = putJson({ cacheControl: 'no-cache' });
    expect((await call('metadata/a.txt', settings, TOKEN)).status).toBe(200);
    expect((await purges())[0]?.details).toEqual({
      automatic: true,
      purged: 1,
      failed: 0,
      skipped: 0,
      routeDiscoveryComplete: false,
    });
  });

  it('no row without an API token, or when no address serves the file', async () => {
    expect((await call('metadata/a.txt', putJson({ cacheControl: 'no-cache' }))).status).toBe(200);
    delete R2_BUCKET_CUSTOM_DOMAINS['files'];
    expect((await call('objects/a.txt', { method: 'DELETE' }, TOKEN)).status).toBe(200);
    expect((await rows()).map(row => row.action)).toEqual(['r2_metadata_update', 'r2_delete']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('the purge somebody asks for keeps its one row, not marked automatic', async () => {
    expect((await call('purge-cache/a.txt', { method: 'POST' }, TOKEN)).status).toBe(200);
    const all = await rows();
    expect(all.map(row => row.action)).toEqual(['r2_cache_purge']);
    expect(all[0]?.details).not.toHaveProperty('automatic');
  });
});
