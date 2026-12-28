#!/usr/bin/env node

/**
 * Upload OpenAPI schema to Cloudflare API Shield (Schema Validation).
 *
 * Cloudflare has no in-place update for schemas, so the workflow is:
 *   1. List the schemas and find the earlier ones by name (duplicates from
 *      manual uploads too)
 *   2. Upload the current spec as a new schema, without the texts for readers
 *      (scripts/api-shield-schema.mjs)
 *   3. See that Cloudflare has it, and enabled
 *   4. Delete the earlier ones, only now: when anything before fails, no schema
 *      is deleted
 *
 * Cloudflare allows several active schemas. For an operation that both hold the
 * newer one applies; one that only an earlier schema holds is checked by it until
 * it is deleted. For that moment both count towards the plan's limits, on the Free plan
 * 5 enabled schemas of 200 KiB together.
 *
 * The output holds no text and no id from an answer, because a pipeline's log has
 * more readers than the zone: a failure is the request, the HTTP status and
 * Cloudflare's numeric codes.
 *
 * Required environment variables:
 *   CLOUDFLARE_API_TOKEN  - API token with "API Gateway > Edit" zone permission
 *   CLOUDFLARE_ZONE_ID    - Zone ID for API Shield uploads
 *
 * Usage:
 *   node scripts/upload-api-shield.mjs [path-to-spec]
 *   Default spec path: openapi/bifrost-api.yaml
 *
 * Exit code: 0 when the new schema is in place and enabled, also when an earlier one could
 * not be deleted (API_SHIELD_OLD_SCHEMA_LEFT); 1 when it is not.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { schemaToUpload } from './api-shield-schema.mjs';
import { startedDirectly } from './started-directly.mjs';

const API_BASE = 'https://api.cloudflare.com/client/v4';
const SCHEMAS = '/schema_validation/schemas';
const SCHEMA_NAME = 'bifrost-api';
// A manual upload is named after its file
const NAMES = [SCHEMA_NAME, `${SCHEMA_NAME}.yaml`];

const isId = value => typeof value === 'string' && value !== '';

/** What holds after a failure, and what to do: no more than is known. */
export const AFTER = {
  unchanged: 'Nothing was changed: the zone has the schemas it had.',
  refused: `Nothing was changed: the zone has the schemas it had. A plan can have no room for the new schema beside the earlier ones (Free: 5 enabled schemas of 200 KiB together, as Cloudflare measures them). Then an enabled one has to go before this can succeed. That is for you to decide: from then until the new one is stored, nothing checks the operations that only the one you delete holds.`,
  unknown:
    'No schema was deleted, but the new one may be stored beside the earlier ones, or not be enabled. Run this script again: it tries to replace all of them.',
};

/** An error with what holds after it, one of {@link AFTER}. */
const failure = (message, after) => Object.assign(new Error(message), { after });

/**
 * One request. A failure is an `Error` whose message holds nothing of the answer but
 * numbers; `refused` when Cloudflare said no, which an outage does not.
 */
