import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  droppedFields,
  unknownArgumentsIn,
  unknownFieldsIn,
  unknownFieldsText,
} from './unknown-fields.js';

describe('the refusal text', () => {
  it('names one field, or five and how many more', () => {
    expect(unknownFieldsText(['a'])).toBe('Unknown field: a. Nothing was changed.');
    expect(unknownFieldsText(['a', 'b[0].c-d'], 'argument')).toBe(
      'Unknown arguments: a, b[0].c-d. Nothing was changed.',
    );
    expect(unknownFieldsText(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe(
      'Unknown fields: a, b, c, d, e and 2 more. Nothing was changed.',
    );
  });

  it('prints a name that is no ordinary one as JSON, short and in plain characters', () => {
    expect(unknownFieldsText(['a\nb'])).toContain('"a\\nb"');
    expect(unknownFieldsText(['a\u202eb'])).toContain('"a\\u202eb"');
    expect(unknownFieldsText(['x'.repeat(5000)]).length).toBeLessThan(120);
  });
});

describe('what a schema left out', () => {
  it('is found in objects at every level, not in lists', () => {
    const sent = { a: 1, b: { c: 1, d: 2 }, e: [{ f: 1 }] };
    expect(droppedFields(sent, { a: 1, b: { c: 1 }, e: [{}] })).toEqual(['b.d']);
    expect(droppedFields(sent, sent)).toEqual([]);
    expect(droppedFields('text', {})).toEqual([]);
  });

  it('ends at a depth nothing here has', () => {
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 5000; i += 1) deep = { a: deep };
    expect(droppedFields(deep, deep)).toEqual(['a.a.a.a.a.a.a.a.a.a.a']);
  });

  it('is named by a strict schema with its place', () => {
    const schema = z
      .object({ phones: z.array(z.object({ number: z.string() }).strict()) })
      .strict();
    const { error } = schema.safeParse({ phones: [{ number: '1', kind: 'x' }], extra: 1 });
    expect(error && unknownFieldsIn(error, 'payload').toSorted()).toEqual([
      'payload.extra',
      'payload.phones[0].kind',
    ]);
  });
});

it('only the tools that write refuse an argument they do not know', () => {
  expect(unknownArgumentsIn('create_route', { path: '/a', colour: 1 }, { path: '/a' })).toBe(
    'Unknown argument: colour. Nothing was changed.',
  );
  expect(
    unknownArgumentsIn('get_route', { path: '/a', colour: 1 }, { path: '/a' }),
  ).toBeUndefined();
  expect(unknownArgumentsIn('list_routes', { colour: 1 }, {})).toBeUndefined();
});
