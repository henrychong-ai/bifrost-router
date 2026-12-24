/**
 * Shared set-up of the link-gallery tests: three gallery domains, as an
 * operator would name them, the real migration, and calls through the whole
 * Worker.
 */
import { env } from 'cloudflare:test';
import migration from '../../drizzle/0014_link_galleries.sql?raw';
import worker from '../../src/index';
import type { Bindings } from '../../src/types';
import { useGalleries } from '../gallery-config';
import { createSettlingExecutionContext } from '../helpers';

export const DOMAIN = 'links.example.com';
export const GALLERIES = [DOMAIN, 'user1.example.com', 'user2.example.com'];
useGalleries(...GALLERIES);
export const ADMIN_HOST = 'bifrost.example.com';
export const API_KEY = 'test-api-key-12345'; // gitleaks:allow

/** The statements of the migration file, its comment lines left out. */
export const migrationStatements = (migration as string)
  .split('\n')
  .filter(line => !line.startsWith('--'))
  .join('\n')
  .split(';')
  .map(statement => statement.trim())
  .filter(Boolean);

export async function freshGalleryTables(): Promise<void> {
  await env.DB.prepare('DROP TABLE IF EXISTS gallery_links').run();
  await env.DB.prepare('DROP TABLE IF EXISTS gallery_settings').run();
  for (const statement of migrationStatements) await env.DB.prepare(statement).run();
}

export interface Row {
  domain: string;
  path: string;
  listed: number;
  waiting: number;
  title: string;
  description: string | null;
  link_group: string;
  kind: string;
  featured: number;
  version: number;
}
export async function rowOf(path: string, domain = DOMAIN): Promise<Row | null> {
  return env.DB.prepare('SELECT * FROM gallery_links WHERE domain = ? AND path = ?')
    .bind(domain, path)
    .first<Row>();
}
export async function listedPaths(domain = DOMAIN): Promise<string[]> {
  const { results } = await env.DB.prepare(
    'SELECT path FROM gallery_links WHERE domain = ? AND listed = 1 ORDER BY path',
  )
    .bind(domain)
    .all<{ path: string }>();
  return results.map(row => row.path);
}

export interface Answer {
  success: boolean;
  error?: string;
  code?: string;
  message?: string;
  data?: Record<string, unknown>;
  details?: unknown;
}

/** A request through the whole Worker, its background work done before it is answered. */
export async function fetchSettled(request: Request, bindings: Bindings): Promise<Response> {
  const { ctx, settled } = createSettlingExecutionContext();
  const response = await worker.fetch(request, bindings, ctx);
  const body = await response.arrayBuffer();
  await settled();
  return new Response(body.byteLength > 0 ? body : null, response);
}

/** Call the Admin API with the admin key, as the dashboard's proxy does. */
export async function call(
  method: string,
  path: string,
  body?: unknown,
  options: { env?: Partial<Bindings>; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Answer; response: Response }> {
  const response = await fetchSettled(
    new Request(`https://${ADMIN_HOST}/api${path}`, {
      method,
      headers: {
        'CF-Connecting-IP': '203.0.113.7',
        'X-Admin-Key': API_KEY,
        'Tailscale-User-Login': 'owner@example.com',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...options.headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { ...env, ADMIN_API_DOMAIN: ADMIN_HOST, ...options.env } as Bindings,
  );
  const text = await response.clone().text();
  return {
    status: response.status,
    body: (text.startsWith('{') ? JSON.parse(text) : { success: response.ok }) as Answer,
    response,
  };
}

export const link = (overrides: Record<string, unknown> = {}) => ({
  path: '/onboarding',
  type: 'redirect',
  target: 'https://forms.example.com/hidden-target',
  showInGallery: true,
  galleryTitle: 'Onboarding pack',
  ...overrides,
});
export const create = (route: Record<string, unknown>, domain = DOMAIN) =>
  call('POST', `/routes?domain=${domain}`, route);
export const update = (path: string, patch: Record<string, unknown>, options = {}) =>
  call('PUT', `/routes?domain=${DOMAIN}&path=${encodeURIComponent(path)}`, patch, options);

/** A D1 binding on which every statement fails, as in an outage. */
export const brokenDb = {
  prepare() {
    throw new Error('D1_ERROR: unavailable');
  },
  batch() {
    throw new Error('D1_ERROR: unavailable');
  },
} as unknown as D1Database;

const never = () => new Promise<never>(() => {});

/** D1 on which statements that name `table` never answer; `seen` hears of every statement. */
export const hangingOn = (table: string, seen: (sql: string) => void = () => {}): D1Database =>
  new Proxy(env.DB, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== 'function') return value;
      if (property !== 'prepare') return value.bind(target);
      return (sql: string) => {
        seen(sql);
        if (!sql.includes(table)) return target.prepare(sql);
        const statement = { bind: () => statement, all: never, raw: never, run: never };
        return statement;
      };
    },
  });

/** D1 on which statements that name `table` fail. */
export const failingOn = (table: string): D1Database =>
  new Proxy(env.DB, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== 'function') return value;
      if (property !== 'prepare') return value.bind(target);
      return (sql: string) => {
        if (sql.includes(table)) throw new Error('D1_ERROR: unavailable');
        return target.prepare(sql);
      };
    },
  });
