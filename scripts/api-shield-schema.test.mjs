/** What is uploaded to API Shield: small enough to stand beside the schema it replaces, and checking the same. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { SMALLEST_PLAN_BYTES, schemaToUpload } from './api-shield-schema.mjs';

const source = readFileSync(resolve(import.meta.dirname, '../openapi/bifrost-api.yaml'), 'utf8');
const document = parse(source);
const uploaded = JSON.parse(schemaToUpload(source));

test('two of them fit the smallest plan', () => {
  assert.ok(2 * Buffer.byteLength(schemaToUpload(source)) < SMALLEST_PLAN_BYTES);
});

/**
 * What OpenAPI 3.0 has for readers only. Written out here, not taken from the script: a key
 * that it drops wrongly has to fail.
 */
const ANNOTATIONS = ['description', 'summary', 'example', 'examples', 'externalDocs'];

/** Whether the keys at `path` are names that the document chose. */
const isNamed = path =>
  /(?:^|\/)(?:properties|schemas|parameters|responses|paths)$/.test(path) &&
  !/(?:^|\/)(?:properties|schemas)\/(?:properties|schemas|parameters|responses|paths)$/.test(path);

test('only texts are missing: every path, parameter, field and rule is there', () => {
  const compare = (from, to, path) => {
    if (typeof from !== 'object' || from === null) {
      // The one text that OpenAPI asks for is there, and empty
      if (/\/responses\/[^/]+\/description$/.test(path)) assert.equal(to, '', path);
      else assert.equal(to, from, path);
      return;
    }
    for (const key of Object.keys(to)) assert.ok(Object.hasOwn(from, key), `${path}/${key}`);
    for (const [key, value] of Object.entries(from)) {
      const at = `${path}/${key}`;
      if (Object.hasOwn(to, key)) compare(value, to[key], at);
      else {
        assert.ok(!isNamed(path), at);
        assert.ok(ANNOTATIONS.includes(key), at);
      }
    }
  };
  compare(document, uploaded, '');
  // Fields that share their name with a text
  for (const name of ['CreateQrInput', 'UpdateQrInput']) {
    assert.deepEqual(uploaded.components.schemas[name].properties.description, { type: 'string' });
  }
});

test('tells a text from a field, a value and a reference, whatever its name', () => {
  const small = schemaToUpload(`
info: { title: T, version: '1', description: gone }
paths:
  /description:
    summary: gone
    post:
      parameters: [{ name: example, in: query, description: gone, example: gone }]
      responses:
        '200': { description: gone, content: { application/json: { schema: {}, examples: { a: {} } } } }
        '404': { $ref: '#/components/responses/summary' }
components:
  responses:
    summary: { description: gone }
  schemas:
    description:
      description: gone
      required: [description]
      default: { description: kept }
      enum: [{ summary: kept }]
      properties:
        description: { type: string, description: gone }
        properties: { type: object, description: gone, properties: { example: { type: number } } }
`);
  assert.deepEqual(JSON.parse(small), {
    info: { title: 'T', version: '1' },
    paths: {
      '/description': {
        post: {
          parameters: [{ name: 'example', in: 'query' }],
          responses: {
            200: { content: { 'application/json': { schema: {} } }, description: '' },
            404: { $ref: '#/components/responses/summary' },
          },
        },
      },
    },
    components: {
      responses: { summary: { description: '' } },
      schemas: {
        description: {
          required: ['description'],
          default: { description: 'kept' },
          enum: [{ summary: 'kept' }],
          properties: {
            description: { type: 'string' },
            properties: { type: 'object', properties: { example: { type: 'number' } } },
          },
        },
      },
    },
  });
});

test('a document that cannot be read is named by its place, never by its text', () => {
  for (const [text, place] of [
    ['openapi: 3.0.3\ninfo: "planted-text\n', / line \d+, column \d+$/],
    ['openapi: 3.0.3\n  planted-text: [\n', / line \d+, column \d+$/],
    // The parser gives no place for this one
    ['info: *planted-text\n', /cannot be read as YAML$/],
  ]) {
    assert.throws(
      () => schemaToUpload(text),
      error => {
        assert.match(error.message, place);
        assert.doesNotMatch(`${error.stack}${error.cause ?? ''}`, /planted/);
        return true;
      },
    );
  }
});
