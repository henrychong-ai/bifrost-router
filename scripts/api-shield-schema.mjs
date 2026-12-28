import { parse } from 'yaml';

/**
 * Cloudflare's limit for all enabled schemas of a zone together, on the smallest plan
 * (https://developers.cloudflare.com/api-shield/plans/). During an upload the new schema
 * stands beside the one it replaces, so twice its size has to fit.
 */
export const SMALLEST_PLAN_BYTES = 200 * 1024;

/** The keys that only explain: no request is checked against them. */
const NOTES = new Set(['description', 'summary', 'example', 'examples', 'externalDocs']);
/** The keys whose own keys are names: a field called `description` is no note. */
const NAMED = new Set([
  'callbacks',
  'content',
  'encoding',
  'headers',
  'links',
  'mapping',
  'parameters',
  'paths',
  'properties',
  'requestBodies',
  'responses',
  'schemas',
  'scopes',
  'securitySchemes',
  'variables',
]);
/** The keys whose value is data, taken as it is. */
const DATA = new Set(['default', 'enum', 'required']);

function withoutNotes(node, isNamed) {
  if (Array.isArray(node)) return node.map(item => withoutNotes(item, false));
  if (typeof node !== 'object' || node === null) return node;
  const kept = {};
  for (const [key, value] of Object.entries(node)) {
    if (isNamed) kept[key] = withoutNotes(value, false);
    else if (DATA.has(key)) kept[key] = value;
    else if (!NOTES.has(key)) kept[key] = withoutNotes(value, NAMED.has(key));
    // OpenAPI asks every response for one
    if (key === 'responses' && !isNamed) {
      for (const response of Object.values(kept[key])) {
        if (!Object.hasOwn(response, '$ref')) response.description = '';
      }
    }
  }
  return kept;
}

/** `source` parsed. What the parser says about a fault quotes the line, so only its place is passed on. */
function read(source) {
  let place;
  try {
    return parse(source);
  } catch (error) {
    place = error?.linePos?.[0];
  }
  throw new Error(
    `The schema cannot be read as YAML${place ? `: line ${place.line}, column ${place.col}` : ''}`,
  );
}

/**
 * The OpenAPI document `source` (YAML or JSON) as it is uploaded: compact JSON without the
 * texts for readers, which are most of it. What a request is checked against is the same.
 */
export function schemaToUpload(source) {
  return JSON.stringify(withoutNotes(read(source), false));
}
