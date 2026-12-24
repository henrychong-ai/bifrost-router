/**
 * v1.51.0: the audit `path` filter also finds a `migrate` entry by the old
 * path its `details` record, against a real D1 database.
 *
 * Proves: the old-path branch matches `migrate` rows only; it never widens
 * the domain condition; a NULL, malformed or wrongly typed `details` neither
 * errors the query nor matches; the match stays literal and ASCII-case-
 * insensitive; the filter text is bound, never interpolated; and `total`
 * counts with the same condition as the page.
 */

import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index';
import { getAuditLogs } from '../../src/db/queries';
import { createAuditLogsTable } from '../helpers';

const A = 'move-a.example';
const B = 'move-b.example';
const OUTSIDE = 'move-outside.example';

const db = createDb(env.DB);

async function insert(row: {
  domain: string;
  action: string;
  path: string | null;
  details: string | null;
}): Promise<number> {
  const result = await env.DB.prepare(
    'INSERT INTO audit_logs (domain, action, actor_login, path, details, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
  )
    .bind(
      row.domain,
      row.action,
      'ada@example.com',
      row.path,
      row.details,
      Math.floor(Date.now() / 1000) - 60,
    )
    .run();
  return Number(result.meta.last_row_id);
}

const migrate = (oldPath: unknown, newPath: string) => JSON.stringify({ oldPath, newPath });

const ids = {} as Record<string, number>;

beforeAll(async () => {
  await createAuditLogsTable();
  ids['moved'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/brochure-2027',
    details: migrate('/Brochure-2026', '/brochure-2027'),
  });
  ids['created'] = await insert({
    domain: A,
    action: 'create',
    path: '/brochure-2026',
    details: null,
  });
  // A non-migrate row whose details carry an oldPath key: never read
  ids['updateWithKey'] = await insert({
    domain: A,
    action: 'update',
    path: '/other',
    details: migrate('/brochure-2026-update', '/other'),
  });
  ids['transfer'] = await insert({
    domain: B,
    action: 'transfer',
    path: '/kept',
    details: JSON.stringify({
      fromDomain: A,
      toDomain: B,
      path: '/kept',
      oldPath: '/brochure-transfer',
    }),
  });
  // A migrate row in a domain the search is not scoped to
  ids['outside'] = await insert({
    domain: OUTSIDE,
    action: 'migrate',
    path: '/new-outside',
    details: migrate('/brochure-outside', '/new-outside'),
  });
  // Malformed and wrongly typed details on migrate rows
  ids['malformed'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/m1',
    details: '{"oldPath": "/brochure-bad"',
  });
  ids['nullDetails'] = await insert({ domain: A, action: 'migrate', path: '/m2', details: null });
  ids['numberOldPath'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/m3',
    details: migrate(918273, '/m3'),
  });
  ids['arrayOldPath'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/m4',
    details: migrate(['/brochure-array'], '/m4'),
  });
  ids['nestedOldPath'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/m5',
    details: JSON.stringify({ before: { oldPath: '/brochure-nested' } }),
  });
  ids['arrayDetails'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/m6',
    details: '["/brochure-top"]',
  });
  ids['notJson'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/m7',
    details: 'oldPath=/brochure-text',
  });
  // Literal matching on the old path
  ids['percent'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/sale-new',
    details: migrate('/sale-50%-off', '/sale-new'),
  });
  ids['percentDecoy'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/sale-new-2',
    details: migrate('/sale-50x-off', '/sale-new-2'),
  });
  ids['accented'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/cafe-new',
    details: migrate('/cafÉ', '/cafe-new'),
  });
  // A hand-written record with duplicate oldPath keys (the Worker's writer
  // cannot produce one: it builds details with JSON.stringify of an object)
  ids['duplicateKeys'] = await insert({
    domain: A,
    action: 'migrate',
    path: '/dup-new',
    details:
      '{"oldPath": "/dup-first-value", "oldPath": "/dup-second-value", "newPath": "/dup-new"}',
  });
  // Three migrate rows found by "count-only-old" ONLY through oldPath: their
  // own paths do not contain it
  for (const [key, index] of [
    ['countOnlyA', 1],
    ['countOnlyB', 2],
    ['countOnlyC', 3],
  ] as const) {
    ids[key] = await insert({
      domain: A,
      action: 'migrate',
      path: `/counted-new-${index}`,
      details: migrate(`/count-only-old-${index}`, `/counted-new-${index}`),
    });
  }
});

