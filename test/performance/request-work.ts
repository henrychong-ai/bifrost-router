import { vi } from 'vitest';
import { type Hold, recordRounds } from './rounds';

/**
 * Counts what one request to the Worker does outside its own code:
 * every call to a binding, the edge cache or another server, in rounds (rounds.ts).
 * The number of rounds before the response is the number of times the visitor waits
 * for storage.
 */

type Bindings = Record<string, unknown>;

interface Worker {
  fetch(request: Request, env: never, ctx: ExecutionContext): Response | Promise<Response>;
}

export interface RequestWork {
  /** The rounds before the response: what the visitor waits for. */
  waits: string[][];
  /** The rounds after it, handed to `waitUntil`. */
  background: string[][];
  /** How often a value read from KV was parsed as JSON. */
  parses: number;
  response: Response;
}

/** What a call is about: its key, the path of its URL, or nothing. */
function subject(argument: unknown): string {
  if (argument instanceof Request) return ` ${argument.url}`;
  if (argument instanceof URL) return ` ${argument.href}`;
  if (Array.isArray(argument)) return ` [${argument.join(', ')}]`;
  return typeof argument === 'string' ? ` ${argument}` : '';
}

/** The statement's kind and table, such as `insert link_clicks`. */
function statementLabel(sql: string): string {
  const [, verb, table] = /^\s*(\w+)[\s\S]*?\b(?:into|from|update)\s+"?(\w+)/i.exec(sql) ?? [];
  return verb ? `${verb.toLowerCase()} ${table}` : sql;
}

/** Short names in the record; any other binding is recorded under its own. */
const SHORT_NAMES: Readonly<Record<string, string>> = {
  ROUTES: 'kv',
  FILES_BUCKET: 'r2',
};

/** The bindings, each call of which is held; `readValues` collects the texts they return. */
function recordedBindings(bindings: Bindings, hold: Hold, readValues: Set<string>): Bindings {
  const recorded = (name: string, binding: object) =>
    new Proxy(binding, {
      get(target, property) {
        const member = Reflect.get(target, property, target) as unknown;
        if (typeof member !== 'function') return member;
        return (...args: unknown[]) =>
          hold(`${name} ${String(property)}${subject(args[0])}`, async () => {
            const value = (await Reflect.apply(member, target, args)) as unknown;
            if (typeof value === 'string') readValues.add(value);
            return value;
          });
      },
    });

  // Every statement succeeds and finds nothing: only that it was sent is of interest
  const statement = (sql: string): object => {
    const run = () =>
      hold(`d1 ${statementLabel(sql)}`, () => ({ success: true, results: [], meta: {} }));
    return { bind: () => statement(sql), run, all: run, first: run, raw: run };
  };

  const env: Bindings = {};
  for (const [name, binding] of Object.entries(bindings)) {
    env[name] =
      typeof binding === 'object' && binding !== null
        ? recorded(SHORT_NAMES[name] ?? name, binding)
        : binding;
  }
  env['DB'] = { prepare: statement };
  return env;
}

/** Answers one request with the calls to `bindings`, `caches.default` and `fetch` recorded. */
export async function recordRequest(
  worker: Worker,
  request: Request,
  bindings: Bindings,
): Promise<RequestWork> {
  const readValues = new Set<string>();
  const cache = caches.default;
  const [match, put] = [cache.match.bind(cache), cache.put.bind(cache)];
  const parse = JSON.parse.bind(JSON);
  let parses = 0;
  const spies = [
    vi.spyOn(cache, 'match'),
    vi.spyOn(cache, 'put'),
    vi.spyOn(globalThis, 'fetch'),
    vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      if (readValues.has(text)) parses += 1;
      return parse(text, reviver) as unknown;
    }),
  ] as const;

  try {
    const { answer, ...rounds } = await recordRounds(async (hold, later) => {
      const [cacheMatch, cachePut, fetch] = spies;
      cacheMatch.mockImplementation(
        key => hold('cache match', () => match(key)) as ReturnType<typeof match>,
      );
      cachePut.mockImplementation(
        (key, response) => hold('cache put', () => put(key, response)) as Promise<void>,
      );
      fetch.mockImplementation(
        input =>
          hold(`fetch${subject(input)}`, () => new Response('upstream')) as Promise<Response>,
      );
      const ctx = {
        waitUntil: later,
        passThroughOnException: () => {},
        props: {},
      } as unknown as ExecutionContext;
      return worker.fetch(request, recordedBindings(bindings, hold, readValues) as never, ctx);
    });
    return { ...rounds, parses, response: answer };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}
