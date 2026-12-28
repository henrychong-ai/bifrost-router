/** The upload of the API schema, against a stand-in for Cloudflare: the order, and what the log holds. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replaceSchema } from './upload-api-shield.mjs';

const TOKEN = 'stand-in-token';
const PLANTED = 'text-of-the-provider';
const ok = result => () => Response.json({ success: true, result });
const refused = (status, errors) => () => Response.json({ success: false, errors }, { status });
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
          source: 'openapi: 3.0.3',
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
  const { calls, outcome, output } = await run([ok(LIST), ok({ schema_id: 'made' }), ok(), ok()]);
  assert.deepEqual(calls, ['GET', 'POST', 'DELETE /old-1', 'DELETE /old-2']);
  assert.deepEqual(outcome, { deleted: 2, left: 0 });
  assert.doesNotMatch(output, /LEFT|old-|other|made/);
});

test('reads both shapes of the answers, and a zone without a schema', async () => {
  const { calls } = await run([
    ok({ schemas: LIST.slice(0, 1) }),
    ok({ schema: { schema_id: 'made' } }),
    ok(),
  ]);
  assert.deepEqual(calls, ['GET', 'POST', 'DELETE /old-1']);
  assert.deepEqual((await run([ok([]), ok({ schema_id: 'made' })])).outcome, {
    deleted: 0,
    left: 0,
  });
});

test('an upload that fails deletes nothing', async () => {
  for (const [name, answer] of Object.entries({
    'a refusal': refused(400, [{ code: 21_000, message: PLANTED }]),
    'success with an error status': () =>
      Response.json({ success: true, result: { schema_id: 'made' } }, { status: 500 }),
    'a page in place of JSON': () => new Response(PLANTED, { status: 502 }),
    'no answer': () => {
      throw new Error(PLANTED);
    },
    'no id': ok({}),
    'nothing at all': ok(null),
    // No sign that a new one is there, and the next step would delete this one
    'the id of an earlier schema': ok({ schema_id: 'old-2' }),
    'the id of another schema': ok({ schema_id: 'other' }),
  })) {
    const { calls, outcome, output } = await run([ok(LIST), answer]);
    assert.ok(outcome instanceof Error, name);
    assert.deepEqual(calls, ['GET', 'POST'], name);
    assert.doesNotMatch(output, new RegExp(`${PLANTED}|${TOKEN}|old-|other`), name);
  }
});

test('without a list of schemas nothing is uploaded', async () => {
  for (const answer of [refused(403, []), ok(null), ok({ schemas: 'none' })]) {
    const { calls, outcome } = await run([answer]);
    assert.ok(outcome instanceof Error);
    assert.deepEqual(calls, ['GET']);
  }
});

test('an earlier schema that stays is reported by status and code, and the rest still go', async () => {
  const { calls, outcome, output } = await run([
    ok(LIST),
    ok({ schema_id: 'made' }),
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