const idsOf = (items: Array<{ id: number }>) =>
  items.map(item => item.id).toSorted((a, b) => a - b);

describe('the audit path filter on migrate entries (v1.51.0)', () => {
  it('finds a migrate entry by its old path, ASCII case-insensitively, beside path matches', async () => {
    const result = await getAuditLogs(db, { domain: A, path: 'brochure-2026' });
    expect(idsOf(result.items)).toEqual([ids['moved'], ids['created']].toSorted((a, b) => a - b));
    expect(result.meta.total).toBe(2);
  });

  it('the new path still matches the row itself', async () => {
    const result = await getAuditLogs(db, { domain: A, path: '/brochure-2027' });
    expect(idsOf(result.items)).toEqual([ids['moved']]);
  });

  it('reads oldPath on migrate rows only: an update or transfer row carrying the key is not matched', async () => {
    expect((await getAuditLogs(db, { path: 'brochure-2026-update' })).items).toEqual([]);
    expect((await getAuditLogs(db, { path: 'brochure-transfer' })).items).toEqual([]);
  });

  it('never widens the domain condition: a migrate row outside the domain is not returned', async () => {
    const scoped = await getAuditLogs(db, { domain: A, path: 'brochure-outside' });
    expect(scoped.items).toEqual([]);
    expect(scoped.meta.total).toBe(0);
    const other = await getAuditLogs(db, { domain: B, path: 'brochure-2026' });
    expect(other.items).toEqual([]);
    expect(other.meta.total).toBe(0);
    // The row exists, and the branch finds it in its own domain and unscoped
    expect(
      idsOf((await getAuditLogs(db, { domain: OUTSIDE, path: 'brochure-outside' })).items),
    ).toEqual([ids['outside']]);
    expect(idsOf((await getAuditLogs(db, { path: 'brochure-outside' })).items)).toEqual([
      ids['outside'],
    ]);
  });

  it('is ANDed with the action and actor conditions', async () => {
    expect(
      idsOf((await getAuditLogs(db, { action: 'create', path: 'brochure-2026' })).items),
    ).toEqual([ids['created']]);
    expect(
      (await getAuditLogs(db, { actor: 'someone@example.net', path: 'brochure-2026' })).items,
    ).toEqual([]);
  });

  it.each([
    ['malformed JSON', 'brochure-bad'],
    ['an array oldPath', 'brochure-array'],
    ['an oldPath only nested in another key', 'brochure-nested'],
    ['a JSON array as details', 'brochure-top'],
    ['details that are not JSON', 'brochure-text'],
    ['a number oldPath', '918273'],
  ])('%s: the query does not fail and the row does not match', async (_label, text) => {
    const result = await getAuditLogs(db, { domain: A, path: text });
    expect(result.items).toEqual([]);
    expect(result.meta.total).toBe(0);
  });

  it('a NULL details row is still found by its own path', async () => {
    const result = await getAuditLogs(db, { domain: A, path: '/m2' });
    expect(idsOf(result.items)).toEqual([ids['nullDetails']]);
  });

  it('the old-path match is literal: % and _ are not wildcards', async () => {
    expect(idsOf((await getAuditLogs(db, { domain: A, path: '50%-off' })).items)).toEqual([
      ids['percent'],
    ]);
    expect((await getAuditLogs(db, { domain: A, path: 'sale-50_-off' })).items).toEqual([]);
  });

  it('the old-path match folds ASCII letters only', async () => {
    expect(idsOf((await getAuditLogs(db, { domain: A, path: 'CAFÉ' })).items)).toEqual([
      ids['accented'],
    ]);
    expect((await getAuditLogs(db, { domain: A, path: 'café' })).items).toEqual([]);
  });

  it('the filter text is bound, never interpolated', async () => {
    for (const text of ["') OR 1=1 --", "' OR action = 'migrate", '$.oldPath']) {
      const result = await getAuditLogs(db, { path: text });
      expect(result.items).toEqual([]);
      expect(result.meta.total).toBe(0);
    }
  });

  // Documents an ACCEPTED LIMIT, not a guarantee: SQLite's json_extract reads
  // the first of duplicate keys (JSON.parse, which prints "moved from", keeps
  // the last). Pinned so a SQLite change to this behaviour is noticed.
  it('accepted limit: a duplicate-key record does not error and is found by its first oldPath only', async () => {
    expect(idsOf((await getAuditLogs(db, { domain: A, path: 'dup-first-value' })).items)).toEqual([
      ids['duplicateKeys'],
    ]);
    expect((await getAuditLogs(db, { domain: A, path: 'dup-second-value' })).items).toEqual([]);
  });

  it('total counts with the same condition as the page', async () => {
    // Every match is through oldPath only, so a count on the path column
    // alone would say 0 and hasMore false
    const page = await getAuditLogs(db, { domain: A, path: 'count-only-old', limit: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.meta.total).toBe(3);
    expect(page.meta.hasMore).toBe(true);
    const all = await getAuditLogs(db, { domain: A, path: 'count-only-old', limit: 100 });
    expect(idsOf(all.items)).toEqual(
      [ids['countOnlyA'], ids['countOnlyB'], ids['countOnlyC']].toSorted((a, b) => a - b),
    );
    expect(all.meta.total).toBe(3);
    expect(all.meta.hasMore).toBe(false);
  });
});

const store = (action: string, path: string, details: unknown) =>
  insert({
    domain: 'storage',
    action,
    path,
    details: typeof details === 'string' ? details : JSON.stringify(details),
  });
const found = async (path: string) => idsOf((await getAuditLogs(db, { path })).items);

describe('the audit path filter on renamed and moved files', () => {
  it('finds one by its old and by its new place, each matched by itself', async () => {
    const moved = await store('r2_move', 'assets/q2/to.pdf', {
      sourceBucket: 'files',
      destinationBucket: 'assets',
      key: 'q1/From.pdf',
      destinationKey: 'q2/to.pdf',
    });
    const renamed = await store('r2_rename', 'files/after.pdf', {
      bucket: 'files',
      oldKey: 'before.pdf',
      newKey: 'after.pdf',
    });
    expect(await found('files/q1/from.pdf')).toEqual([moved]);
    expect(await found('assets/q2/to')).toEqual([moved]);
    expect(await found('files/before')).toEqual([renamed]);
    expect(await found('files/after')).toEqual([renamed]);
    // Text that spans the two places is no match, and `%` is text
    expect(await found('to.pdffiles')).toEqual([]);
    expect(await found('files/%.pdf')).toEqual([]);
    expect((await getAuditLogs(db, { path: 'files/before', domain: A })).items).toEqual([]);
  });

  it('is no error, and no match, on a row that says it otherwise', async () => {
    await store('r2_move', 'files/broken.pdf', '{"key": "hidden-broken');
    await store('r2_move', 'files/array.pdf', '["hidden-array"]');
    await store('r2_delete', 'files/gone.pdf', { bucket: 'files', oldKey: 'hidden-delete' });
    expect(await found('hidden-')).toEqual([]);
    const partial = await store('r2_rename', 'files/partial.pdf', { oldKey: 'only-key.pdf' });
    expect(await found('only-key')).toEqual([partial]);
  });
});
