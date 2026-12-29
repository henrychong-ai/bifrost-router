/**
 * What health knows of archives it read back (v1.62.0): a record that is broken, old or
 * impossible counts as none. The endpoint hands it to the check; the check after a run has none.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS, dayOf, dueAt } from '../../src/backup/days';
import { MAX_BACKUP_BYTES, VERIFICATION_RULES } from '../../src/backup/integrity';
import { notifyBackupOutcome } from '../../src/backup/notifications';
import { handleScheduled } from '../../src/backup/scheduled';
import type { BackupManifest } from '../../src/backup/types';
import { kvVerifiedArchiveStore, VERIFIED_ARCHIVE_KEY } from '../../src/backup/verified-archive';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import { createSettlingExecutionContext } from '../helpers';
import { BACKUP_SLACK, slackOk } from '../slack-fixture';

const store = kvVerifiedArchiveStore(env.ROUTES);
const entry = {
  key: 'daily/20270105/kv-routes.ndjson.gz',
  etag: 'e',
  records: 2,
  inflatedBytes: 9,
};
const read = async (record: unknown) => {
  await env.ROUTES.put(VERIFIED_ARCHIVE_KEY, JSON.stringify(record));
  return store.read();
};

beforeEach(async () => {
  await env.ROUTES.delete(VERIFIED_ARCHIVE_KEY);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('reads back what it wrote', async () => {
  expect(await store.read()).toEqual([]);
  await store.write([entry]);
  expect(await store.read()).toEqual([entry]);
});

it.each<[string, unknown]>([
  ['of other rules', { rules: VERIFICATION_RULES + 1, archives: [entry] }],
  ['without rules', { archives: [entry] }],
  ['of one archive, as a single entry', entry],
  [
    'with more records than bytes',
    { rules: VERIFICATION_RULES, archives: [{ ...entry, records: 10 }] },
  ],
  [
    'with more bytes than are ever read',
    { rules: VERIFICATION_RULES, archives: [{ ...entry, inflatedBytes: MAX_BACKUP_BYTES + 1 }] },
  ],
  ['with an ETag in quotes', { rules: VERIFICATION_RULES, archives: [{ ...entry, etag: '"e"' }] }],
  [
    'with an ETag that is no ETag for its length',
    { rules: VERIFICATION_RULES, archives: [{ ...entry, etag: 'e'.repeat(101) }] },
  ],
  [
    'of more archives than are looked at',
    {
      rules: VERIFICATION_RULES,
      archives: Array.from({ length: 9 }, (_, i) => ({ ...entry, key: `${i}` })),
    },
  ],
  ['with no ETag', { rules: VERIFICATION_RULES, archives: [{ ...entry, etag: '' }] }],
  [
    'that names an archive twice',
    { rules: VERIFICATION_RULES, archives: [entry, { ...entry, etag: 'other' }] },
  ],
  ['that is null', null],
])('takes a record %s for none', async (_what, record) => {
  expect(await read({ rules: VERIFICATION_RULES, archives: [entry] })).toEqual([entry]);
  expect(await read(record)).toEqual([]);
});

const known = async () => (await store.read()).map(({ key }) => key);

describe('the callers of the check', () => {
  const now = Date.now();
  const due = dueAt(dayOf(now)) <= now ? dueAt(dayOf(now)) : dueAt(dayOf(now)) - DAY_MS;
  beforeEach(async () => {
    for (const level of ['log', 'warn', 'error'] as const)
      vi.spyOn(console, level).mockImplementation(() => {});
    await handleScheduled(env as unknown as Bindings, due);
  });
  const own = [`daily/${dayOf(due)}/kv-routes.ndjson.gz`];

  it('the health endpoint keeps what it found', async () => {
    const { ctx, settled } = createSettlingExecutionContext();
    const response = await worker.fetch(
      new Request('https://bifrost.example.com/api/backups/health', {
        headers: { 'X-Admin-Key': 'test-api-key-12345' },
      }),
      {
        ...env,
        ADMIN_API_DOMAIN: 'bifrost.example.com',
        ENVIRONMENT: 'production',
      } as unknown as Bindings,
      ctx,
    );
    await settled();
    expect(response.status).toBe(200);
    expect(await known()).toEqual(own);
  });

  it('the check after a run does not', async () => {
    vi.stubGlobal('fetch', async () => slackOk());
    await notifyBackupOutcome({ ...env, ...BACKUP_SLACK } as unknown as Bindings, {
      success: true,
      duration: 1,
      manifest: { date: dayOf(due) } as BackupManifest,
    });
    expect(await known()).toEqual([]);
  });
});
