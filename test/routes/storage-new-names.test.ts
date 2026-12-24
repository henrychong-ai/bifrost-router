/**
 * A new file name holds no hidden character, and a storage write reads no more
 * of its JSON body than it can use. Through the whole Worker over the local R2.
 */
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import {
  clearAllRoutes,
  clearR2,
  createAuditLogsTable,
  createSettlingExecutionContext,
  seedR2Object,
} from '../helpers';

const FILES = env.FILES_BUCKET as R2Bucket;
/** Shows as `reportexe.pdf` in many places. */
const HIDDEN = 'report\u202efdp.exe';
const REFUSAL = 'A new R2 key must not contain control or text-direction characters';

async function call(method: string, path: string, body?: BodyInit) {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://bifrost.example.com/api/storage/files${path}`, {
      method,
      headers: {
        'X-Admin-Key': 'test-api-key-12345',
        ...(typeof body === 'string' && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body }),
    }),
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com' } as unknown as Bindings,
    ctx,
  );
  const text = await response.text();
  await settled();
  return { status: response.status, text };
}
const json = (method: string, path: string, body: unknown) =>
  call(method, path, JSON.stringify(body));
function upload(key: string, overwrite = false) {
  const form = new FormData();
  form.set('file', new File(['new'], 'a.txt', { type: 'text/plain' }));
  form.set('key', key);
  if (overwrite) form.set('overwrite', 'true');
  return call('POST', '/upload', form);
}

beforeEach(async () => {
  await clearAllRoutes();
  await clearR2();
  await createAuditLogsTable();
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS file_comments (bucket TEXT NOT NULL, key TEXT NOT NULL, comment TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT, PRIMARY KEY (bucket, key))',
  ).run();
  await seedR2Object('plain.txt', 'old', 'text/plain');
});

describe('a new name with a hidden character', () => {
  it.each<[string, () => Promise<{ status: number; text: string }>]>([
    ['an upload', () => upload(HIDDEN)],
    ['an upload that may replace', () => upload(HIDDEN, true)],
    ['a rename', () => json('POST', '/rename', { oldKey: 'plain.txt', newKey: HIDDEN })],
    [
      'a move',
      () =>
        json('POST', '/move', {
          key: 'plain.txt',
          destinationBucket: 'assets',
          destinationKey: HIDDEN,
        }),
    ],
  ])('is refused by %s, and nothing changes', async (_what, write) => {
    const { status, text } = await write();
    expect(status).toBe(400);
    expect(text).toContain(REFUSAL);
    expect(await FILES.head(HIDDEN)).toBeNull();
    expect(await FILES.head('plain.txt')).not.toBeNull();
  });

  it('an object that already has one can be replaced, renamed and deleted, not moved as it is', async () => {
    await seedR2Object(HIDDEN, 'old', 'text/plain');
    expect((await upload(HIDDEN, true)).status).toBe(201);
    expect(await (await FILES.get(HIDDEN))?.text()).toBe('new');
    const moved = await json('POST', '/move', { key: HIDDEN, destinationBucket: 'assets' });
    expect(moved.status).toBe(400);
    expect(moved.text).toContain(REFUSAL);
    const renamed = await json('POST', '/rename', { oldKey: HIDDEN, newKey: 'report.exe' });
    expect(renamed.status).toBe(200);
    await seedR2Object(HIDDEN, 'old', 'text/plain');
    expect((await call('DELETE', `/objects/${encodeURIComponent(HIDDEN)}`)).status).toBe(200);
  });
});

describe('the JSON body of a storage write', () => {
  const WRITES: Array<[string, string, number, object]> = [
    ['POST', '/rename', 16, { oldKey: 'plain.txt', newKey: 'other.txt' }],
    ['POST', '/move', 16, { key: 'plain.txt', destinationBucket: 'assets' }],
    ['PUT', '/comment/plain.txt', 16, { comment: 'A note' }],
    ['PUT', '/metadata/plain.txt', 32, { cacheControl: 'no-store' }],
  ];
  it.each(WRITES)(
    '%s %s: over %i KB is a 413, and nothing changes',
    async (method, path, kb, body) => {
      const { status, text } = await json(method, path, { ...body, pad: 'x'.repeat(kb * 1024) });
      expect(status).toBe(413);
      expect(JSON.parse(text)).toMatchObject({ success: false, error: 'PAYLOAD_TOO_LARGE' });
      expect((await FILES.head('plain.txt'))?.httpMetadata?.cacheControl).toBeUndefined();
    },
  );

  it('takes the longest note, also with every character escaped', async () => {
    const body = `{"comment":"${'\\u4e2d'.repeat(1000)}"}`;
    expect((await call('PUT', '/comment/plain.txt', body)).status).toBe(200);
  });
});