async function cloudflare({ token, zoneId, fetch }, method, path, body) {
  const label = `${method} ${path.replace(/(\/schemas\/).+/, '$1{id}')}`;
  const init = {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  };
  // GET and DELETE send no body at all, rather than an undefined one.
  if (body) init.body = JSON.stringify(body);
  let res;
  try {
    res = await fetch(`${API_BASE}/zones/${zoneId}${path}`, init);
  } catch {
    throw new Error(`Cloudflare API error (${label}): no answer`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success !== true) {
    const errors = Array.isArray(data?.errors) ? data.errors : [];
    const codes = errors.map(error => error?.code).filter(Number.isSafeInteger);
    const error = new Error(
      `Cloudflare API error (${label}): HTTP ${res.status}${codes.length > 0 ? `, code ${codes.join(', ')}` : ''}`,
    );
    error.refused = res.status >= 400 && res.status < 500 && data?.success === false;
    throw error;
  }
  return data.result;
}

/** Every schema of the zone. */
async function listSchemas(api) {
  const listed = await cloudflare(api, 'GET', `${SCHEMAS}?omit_source=true`);
  const all = Array.isArray(listed) ? listed : listed?.schemas;
  if (!Array.isArray(all)) throw new Error('Cloudflare answered without a list of schemas');
  return all;
}

/**
 * Stores `source`, an OpenAPI document, as the zone's schema, then deletes the earlier
 * ones. Throws while nothing has been deleted, with what holds then in `after`; a failed
 * delete is reported and counted.
 */
export async function replaceSchema({ token, zoneId, source, fetch, log, warn }) {
  const api = { token, zoneId, fetch };
  const upload = schemaToUpload(source);

  log('🔍 Looking for existing API Shield schemas...');
  const all = await listSchemas(api).catch(error => {
    throw failure(error.message, AFTER.unchanged);
  });
  const earlier = all.filter(schema => NAMES.includes(schema?.name) && isId(schema.schema_id));
  log(`   Found ${earlier.length} earlier schema(s) out of ${all.length} total.`);

  log(`📤 Uploading the new schema (${(Buffer.byteLength(upload) / 1024).toFixed(1)} KiB)...`);
  const answer = await cloudflare(api, 'POST', SCHEMAS, {
    kind: 'openapi_v3',
    name: SCHEMA_NAME,
    source: upload,
    validation_enabled: true,
  }).catch(error => {
    throw failure(error.message, error.refused ? AFTER.refused : AFTER.unknown);
  });
  const created = answer?.schema ?? answer;
  const newId = created?.schema_id;
  // Not known to be there, or one of those that would go next: so none goes
  if (!isId(newId) || all.some(schema => schema?.schema_id === newId)) {
    throw failure('Cloudflare answered the upload without the id of a new schema', AFTER.unknown);
  }
  // An answer may leave this out: then the zone's list says it
  const isEnabled =
    created.validation_enabled ??
    (
      await listSchemas(api).catch(error => {
        throw failure(error.message, AFTER.unknown);
      })
    ).find(schema => schema?.schema_id === newId)?.validation_enabled;
  if (isEnabled !== true) {
    throw failure('Cloudflare does not say that the new schema is enabled', AFTER.unknown);
  }
  log('✅ API Shield schema uploaded and enabled');

  let left = 0;
  for (const schema of earlier) {
    try {
      await cloudflare(api, 'DELETE', `${SCHEMAS}/${encodeURIComponent(schema.schema_id)}`);
    } catch (error) {
      left += 1;
      warn(`⚠️  API_SHIELD_OLD_SCHEMA_LEFT: ${error.message}`);
    }
  }
  if (earlier.length > 0) {
    log(`🗑️  Deleted ${earlier.length - left} of ${earlier.length} earlier schema(s).`);
  }
  if (left > 0) {
    warn(
      '   The new schema applies. The next run tries again to delete what is left; until then it still checks the operations that only it holds.',
    );
  }
  return { deleted: earlier.length - left, left };
}

async function main() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const zoneId = process.env.CLOUDFLARE_ZONE_ID;
  if (!token || !zoneId) {
    console.error('❌ Missing required env vars: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID');
    process.exit(1);
  }

  const specPath = resolve(process.argv[2] || 'openapi/bifrost-api.yaml');
  let source;
  try {
    source = readFileSync(specPath, 'utf-8');
  } catch {
    console.error(`❌ Cannot read spec file: ${specPath}`);
    process.exit(1);
  }

  try {
    await replaceSchema({ token, zoneId, source, fetch, log: console.log, warn: console.error });
  } catch (error) {
    console.error(`❌ ${error.message}`);
    console.error(`   ${error.after ?? AFTER.unchanged}`);
    process.exit(1);
  }
}

if (startedDirectly(import.meta.url)) await main();
