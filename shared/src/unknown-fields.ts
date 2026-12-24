/**
 * A write refuses a field it does not know. Ignoring one carries the request out
 * as if the caller had not sent it: a mistyped `forceDownlaod` made a link that
 * opens in the browser and answered "created". One text for every write,
 * whether a strict schema finds the field (`unknownFieldsIn`), a handler does
 * (`src/utils/known-fields.ts`), or an MCP tool (`unknownArgumentsIn`).
 */
import type { z } from 'zod';
import { isRecord } from './guards.js';

/** The machine code of the refusal. */
export const UNKNOWN_FIELD = 'UNKNOWN_FIELD';

/**
 * The fields of a stored link the Worker sets itself. A write ignores them,
 * whatever their value, so that a link can be read and sent back whole.
 */
export const ROUTE_FIELDS_SET_BY_SERVER = [
  'createdAt',
  'updatedAt',
  'previewImageWidth',
  'previewImageHeight',
  'galleryNote',
] as const;

/** How many names a refusal lists, and how long each may be. */
const NAMES_LISTED = 5;
const NAME_MAX_LENGTH = 64;

/** Every UTF-16 unit but printable ASCII, so that no hidden or look-alike character is shown. */
const NOT_PRINTABLE_ASCII = /[^\x20-\x7e]/g;

/** A name as the refusal prints it: as it is, or as JSON in printable ASCII when it is no ordinary name. */
const printed = (name: string): string =>
  /^[\w.[\]-]{1,64}$/.test(name)
    ? name
    : JSON.stringify(name.slice(0, NAME_MAX_LENGTH)).replaceAll(
        NOT_PRINTABLE_ASCII,
        unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`,
      );

/** `Unknown field: forceDownlaod. Nothing was changed.` */
export function unknownFieldsText(names: readonly string[], kind = 'field'): string {
  const listed = names.slice(0, NAMES_LISTED).map(printed).join(', ');
  const more = names.length > NAMES_LISTED ? ` and ${names.length - NAMES_LISTED} more` : '';
  return `Unknown ${kind}${names.length === 1 ? '' : 's'}: ${listed}${more}. Nothing was changed.`;
}

/** The field `name` inside the one at `at`: `payload.phones[0].kind`. */
const fieldAt = (at: string, name: PropertyKey): string =>
  typeof name === 'number' ? `${at}[${name}]` : at === '' ? String(name) : `${at}.${String(name)}`;

/**
 * The unknown fields a strict schema found, or none. Asked before any other
 * issue is reported: a mistyped required field is two issues, and its name says
 * more than what is missing. `at` is where the parsed value is in the body.
 */
export const unknownFieldsIn = (error: z.ZodError, at = ''): string[] =>
  error.issues.flatMap(issue =>
    issue.code === 'unrecognized_keys'
      ? issue.keys.map(key => [...issue.path, key].reduce<string>(fieldAt, at))
      : [],
  );

/** Deeper than any body or argument here, and far from the end of the stack. */
const DEPTH_MAX = 10;

/**
 * The fields of `sent` that a schema left out of `parsed`: `design.colour`. It
 * looks into objects, not into lists, and names an object more than
 * `DEPTH_MAX` levels down as unknown instead of looking into it.
 */
export function droppedFields(sent: unknown, parsed: unknown, at = '', depth = 0): string[] {
  if (!isRecord(sent) || !isRecord(parsed)) return [];
  if (depth > DEPTH_MAX) return [at];
  return Object.entries(sent).flatMap(([name, value]) => {
    const path = fieldAt(at, name);
    return Object.hasOwn(parsed, name)
      ? droppedFields(value, parsed[name], path, depth + 1)
      : [path];
  });
}

/** An MCP tool that only reads; every other tool writes. */
const READ_TOOL = /^(?:get|list)_/;

/**
 * Why a call of an MCP tool that writes is refused for arguments its schema does
 * not know, or undefined. The schema leaves such a name out, so the API would
 * never see it and the tool would write without it. `sent` and `parsed` are the
 * arguments before and after.
 */
export function unknownArgumentsIn(
  tool: string,
  sent: unknown,
  parsed: unknown,
): string | undefined {
  if (READ_TOOL.test(tool)) return undefined;
  const names = droppedFields(sent, parsed);
  return names.length > 0 ? unknownFieldsText(names, 'argument') : undefined;
}
