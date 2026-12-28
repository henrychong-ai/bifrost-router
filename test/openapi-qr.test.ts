/**
 * The hand-maintained OpenAPI document names the fields of a QR code that the Worker
 * takes, those inside the payload and the design included, with their kinds. It states no
 * limits: where API Shield checks requests against it, a refusal there gives no reason, and
 * a logo is long.
 */
import { CreateQRInputSchema, UpdateQRInputSchema } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import openapiSource from '../openapi/bifrost-api.yaml?raw';

interface Schema {
  $ref?: string;
  type?: string;
  enum?: string[];
  const?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  oneOf?: Schema[];
  anyOf?: Schema[];
}
const document = parse(openapiSource) as {
  paths: Record<
    string,
    Record<string, { requestBody: { content: Record<string, { schema: Schema }> } }>
  >;
  components: { schemas: Record<string, Schema> };
};
const resolve = (schema: Schema): Schema =>
  schema.$ref ? (document.components.schemas[schema.$ref.split('/').at(-1) ?? ''] ?? {}) : schema;
const bodyOf = (path: string, method: string): Schema =>
  resolve(document.paths[path]?.[method]?.requestBody.content['application/json']?.schema ?? {});

/** Every field under `schema`, as `design.fg`, with its kind and the values it may have. */
function fields(schema: Schema, at = '', found = new Map<string, Set<string>>()) {
  const { type, items, properties, oneOf = [], anyOf = [], ...rest } = resolve(schema);
  if (at) {
    const kinds = found.get(at) ?? new Set();
    found.set(at, kinds);
    // `null` is the one thing the two write differently
    if (type && type !== 'null') kinds.add(type);
    const values = rest.enum ?? (rest.const === undefined ? [] : [rest.const]);
    for (const value of values) kinds.add(`"${value}"`);
  }
  for (const [name, field] of Object.entries(properties ?? {}))
    fields(field, at ? `${at}.${name}` : name, found);
  if (items) fields(items, `${at}[]`, found);
  for (const option of [...oneOf, ...anyOf]) fields(option, at, found);
  return found;
}
const listed = (found: Map<string, Set<string>>) =>
  Object.fromEntries([...found].map(([name, kinds]) => [name, [...kinds].toSorted()]));

/** What the Worker takes. The document leaves the list of domains to the parameters. */
const taken = (schema: z.ZodType): Record<string, string[]> => ({
  ...listed(fields(z.toJSONSchema(schema, { io: 'input' }) as Schema)),
  'linkedRoute.domain': ['string'],
});

describe('OpenAPI: the bodies of a QR code', () => {
  const created = taken(CreateQRInputSchema);

  it('create names each field that the Worker takes, and no other', () => {
    expect(created).toHaveProperty(['payload.phones[].number'], ['string']);
    expect(created).toHaveProperty(['design.logoDataUri'], ['string']);
    expect(listed(fields(bodyOf('/api/qr', 'post')))).toEqual(created);
  });

  it('update too: the same fields but the id', () => {
    const { id: _id, ...rest } = created;
    expect(Object.keys(taken(UpdateQRInputSchema)).filter(name => !name.includes('.'))).toEqual(
      expect.arrayContaining(Object.keys(rest).filter(name => !/[.[]/.test(name))),
    );
    expect(listed(fields(bodyOf('/api/qr/{id}', 'put')))).toEqual(rest);
  });

  it('states no limit that would be checked before the Worker', () => {
    for (const body of [bodyOf('/api/qr', 'post'), bodyOf('/api/qr/{id}', 'put')]) {
      const whole = JSON.stringify(body, (_key, value: Schema) =>
        value?.$ref ? resolve(value) : value,
      );
      expect(whole).toContain('logoDataUri');
      expect(whole).not.toMatch(
        /"(?:maxLength|minLength|pattern|format|maximum|minimum|maxItems)"/,
      );
      // The Worker names an unknown field in its refusal
      expect(whole).not.toContain('"additionalProperties"');
    }
  });
});
