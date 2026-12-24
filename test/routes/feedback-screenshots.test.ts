/**
 * The screenshots of a feedback report go only when the report is certainly not
 * stored: D1 can report a write as failed that it carried out. Through the whole
 * Worker.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import feedbackSql from '../../drizzle/0009_feedback.sql?raw';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import { createAuditLogsTable, createSettlingExecutionContext } from '../helpers';

const lost = () => new Error('D1_ERROR: Network connection lost.');
type Statement = Pick<D1PreparedStatement, 'bind' | 'all' | 'raw' | 'run' | 'first'>;

/** D1 whose statements that fit `which` do `instead`, given what they would have done. */
const d1With = (
  rules: ReadonlyArray<readonly [which: RegExp, instead: (run: () => Promise<unknown>) => unknown]>,
): D1Database => {
  const wrap = (statement: Statement, instead: (run: () => Promise<unknown>) => unknown) => ({
    bind: (...values: unknown[]) => wrap(statement.bind(...values), instead),
    ...Object.fromEntries(
      (['all', 'raw', 'run', 'first'] as const).map(method => [
        method,
        () => instead(() => Reflect.apply(statement[method], statement, []) as Promise<unknown>),
      ]),
    ),
  });
  return new Proxy(env.DB, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== 'function') return value;
      if (property !== 'prepare') return value.bind(target);
      return (sql: string) => {
        const rule = rules.find(([which]) => which.test(sql));
        const statement = target.prepare(sql);
        return rule ? wrap(statement, rule[1]) : statement;
      };
    },
  });
};
const INSERT = /^insert into "feedback"/i;
const LOOK = /^select .* from "feedback"/i;
const fails = () => Promise.reject(lost());
const doneAndFails = async (run: () => Promise<unknown>) => {
  await run();
  throw lost();
};

/** Sends a report with a screenshot and a capture. */
async function submit(bindings: Partial<Bindings>) {
  const form = new FormData();
  form.append('type', 'bug');
  form.append('title', 'A broken link');
  form.append('description', 'It is broken');
  form.append('screenshot', new File(['png'], 'a.png', { type: 'image/png' }));
  form.append('capture', JSON.stringify({ console: [], network: [] }));
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request('https://bifrost.example.com/api/feedback', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-api-key-12345' },
      body: form,
    }),
    { ...env, ADMIN_API_DOMAIN: 'bifrost.example.com', ...bindings } as Bindings,
    ctx,
  );
  await settled();
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
const files = async () => (await env.FEEDBACK_BUCKET.list()).objects.map(({ key }) => key);
const reports = async () =>
  (
    await env.DB.prepare('SELECT id, screenshot_keys, capture_key FROM feedback').all<{
      id: string;
      screenshot_keys: string;
      capture_key: string;
    }>()
  ).results;

let logged: string[];

beforeEach(async () => {
  logged = [];
  await createAuditLogsTable();
  await env.DB.prepare('DELETE FROM audit_logs').run();
  for (const table of ['feedback', 'counters']) {
    await env.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run();
  }
  for (const statement of feedbackSql.split('--> statement-breakpoint')) {
    if (statement.trim()) await env.DB.prepare(statement).run();
  }
  for (const key of await files()) await env.FEEDBACK_BUCKET.delete(key);
  vi.spyOn(console, 'error').mockImplementation(line => void logged.push(String(line)));
});
afterEach(() => vi.restoreAllMocks());

const COUNTER = /^insert into counters/i;
const hangs = () => new Promise<never>(() => {});
/** The bucket, whose second write fails. */
const failingSecondPut = (): R2Bucket => {
  let puts = 0;
  return new Proxy(env.FEEDBACK_BUCKET, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (property === 'put' && ++puts === 2) return Promise.reject(new Error('R2 failed'));
        return value.apply(target, args);
      };
    },
  });
};

describe('a report that D1 says was not stored', () => {
  it('keeps its screenshots when it was stored after all, and is answered as stored', async () => {
    const answer = await submit({ DB: d1With([[INSERT, doneAndFails]]) });
    const [report] = await reports();
    expect((await files()).toSorted()).toEqual(
      [
        report?.capture_key,
        ...(JSON.parse(report?.screenshot_keys ?? '[]') as string[]),
      ].toSorted(),
    );
    expect(answer).toMatchObject({ status: 201, body: { data: { id: report?.id } } });
    const rows = await env.DB.prepare('SELECT action FROM audit_logs').all();
    expect(rows.results).toEqual([{ action: 'feedback_create' }]);
  });

  it.each([
    ['cannot be looked for', fails],
    ['cannot be looked for in time', hangs],
  ])('keeps its screenshots when it %s', async (_what, look) => {
    const db = d1With([
      [INSERT, doneAndFails],
      [LOOK, look],
    ]);
    expect((await submit({ DB: db })).status).toBe(500);
    expect(await reports()).toHaveLength(1);
    expect(await files()).toHaveLength(2);
    expect(logged.join('\n')).toContain('feedback-files-kept');
  });

  it('takes its screenshots with it when it is not there', async () => {
    expect((await submit({ DB: d1With([[INSERT, fails]]) })).status).toBe(500);
    expect(await reports()).toEqual([]);
    expect(await files()).toEqual([]);
  });
});

it('nothing is left of a report that failed before it was sent to D1, and nobody looks', async () => {
  const looks = vi.fn<() => Promise<never>>(fails);
  const bindings = { DB: d1With([[LOOK, looks]]), FEEDBACK_BUCKET: failingSecondPut() };
  expect((await submit(bindings)).status).toBe(500);
  expect(await files()).toEqual([]);
  expect(looks).not.toHaveBeenCalled();
});

it('nothing is left of a report that got no number', async () => {
  expect((await submit({ DB: d1With([[COUNTER, fails]]) })).status).toBe(500);
  expect(await files()).toEqual([]);
});

it('an ordinary report keeps both files', async () => {
  expect((await submit({})).status).toBe(201);
  expect(await files()).toHaveLength(2);
});
