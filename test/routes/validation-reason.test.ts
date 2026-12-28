/**
 * A route write that the schema refuses says why in `message`, the one text that the
 * dashboard and the MCP tools show; `details` keeps every reason.
 */
import { env } from 'cloudflare:test';
import {
  MAX_WILDCARD_DEPTH,
  ROUTE_PATH_TOO_DEEP_MESSAGE,
  readErrorEnvelope,
  SUPPORTED_DOMAINS,
} from '@bifrost/shared';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminRoutes } from '../../src/routes/admin';
import type { AppEnv } from '../../src/types';
import { clearAllRoutes, seedRoute } from '../helpers';

/** A domain of this copy, whatever a fork calls its own. */
const [DOMAIN] = SUPPORTED_DOMAINS;
const DEEP = `${'/a'.repeat(MAX_WILDCARD_DEPTH + 1)}/*`;
const TARGET = 'https://example.com/';
const STAMP = 'expectedUpdatedAt must be the route updatedAt (a non-negative integer)';

const app = new Hono<AppEnv>().route('/api', adminRoutes);

const send = (method: string, path: string, body: unknown) =>
  app.fetch(
    new Request(`https://example.com/api/routes${path}`, {
      method,
      headers: { 'X-Admin-Key': 'test-api-key-12345', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { ...env, ADMIN_API_DOMAIN: 'example.com' },
  );

const CREATE = `?domain=${DOMAIN}`;
const UPDATE = `?domain=${DOMAIN}&path=/old`;
const MOVE = `/migrate?domain=${DOMAIN}&oldPath=/old&newPath=/new`;

beforeEach(async () => {
  await clearAllRoutes();
  await seedRoute(
    { path: '/old', type: 'redirect', target: TARGET, enabled: true, createdAt: 1, updatedAt: 1 },
    DOMAIN,
  );
});

describe('a refused route write gives its first reason in `message`', () => {
  it.each<[string, string, string, unknown, string | RegExp]>([
    // The dashboard's form does not check the depth itself
    [
      'create, a rule of the route',
      'POST',
      CREATE,
      { path: DEEP, type: 'redirect', target: TARGET },
      ROUTE_PATH_TOO_DEEP_MESSAGE,
    ],
    [
      'create, a wrong type',
      'POST',
      CREATE,
      { path: '/x', type: 'page', target: TARGET },
      /^type: /,
    ],
    ['create, a missing field', 'POST', CREATE, { path: '/x', type: 'redirect' }, /^target: /],
    [
      'create, a text of the wrong form',
      'POST',
      CREATE,
      { path: 'x', type: 'redirect', target: TARGET },
      'path: Invalid string: must start with "/"',
    ],
    ['create, no object', 'POST', CREATE, null, /^Invalid input: expected object/],
    ['update', 'PUT', UPDATE, { statusCode: 200 }, /^statusCode: /],
    ['update, the stamp', 'PUT', UPDATE, { enabled: true, expectedUpdatedAt: 'x' }, STAMP],
    ['move with an edit', 'POST', MOVE, { enabled: 'yes' }, /^enabled: /],
    ['move, the stamp', 'POST', MOVE, { expectedUpdatedAt: -1 }, STAMP],
    ['transfer', 'POST', '/transfer', { path: '/old', fromDomain: DOMAIN }, /^toDomain: /],
  ])('%s', async (_name, method, path, body, reason) => {
    const response = await send(method, path, body);
    expect(response.status).toBe(400);
    const answer = await response.json<{ message: string; details: { message: string }[] }>();
    expect(answer).toMatchObject({ success: false, error: 'Validation failed' });
    expect(answer.message).toMatch(reason);
    expect(answer.message.endsWith(answer.details[0]?.message ?? '-')).toBe(true);
    // What the dashboard shows, and no code: nothing reads it as another refusal
    expect(readErrorEnvelope(answer)).toMatchObject({ text: answer.message, code: undefined });
  });
});
