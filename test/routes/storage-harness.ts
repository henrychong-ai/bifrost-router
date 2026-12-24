/** What the tests of the storage writes share: one keyed caller, and a bucket another writer steps into. */
import { env } from 'cloudflare:test';
import type { R2ObjectInfo } from '@bifrost/shared';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import { createSettlingExecutionContext } from '../helpers';

export const files = env.FILES_BUCKET;

/** What a storage answer holds, success or refusal: its code, and its sentence as `error`. */
export interface Answer {
  status: number;
  success: boolean;
  code?: string;
  error?: string;
  data?: R2ObjectInfo;
}

/** `bucket`, with some of its methods replaced. */
export function bucketWith(methods: Partial<R2Bucket>, bucket: R2Bucket = files): R2Bucket {
  return new Proxy(bucket, {
    get(target, property) {
      const own: unknown = Reflect.get(methods, property);
      if (own !== undefined) return own;
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export async function call(
  path: string,
  init: RequestInit = {},
  bindings: Partial<Bindings> = {},
): Promise<Answer> {
  const headers = new Headers(init.headers);
  headers.set('X-Admin-Key', 'test-api-key-12345');
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(
    new Request(`https://bifrost.example.com/api/storage/files/${path}`, { ...init, headers }),
    {
      ...env,
      ADMIN_API_DOMAIN: 'bifrost.example.com',
      R2_COPY_SIZE_LIMIT_MB: '1',
      ...bindings,
    } as unknown as Bindings,
    ctx,
  );
  const text = await response.text();
  // A refusal without a code is answered as its plain text
  const { message, ...answer } = (
    text.startsWith('{') ? JSON.parse(text) : { success: false, error: text }
  ) as Omit<Answer, 'status'> & { message?: string };
  await settled();
  // A coded refusal holds its code in `error` and its sentence in `message`
  return message === undefined
    ? { status: response.status, ...answer }
    : { status: response.status, ...answer, code: answer.error ?? '', error: message };
}

export const putJson = (body: unknown): RequestInit => ({
  method: 'PUT',
  body: JSON.stringify(body),
});

export function uploadOf(
  key: string,
  content: string,
  fields: Record<string, string> = {},
): RequestInit {
  const form = new FormData();
  form.set('file', new File([content], 'upload', { type: fields['type'] ?? '' }));
  form.set('key', key);
  for (const [name, value] of Object.entries(fields)) if (name !== 'type') form.set(name, value);
  return { method: 'POST', body: form };
}
export const replace = (key: string, content: string, fields: Record<string, string> = {}) =>
  uploadOf(key, content, { overwrite: 'true', ...fields });

export const textAt = async (key: string) => (await files.get(key))?.text() ?? null;
export const versionOf = async (key: string) => (await files.head(key))?.version ?? 'none';
/** A rename of `a.txt`, and a move of it to another bucket and key. */
export const copies = [
  {
    write: 'rename',
    path: 'rename',
    body: { oldKey: 'a.txt', newKey: 'b.txt' },
    target: files,
    names: ['a.txt', 'b.txt'],
  },
  {
    write: 'move',
    path: 'move',
    body: { key: 'a.txt', destinationBucket: 'assets', destinationKey: 'b.txt' },
    target: env.ASSETS_BUCKET,
    names: ['files/a.txt', 'assets/b.txt'],
  },
] as const;

/** The audit row of the write, its details parsed. */
export const recorded = async () => {
  const { results } = await env.DB.prepare(
    'SELECT details FROM audit_logs ORDER BY id DESC LIMIT 1',
  ).all<{ details: string }>();
  return JSON.parse(results[0]?.details ?? 'null') as Record<string, unknown> | null;
};
/** The notes of `a.txt` and `b.txt` in `files`, and of `b.txt` in `assets`. */
export async function notes() {
  const { results } = await env.DB.prepare(
    'SELECT bucket, key, comment FROM file_comments ORDER BY bucket, key',
  ).all<{ bucket: string; key: string; comment: string }>();
  return Object.fromEntries(results.map(row => [`${row.bucket}/${row.key}`, row.comment]));
}
/** A note last edited long ago. */
export const oldNote = (key: string, comment: string, bucket = 'files') =>
  env.DB.prepare(
    "INSERT INTO file_comments (bucket, key, comment, updated_by, updated_at) VALUES (?, ?, ?, 'u', 1)",
  )
    .bind(bucket, key, comment)
    .run();
/** The database, failing every read of a note. */
export const notesUnreadable = new Proxy(env.DB, {
  get(db, property) {
    if (property === 'prepare') {
      return (query: string) => {
        if (/^select .*file_comments/i.test(query)) throw new Error('D1_ERROR: overloaded');
        return db.prepare(query);
      };
    }
    const value: unknown = Reflect.get(db, property);
    return typeof value === 'function' ? value.bind(db) : value;
  },
});

/** A storage or database call that fails. */
export const down = async () => {
  throw new Error('We encountered an internal error. Please try again.');
};
export const editNote = (key: string, comment: string | null, extra = {}) =>
  call(`comment/${key}`, putJson({ comment, ...extra }));

/** `act` runs before the next note statement that starts with `verb` reaches the database. */
export function beforeNote(verb: RegExp, act: () => Promise<unknown>): D1Database {
  let armed = true;
  const step = async () => {
    if (!armed) return;
    armed = false;
    await act();
  };
  return new Proxy(env.DB, {
    get(db, property) {
      if (property === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          await step();
          return db.batch(statements);
        };
      }
      if (property === 'prepare') {
        return (query: string) => {
          const statement = db.prepare(query);
          if (!verb.test(query) || !query.includes('file_comments')) return statement;
          return {
            bind: (...values: unknown[]) => {
              const bound = statement.bind(...values);
              // The batch above gets the real statement
              const run = bound.run.bind(bound);
              const first = bound.first.bind(bound) as () => Promise<unknown>;
              return Object.assign(bound, {
                run: async () => {
                  await step();
                  return run();
                },
                first: async () => {
                  await step();
                  return first();
                },
              });
            },
          };
        };
      }
      const value: unknown = Reflect.get(db, property);
      return typeof value === 'function' ? value.bind(db) : value;
    },
  });
}

/** Reads `a.txt` for the copy; the other writer steps in once it is read. */
export const afterRead = (act: () => Promise<unknown>): Partial<R2Bucket> => ({
  get: (async (key: string) => {
    const found = await files.get(key);
    await act();
    return found;
  }) as R2Bucket['get'],
});

/** Deletes `a.txt` for the move; the other writer steps in once it is gone. */
export const afterDelete = (act: () => Promise<unknown>): Partial<R2Bucket> => ({
  delete: (async (key: string) => {
    await files.delete(key);
    await act();
  }) as R2Bucket['delete'],
});

/** `DB`, whose note statements that start with `verb` fail when run on their own. */
export const failingNote = (verb: RegExp, DB: D1Database = env.DB): D1Database =>
  new Proxy(DB, {
    get(db, property) {
      if (property === 'prepare') {
        return (query: string) => {
          const statement = db.prepare(query);
          if (!verb.test(query) || !query.includes('file_comments')) return statement;
          return {
            bind: (...values: unknown[]) =>
              Object.assign(statement.bind(...values), { run: down, first: down }),
          };
        };
      }
      const value: unknown = Reflect.get(db, property);
      return typeof value === 'function' ? value.bind(db) : value;
    },
  });

/** A database that applies the next note write, a batch or one that starts with `verb`, and then fails. */
export const answerLost = (verb: RegExp): D1Database =>
  new Proxy(env.DB, {
    get(db, property) {
      if (property === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          await db.batch(statements);
          return down();
        };
      }
      if (property === 'prepare') {
        return (query: string) => {
          const statement = db.prepare(query);
          if (!verb.test(query) || !query.includes('file_comments')) return statement;
          return {
            bind: (...values: unknown[]) => {
              const bound = statement.bind(...values);
              const applied = async () => {
                await bound.all();
                return down();
              };
              return Object.assign(statement.bind(...values), { run: applied, first: applied });
            },
          };
        };
      }
      const value: unknown = Reflect.get(db, property);
      return typeof value === 'function' ? value.bind(db) : value;
    },
  });

/** The bucket's `delete`, failing; `applied` says whether R2 did it all the same. */
export const failingDelete = (applied: boolean): R2Bucket['delete'] =>
  (async (key: string) => {
    if (applied) await files.delete(key);
    throw new Error('We encountered an internal error. Please try again.');
  }) as R2Bucket['delete'];

/** Holds the other writer right after its delete, until `release`. */
export const heldDelete = () => {
  const reached = Promise.withResolvers<void>();
  const hold = Promise.withResolvers<void>();
  const bindings = {
    FILES_BUCKET: bucketWith(
      afterDelete(async () => {
        reached.resolve();
        await hold.promise;
      }),
    ),
  };
  return { bindings, reached: reached.promise, release: hold.resolve };
};
