/**
 * The write operations refuse what they do not know: a field of a body or a
 * form, and a query parameter. The text is shared with the MCP tools
 * (`shared/src/unknown-fields.ts`).
 */
import {
  droppedFields,
  isRecord,
  ROUTE_FIELDS_SET_BY_SERVER,
  UNKNOWN_FIELD,
  unknownFieldsIn,
  unknownFieldsText,
} from '@bifrost/shared';
import type { Context, MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import { normalizePath } from '../kv/lookup';
import type { AppEnv } from '../types';
import { CodedHTTPException } from './coded-http-exception';

/** The machine code of a field that is known and cannot be read as it was sent. */
export const INVALID_FIELD = 'INVALID_FIELD';
const invalid = (message: string) =>
  new CodedHTTPException(400, INVALID_FIELD, `${message} Nothing was changed.`);
const unknown = (names: readonly string[], kind?: string) =>
  new CodedHTTPException(400, UNKNOWN_FIELD, unknownFieldsText(names, kind));

/**
 * Refuse `body` when it is an object with a field that is not in `known` (a
 * schema's `shape`). Anything but an object is left to the caller's validation.
 */
export function refuseUnknownFields(body: unknown, known: Readonly<Record<string, unknown>>): void {
  if (!isRecord(body)) return;
  const names = Object.keys(body).filter(name => !Object.hasOwn(known, name));
  if (names.length > 0) throw unknown(names);
}

/** Refuse what a strict schema did not know, before its other issues are reported. */
export function refuseUnknownIn(error: z.ZodError, at?: string): void {
  const names = unknownFieldsIn(error, at);
  if (names.length > 0) throw unknown(names);
}

/** Refuse a body with a nested field its schema does not know and left out. */
export function refuseDroppedFields(sent: unknown, parsed: unknown): void {
  const names = droppedFields(sent, parsed);
  if (names.length > 0) throw unknown(names);
}

const SET_BY_SERVER: ReadonlySet<string> = new Set(ROUTE_FIELDS_SET_BY_SERVER);
/** The fields of a stored QR code the Worker sets itself. */
const QR_SET_BY_SERVER: ReadonlySet<string> = new Set(['createdAt', 'updatedAt', 'createdBy']);

/**
 * What a write reads of a link as a caller sent it, so that one can be read and
 * sent back whole. Left out are the fields the Worker sets itself, and `domain`
 * and, on an update, `path` when they name the very link the request acts on
 * (`at`; a move has two paths). From here on they are as if they had not been
 * sent. Another domain or path is `refused`: ignoring it would read as a write
 * that was made there. Anything but an object is handed back as it is.
 */
export function linkAsSent(
  sent: unknown,
  at: { domain: string; paths?: readonly string[] },
): { link: unknown; refused?: string } {
  if (!isRecord(sent)) return { link: sent };
  const link: Record<string, unknown> = Object.fromEntries(
    Object.entries(sent).filter(([name]) => !SET_BY_SERVER.has(name)),
  );
  if (Object.hasOwn(link, 'domain')) {
    if (link['domain'] !== at.domain) {
      return { link, refused: 'domain is not the domain of this request.' };
    }
    delete link['domain'];
  }
  if (at.paths !== undefined && Object.hasOwn(link, 'path')) {
    // Compared as the request's own path is read: another spelling of it is the same link
    const named = typeof link['path'] === 'string' ? normalizePath(link['path']) : null;
    if (!at.paths.some(path => normalizePath(path) === named)) {
      return {
        link,
        refused: 'path is not the path of this link. To move a link, use a migrate.',
      };
    }
    delete link['path'];
  }
  return { link };
}

/** {@link linkAsSent}, with another domain or path refused at once. */
export function readLink(sent: unknown, at: { domain: string; paths?: readonly string[] }) {
  const { link, refused } = linkAsSent(sent, at);
  if (refused !== undefined) throw invalid(refused);
  return link;
}

/**
 * The same for a QR code: without the fields the Worker sets, and without
 * `domain` and, on an update, `id` when they name the very code.
 */
export function readQr(sent: unknown, at: { domain: string; id?: string }): unknown {
  if (!isRecord(sent)) return sent;
  const code: Record<string, unknown> = Object.fromEntries(
    Object.entries(sent).filter(([name]) => !QR_SET_BY_SERVER.has(name)),
  );
  for (const [name, value] of Object.entries(at)) {
    if (!Object.hasOwn(code, name)) continue;
    if (code[name] !== value) throw invalid(`${name} is not the ${name} of this QR code.`);
    delete code[name];
  }
  return code;
}

/** What a form or a query string may carry. */
interface KnownNames {
  /** Every name that is read. */
  known: readonly string[];
  /** The ones that are `true` or `false`, and nothing else. */
  flags?: readonly string[];
  /** The ones that may be given more than once. */
  repeatable?: readonly string[];
}

/**
 * Refuse an unknown name, a name given twice (one of the two would be ignored),
 * or a flag that is neither `true` nor `false` (it would count as `false`).
 */
function refuseUnknownNames(
  sent: ReadonlyMap<string, readonly unknown[]>,
  { known, flags = [], repeatable = [] }: KnownNames,
  kind: 'field' | 'query parameter',
): void {
  const names = [...sent.keys()].filter(name => !known.includes(name));
  if (names.length > 0) throw unknown(names, kind);
  for (const [name, values] of sent) {
    if (values.length > 1 && !repeatable.includes(name)) {
      throw invalid(`${name} was sent more than once.`);
    }
    if (flags.includes(name) && values[0] !== 'true' && values[0] !== 'false') {
      throw invalid(`${name} must be true or false.`);
    }
  }
}

/** A field of a form; a list only for a `repeatable` one that was sent twice. */
type FormFields = Record<string, string | File | (string | File)[]>;

/**
 * The form of a write, refused when it carries what it does not know, or a field
 * of the wrong kind: text sent as a file would be left out, and so would a file
 * sent as text (`files` names the file fields).
 */
export async function readKnownForm(
  c: Context<AppEnv>,
  form: KnownNames & { files: readonly string[] },
): Promise<FormFields> {
  let fields: FormFields;
  try {
    fields = await c.req.parseBody({ all: true });
  } catch (error) {
    // The parser's own refusal, such as a part without a name
    if (!(error instanceof TypeError)) throw error;
    throw invalid('The form cannot be read.');
  }
  const sent = new Map(Object.entries(fields).map(([name, value]) => [name, [value].flat()]));
  refuseUnknownNames(sent, form, 'field');
  for (const [name, values] of sent) {
    const isFile = form.files.includes(name);
    if (values.some(value => value instanceof File !== isFile)) {
      throw invalid(`${name} must be ${isFile ? 'a file' : 'text, not a file'}.`);
    }
  }
  return fields;
}

/** Longer than any empty body, and all that is read of one that is not. */
const EMPTY_BODY_MAX_BYTES = 16;

/**
 * Refuse a body sent to a write that reads none. Blank text and `{}` set
 * nothing, and general JSON clients send them, so they pass.
 */
async function refuseBody(request: Request): Promise<void> {
  const body = request.body as ReadableStream<Uint8Array> | null;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let read = 0;
  let text = '';
  while (read <= EMPTY_BODY_MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    read += value.byteLength;
    text += decoder.decode(value.subarray(0, EMPTY_BODY_MAX_BYTES + 1), { stream: true });
  }
  void reader.cancel().catch(() => {});
  if (read <= EMPTY_BODY_MAX_BYTES && /^\s*(?:\{\s*\})?\s*$/.test(text)) return;
  throw invalid('This operation takes no request body.');
}

/**
 * The query parameters a write knows, and with `noBody` that it reads no body:
 * the first middleware of every Admin API write (`test/routes/unknown-fields.test.ts`
 * walks the router's table, so a new write fails there until it has one). The
 * fields of a body are checked where it is read.
 */
export function knownRequest(
  known: readonly string[] = [],
  options: { noBody?: boolean } = {},
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const query = new URL(c.req.url).searchParams;
    const sent = new Map([...query.keys()].map(name => [name, query.getAll(name)]));
    refuseUnknownNames(sent, { known }, 'query parameter');
    if (options.noBody) await refuseBody(c.req.raw);
    await next();
  };
}
