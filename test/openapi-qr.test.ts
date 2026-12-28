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
  nullable?: boolean;
  enum?: string[];
  const?: string;
  properties?: Record<string, Schema>;
  required?: string[];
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
  const { type, nullable, items, properties, oneOf = [], anyOf = [], ...rest } = resolve(schema);
  if (at) {
    const kinds = found.get(at) ?? new Set();
    found.set(at, kinds);
    if (type) kinds.add(type);
    // The Worker's schema writes this as one more kind
    if (nullable) kinds.add('null');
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

/**
 * The fields that each object under `schema` cannot do without, by its place (the body is
 * ''). Where a body has several forms, those that every form needs.
 */
function required(schema: Schema, at = '', found = new Map<string, string[]>()) {
  const { type, required: own = [], items, properties, oneOf, anyOf } = resolve(schema);
  if (type === 'object') {
    const before = found.get(at);
    found.set(at, before ? before.filter(name => own.includes(name)) : own);
  }
  for (const [name, field] of Object.entries(properties ?? {}))
    required(field, at ? `${at}.${name}` : name, found);
  if (items) required(items, `${at}[]`, found);
  for (const option of [...(oneOf ?? []), ...(anyOf ?? [])]) required(option, at, found);
  return found;
}
const needed = (schema: Schema) =>
  Object.fromEntries([...required(schema)].map(([at, names]) => [at, names.toSorted()]));
const inJson = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input' }) as Schema;
/** What a create says about the payload; an update leaves it to the type of the stored code. */
const ofPayload = <T>(all: Record<string, T>) =>
  Object.fromEntries(Object.entries(all).filter(([name]) => /^payload\b/.test(name)));

/** What the Worker takes. The document leaves the list of domains to the parameters. */
const taken = (schema: z.ZodType): Record<string, string[]> => ({
  ...listed(fields(inJson(schema))),
  'linkedRoute.domain': ['string'],
});

describe('OpenAPI: the bodies of a QR code', () => {
  const created = taken(CreateQRInputSchema);

  it('create names each field that the Worker takes, and no other', () => {
    expect(created).toHaveProperty(['payload.phones[].number'], ['string']);
    expect(created).toHaveProperty(['design.logoDataUri'], ['string']);
    expect(listed(fields(bodyOf('/api/qr', 'post')))).toEqual(created);
  });

  it('update names each of them too, and no id', () => {
    const updated = { ...taken(UpdateQRInputSchema), ...ofPayload(created) };
    expect(listed(fields(bodyOf('/api/qr/{id}', 'put')))).toEqual(updated);
    expect([...Object.keys(updated), 'id'].toSorted()).toEqual(Object.keys(created).toSorted());
  });

  it('says of the same fields that they cannot be left out', () => {
    const create = needed(inJson(CreateQRInputSchema));
    expect(create).toMatchObject({
      '': ['payload', 'type'],
      payload: [],
      design: [],
      'payload.phones[]': ['number', 'type'],
      linkedRoute: ['domain', 'path'],
    });
    expect(needed(bodyOf('/api/qr', 'post'))).toEqual(create);
    expect(needed(bodyOf('/api/qr/{id}', 'put'))).toEqual({
      ...needed(inJson(UpdateQRInputSchema)),
      ...ofPayload(create),
    });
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
