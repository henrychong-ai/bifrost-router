import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { unstable_readConfig } from 'wrangler';

/**
 * No `wrangler dev --remote` session binds a production resource (v1.51.7).
 *
 * `--remote` binds each KV, D1 and R2 binding's preview value and, where there
 * is none, the binding's own resource: for the top-level (production)
 * configuration, production itself, so a developer's session would write to
 * it. Every top-level binding must therefore have a preview value, and what
 * either environment gives `--remote` must never be a production resource.
 * `wrangler.toml` is read by Wrangler itself.
 */
const CONFIG = fileURLToPath(new URL('../wrangler.toml', import.meta.url));

/** The storage bindings, by the field each kind names its resource and its preview in. */
const KINDS = [
  { list: 'kv_namespaces', resource: 'id', preview: 'preview_id' },
  { list: 'd1_databases', resource: 'database_id', preview: 'preview_database_id' },
  { list: 'r2_buckets', resource: 'bucket_name', preview: 'preview_bucket_name' },
];

/** What is wrong with the two environments' bindings, one line each. */
function previewBindingProblems(production, development) {
  const problems = [];
  for (const { list, resource, preview } of KINDS) {
    const live = new Set(production[list].map(binding => binding[resource]));
    for (const binding of production[list]) {
      if (!binding[preview]) problems.push(`${binding.binding}: no ${preview}`);
      else if (live.has(binding[preview])) {
        problems.push(`${binding.binding}: ${preview} is a production resource`);
      }
    }
    for (const binding of development[list]) {
      if (live.has(binding[preview] ?? binding[resource])) {
        problems.push(`env.dev ${binding.binding}: binds a production resource`);
      }
    }
  }
  return problems;
}

describe('preview values of the storage bindings', () => {
  const production = unstable_readConfig({ config: CONFIG, env: '' });
  const development = unstable_readConfig({ config: CONFIG, env: 'dev' });

  test('wrangler.toml: every binding has one, and none is a production resource', () => {
    assert.ok(production.kv_namespaces.length > 0);
    assert.ok(production.d1_databases.length > 0);
    const problems = previewBindingProblems(production, development);
    assert.deepEqual(
      problems,
      [],
      `${problems.join('; ')}. Set the value in wrangler.toml: README.md, "Step 3: Configure wrangler.toml"`,
    );
  });

  test('a missing value and one that names a production resource are found', () => {
    const none = { kv_namespaces: [], d1_databases: [], r2_buckets: [] };
    const live = {
      kv_namespaces: [{ binding: 'ROUTES', id: 'kv' }],
      d1_databases: [{ binding: 'DB', database_id: 'db', preview_database_id: 'db-dev' }],
      r2_buckets: [
        { binding: 'FILES', bucket_name: 'files', preview_bucket_name: 'assets' },
        { binding: 'ASSETS', bucket_name: 'assets', preview_bucket_name: 'assets-dev' },
      ],
    };
    assert.deepEqual(previewBindingProblems(live, none), [
      'ROUTES: no preview_id',
      'FILES: preview_bucket_name is a production resource',
    ]);
    const dev = {
      kv_namespaces: [{ binding: 'ROUTES', id: 'kv-dev' }],
      d1_databases: [{ binding: 'DB', database_id: 'db' }],
      r2_buckets: [{ binding: 'FILES', bucket_name: 'files-dev', preview_bucket_name: 'files' }],
    };
    assert.deepEqual(previewBindingProblems(none, dev), []);
    assert.deepEqual(previewBindingProblems(live, dev).slice(1), [
      'env.dev DB: binds a production resource',
      'FILES: preview_bucket_name is a production resource',
      'env.dev FILES: binds a production resource',
    ]);
  });
});
