/** The upload of the API schema, against a stand-in for Cloudflare: the order, and what the log holds. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AFTER, replaceSchema } from './upload-api-shield.mjs';

const TOKEN = 'stand-in-token';
const PLANTED = 'text-of-the-provider';
const ok = result => () => Response.json({ success: true, result });
const refused = (status, errors) => () => Response.json({ success: false, errors }, { status });
const MADE = { schema_id: 'made', validation_enabled: true };
const LIST = [
  { name: 'bifrost-api', schema_id: 'old-1' },
  { name: 'bifrost-api.yaml', schema_id: 'old-2' },
  { name: 'another-api', schema_id: 'other' },
];

/** Runs the upload; `answers` are given in turn. */
async function run(answers) {
  const calls = [];
  const lines = [];
  const left = [...answers];
  const write = line => lines.push(line);
  const outcome = await replaceSchema({
    token: TOKEN,
    zoneId: 'zone',
    source: 'openapi: 3.0.3',
    log: write,
    warn: write,
    fetch: async (url, { method, headers, body }) => {
      assert.equal(headers.Authorization, `Bearer ${TOKEN}`);
      calls.push(`${method} ${new URL(url).pathname.split('/schemas')[1]}`.trim());
      if (method === 'POST') {
        assert.deepEqual(JSON.parse(body), {
          kind: 'openapi_v3',
          name: 'bifrost-api',
          source: '{"openapi":"3.0.3"}',
          validation_enabled: true,
        });
      } else {
        assert.equal(body, undefined);
      }
      return left.shift()();
    },
  }).catch(error => {
    lines.push(error.message);
    return error;
  });
  return { calls, outcome, output: lines.join('\n') };
}

test('the earlier schemas go only after the new one is stored, and no other', async () => {
  const { calls, outcome, output } = await run([ok(LIST), ok(MADE), ok(), ok()]);
  assert.deepEqual(calls, ['GET', 'POST', 'DELETE /old-1', 'DELETE /old-2']);
  assert.deepEqual(outcome, { deleted: 2, left: 0 });
  assert.doesNotMatch(output, /LEFT|old-|other|made/);
});

test('reads both shapes of the answers, and a zone without a schema', async () => {
  const { calls } = await run([ok({ schemas: LIST.slice(0, 1) }), ok({ schema: MADE }), ok()]);
  assert.deepEqual(calls, ['GET', 'POST', 'DELETE /old-1']);
  assert.deepEqual((await run([ok([]), ok(MADE)])).outcome, {
    deleted: 0,
    left: 0,
  });
});

test('an upload that fails deletes nothing, and says no more than is known', async () => {
  for (const [name, [answer, after]] of Object.entries({
    'a refusal': [refused(400, [{ code: 21_000, message: PLANTED }]), AFTER.refused],
    // From here on nobody knows whether the new schema was stored
    'an outage': [refused(500, []), AFTER.unknown],
    'success with an error status': [
      () => Response.json({ success: true, result: MADE }, { status: 500 }),
      AFTER.unknown,
    ],
    'a page in place of JSON': [() => new Response(PLANTED, { status: 502 }), AFTER.unknown],
    'no answer': [
      () => {
        throw new Error(PLANTED);
      },
      AFTER.unknown,
    ],
    'no id': [ok({ validation_enabled: true }), AFTER.unknown],
    'nothing at all': [ok(null), AFTER.unknown],
    // No sign that a new one is there, and the next step would delete this one
    'the id of an earlier schema': [ok({ ...MADE, schema_id: 'old-2' }), AFTER.unknown],
    'the id of another schema': [ok({ ...MADE, schema_id: 'other' }), AFTER.unknown],
    'stored, and not enabled': [ok({ ...MADE, validation_enabled: false }), AFTER.unknown],
  })) {
    const { calls, outcome, output } = await run([ok(LIST), answer]);
    assert.ok(outcome instanceof Error, name);
    assert.equal(outcome.after, after, name);
    assert.deepEqual(calls, ['GET', 'POST'], name);
    assert.doesNotMatch(output, new RegExp(`${PLANTED}|${TOKEN}|old-|other`), name);
  }
  assert.doesNotMatch(AFTER.unknown, /had|unchanged|Nothing/);
  assert.match(AFTER.refused, /200 KiB/);
});

test('an answer that does not say whether the new schema is enabled: the list does', async () => {
  const silent = ok({ schema_id: 'made' });
  const { calls, outcome } = await run([ok(LIST), silent, ok([...LIST, MADE]), ok(), ok()]);
  assert.deepEqual(calls, ['GET', 'POST', 'GET', 'DELETE /old-1', 'DELETE /old-2']);
  assert.deepEqual(outcome, { deleted: 2, left: 0 });
  for (const list of [
    ok([...LIST, { ...MADE, validation_enabled: false }]),
    ok([...LIST, { schema_id: 'made' }]),
    ok(LIST),
    refused(503, []),
  ]) {
    const failed = await run([ok(LIST), silent, list]);
    assert.equal(failed.outcome.after, AFTER.unknown);
    assert.deepEqual(failed.calls, ['GET', 'POST', 'GET']);
  }
});

test('without a list of schemas nothing is uploaded', async () => {
  for (const answer of [refused(403, []), ok(null), ok({ schemas: 'none' })]) {
    const { calls, outcome } = await run([answer]);
    assert.equal(outcome.after, AFTER.unchanged);
    assert.deepEqual(calls, ['GET']);
  }
});

test('an earlier schema that stays is reported by status and code, and the rest still go', async () => {
  const { calls, outcome, output } = await run([
    ok(LIST),
    ok(MADE),
    refused(403, [{ code: 10_000, message: PLANTED }, { code: PLANTED }]),
    ok(),
  ]);
  assert.deepEqual(calls, ['GET', 'POST', 'DELETE /old-1', 'DELETE /old-2']);
  assert.deepEqual(outcome, { deleted: 1, left: 1 });
  assert.match(
    output,
    /API_SHIELD_OLD_SCHEMA_LEFT: Cloudflare API error \(DELETE \/schema_validation\/schemas\/\{id\}\): HTTP 403, code 10000\n/,
  );
  assert.doesNotMatch(output, new RegExp(`${PLANTED}|old-`));
});
