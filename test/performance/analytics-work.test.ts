import { env } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb } from '../../src/db';
import { getAnalyticsSummary } from '../../src/db/queries';
import { createSchema, SUMMARY_OPTIONS, seedDeterministicRows } from './analytics-seed';
import { type Hold, type Rounds, recordRounds } from './rounds';

/**
 * What the dashboard's summary costs the database, not in milliseconds:
 * which statements it sends, how many side by side, which index each one uses, and
 * how many rows it reads. If a list changes on purpose, change it here and say why
 * in the commit.
 */

const LEGACY = 'link_clicks, page_views, file_downloads, proxy_requests';
/** Cloudflare D1 lets a Worker invocation have six connections at a time. */
const EXPECTED_ROUNDS = [
  // Totals of the four streams, then the top links and pages
  ['link_clicks', 'page_views', 'file_downloads', 'proxy_requests', 'link_clicks', 'page_views'],
  // Top proxies, countries, referrers, activity by day, recent activity, top domains
  ['proxy_requests', LEGACY, LEGACY, LEGACY, LEGACY, LEGACY],
  // Overview, activity by type, and the unified stream
  [LEGACY, LEGACY, 'unified_traffic_events'],
];

/** How each table is reached: by an index, down to these columns. */
const EXPECTED_ACCESS: Readonly<Record<string, string>> = {
  link_clicks: 'SEARCH (domain=? AND created_at>?)',
  page_views: 'SEARCH (domain=? AND created_at>?)',
  file_downloads: 'SEARCH (domain=?)',
  proxy_requests: 'SEARCH (domain=?)',
  unified_traffic_events: 'SEARCH (domain=? AND created_at>?)',
};

interface Statement {
  sql: string;
  params: unknown[];
}

const tablesOf = (sql: string) =>
  [...sql.matchAll(/\bfrom\s+"?(\w+)"?/gi)].map(([, table]) => table);

/** The database, each statement sent to it held for its round and noted in `sent`. */
function recordedDatabase(hold: Hold, sent: Statement[]): D1Database {
  const statement = (sql: string, params: unknown[]): object => {
    const send = (method: 'all' | 'raw' | 'run' | 'first') => () => {
      sent.push({ sql, params });
      const bound = env.DB.prepare(sql).bind(...params);
      const carryOut = {
        all: () => bound.all(),
        raw: () => bound.raw(),
        run: () => bound.run(),
        first: () => bound.first(),
      };
      return hold(tablesOf(sql).join(', '), carryOut[method]);
    };
    return {
      bind: (...values: unknown[]) => statement(sql, values),
      all: send('all'),
      raw: send('raw'),
      run: send('run'),
      first: send('first'),
    };
  };
  return { prepare: (sql: string) => statement(sql, []) } as unknown as D1Database;
}

/** How a statement reaches each table, from the database's own plan for it. */
async function accessesOf({ sql, params }: Statement): Promise<string[]> {
  const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...params)
    .all<{ detail: string }>();
  return plan.results.flatMap(({ detail }) => {
    const [, how, table, rest] = /^(SCAN|SEARCH) (\w+)(.*)$/.exec(detail) ?? [];
    if (!how || !Object.hasOwn(EXPECTED_ACCESS, table)) return []; // a subquery's own result
    return [`${table}: ${how} ${/\([^)]*\)$/.exec(rest)?.[0] ?? 'whole table'}`];
  });
}

describe('the work of the analytics summary', () => {
  let recorded: Rounds<Awaited<ReturnType<typeof getAnalyticsSummary>>>;
  const sent: Statement[] = [];
  let rowsOfDomain: Record<string, number>;

  beforeAll(async () => {
    // The seed and the queries both count from now: a fixed one groups the same days
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') });
    await createSchema();
    await seedDeterministicRows();
    rowsOfDomain = {};
    for (const table of Object.keys(EXPECTED_ACCESS)) {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE domain = ?`)
        .bind(SUMMARY_OPTIONS.domain)
        .first<{ n: number }>();
      rowsOfDomain[table] = row?.n ?? 0;
    }
    recorded = await recordRounds(hold =>
      getAnalyticsSummary(createDb(recordedDatabase(hold, sent)), SUMMARY_OPTIONS),
    );
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it('answers from the seeded rows', () => {
    expect(recorded.answer.overview.recordedEvents).toBeGreaterThan(0);
    expect(Object.values(rowsOfDomain)).toEqual([200, 200, 200, 200, 300]);
  });

  it('sends fifteen statements, at most six side by side', () => {
    expect(recorded.waits).toEqual(EXPECTED_ROUNDS);
    expect(recorded.background).toEqual([]);
  });

  it('reaches every table through its index, once for each time it is named', async () => {
    expect(sent).toHaveLength(EXPECTED_ROUNDS.flat().length);
    for (const statement of sent) {
      const expected = tablesOf(statement.sql)
        .filter(table => Object.hasOwn(EXPECTED_ACCESS, table))
        .map(table => `${table}: ${EXPECTED_ACCESS[table]}`);
      expect({ sql: statement.sql, access: await accessesOf(statement) }).toEqual({
        sql: statement.sql,
        access: expected,
      });
    }
  });

  it('reads no row of another domain, and its own no more than twice', async () => {
    // Twice: once from the table, once from what a grouping or a sort keeps of it. The
    // allowance is for the groups themselves. Not an exact number, because how much a
    // sort reads is the database's own affair.
    const GROUPS = 50;
    for (const { sql, params } of sent) {
      const { meta } = await env.DB.prepare(sql)
        .bind(...params)
        .all();
      const own = tablesOf(sql).reduce((sum, table) => sum + (rowsOfDomain[table] ?? 0), 0);
      const enough = meta.rows_read > 0 && meta.rows_read <= 2 * own + GROUPS;
      expect({ sql, read: meta.rows_read, own, enough }).toMatchObject({ enough: true });
    }
  });

  it.each(Object.keys(EXPECTED_ACCESS))(
    'finds the rows of a domain and a time in %s through an index',
    async table => {
      const sql = `SELECT COUNT(*) FROM ${table} WHERE domain = ? AND created_at >= ?`;
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(SUMMARY_OPTIONS.domain, 0)
        .all<{ detail: string }>();
      expect(plan.results.map(({ detail }) => detail).join('\n')).toMatch(
        /SEARCH .* USING .*INDEX/i,
      );
    },
  );
});
