/**
 * The MCP dispatcher (v1.38.0): JSON-RPC arguments are read as unknown and
 * validated with each tool's shared schema before a handler runs; nothing is
 * cast and a refused call reaches no client method.
 */
import { DeleteRouteInputSchema, type EdgeRouterClient, toolDefinitions } from '@bifrost/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callTool, isKnownTool } from './dispatch';
import { AUDIT_FAILURE_TEXT } from './tools/analytics';
import { NO_DOMAIN_ERROR } from './tools/domain';

const DOMAIN = 'links.example.com';

let client: EdgeRouterClient;
let calls: Array<{ method: string; args: unknown[] }>;

beforeEach(() => {
  calls = [];
  // Any client method a handler reaches is recorded and resolves with nothing
  client = new Proxy(
    {},
    {
      get: (_target, method) => {
        if (typeof method !== 'string' || method === 'then') return undefined;
        return vi.fn<(...args: unknown[]) => Promise<unknown>>(async (...args) => {
          calls.push({ method, args });
          return method === 'listRoutes' ? [] : undefined;
        });
      },
    },
  ) as EdgeRouterClient;
});

describe('callTool validates the raw arguments with the shared schema', () => {
  it.each([
    ['get_route', { path: 42, domain: DOMAIN }],
    ['delete_route', { path: ['/x'], domain: DOMAIN }],
    ['toggle_route', { path: '/x', enabled: 'maybe', domain: DOMAIN }],
    ['create_route', { path: '/x', type: 'script', target: 'x', domain: DOMAIN }],
    [
      'create_route',
      { path: '/x', type: 'r2', target: 'a.pdf', domain: DOMAIN, previewMode: 'automatic' },
    ],
    ['update_route', { path: '/x', domain: DOMAIN, previewMode: 'picture' }],
    ['migrate_route', { oldPath: '/a', newPath: 7, domain: DOMAIN }],
    ['get_qr', { id: 5, domain: DOMAIN }],
    ['list_objects', { bucket: 'not-a-bucket' }],
  ])('refuses %s with a non-conforming argument, sending nothing', async (name, args) => {
    const result = await callTool(client, name, args);
    expect(result).toMatch(new RegExp(`^Error: invalid arguments for ${name}: `));
    expect(calls).toEqual([]);
  });

  it('names the failing field', async () => {
    expect(await callTool(client, 'get_route', { path: 42, domain: DOMAIN })).toMatch(
      /^Error: invalid arguments for get_route: path: /,
    );
  });

  it('keeps the actionable no-domain error, before any other check', async () => {
    for (const args of [undefined, null, 'x', {}, { path: 42 }, { domain: '' }]) {
      expect(await callTool(client, 'list_routes', args)).toBe(NO_DOMAIN_ERROR);
    }
    expect(await callTool(client, 'transfer_route', { path: '/x', from_domain: DOMAIN })).toMatch(
      /transfer_route is missing to_domain/,
    );
    expect(calls).toEqual([]);
  });

  it('answers a whitespace-only domain with the no-domain error, not the enum error', async () => {
    for (const domain of [' ', '   ', '\t\n']) {
      expect(await callTool(client, 'list_routes', { domain })).toBe(NO_DOMAIN_ERROR);
    }
    expect(
      await callTool(client, 'transfer_route', { path: '/x', from_domain: ' ', to_domain: DOMAIN }),
    ).toMatch(/transfer_route is missing from_domain\./);
    expect(calls).toEqual([]);
  });

  it('passes a padded domain on unchanged, so the schema still refuses it', async () => {
    expect(await callTool(client, 'list_routes', { domain: ` ${DOMAIN} ` })).toMatch(
      /^Error: invalid arguments for list_routes: domain: /,
    );
    expect(calls).toEqual([]);
  });

  it('runs the handler with the parsed arguments', async () => {
    await callTool(client, 'delete_route', {
      path: '/p?x',
      domain: DOMAIN,
      recover_invalid: 'true',
    });
    expect(calls).toEqual([
      { method: 'deleteRoute', args: ['/p?x', DOMAIN, { recoverInvalid: true }] },
    ]);
    calls = [];
    await callTool(client, 'list_routes', { domain: DOMAIN, search: 'promo' });
    expect(calls).toEqual([{ method: 'listRoutes', args: [DOMAIN, 'promo'] }]);
  });

  it('an ordinary delete still takes the route-path rules', async () => {
    expect(await callTool(client, 'delete_route', { path: '/p?x', domain: DOMAIN })).toMatch(
      /^Error: invalid arguments for delete_route: path: /,
    );
    expect(calls).toEqual([]);
  });

  it('throws for an unknown tool', async () => {
    await expect(callTool(client, 'drop_tables', {})).rejects.toThrow('Unknown tool: drop_tables');
    expect(isKnownTool('drop_tables')).toBe(false);
    expect(isKnownTool('__proto__')).toBe(false);
  });

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'a tool named %s, an inherited object member, is unknown and calls nothing',
    async name => {
      await expect(callTool(client, name, {})).rejects.toThrow(`Unknown tool: ${name}`);
      expect(calls).toEqual([]);
    },
  );

  it('every catalogue tool is dispatched', () => {
    const unknown = toolDefinitions.map(tool => tool.name).filter(name => !isKnownTool(name));
    expect(unknown).toEqual([]);
  });
});

/** A valid tool outcome: non-empty answer text. */
const isValidOutcome = (outcome: unknown): boolean =>
  typeof outcome === 'string' && outcome.length > 0;

/**
 * Registration parity (v1.50.0): every tool the catalogue advertises has a
 * dispatcher entry that RESOLVES to answer text when called with no arguments.
 * That answer may come from the entry's guard or schema (a tool that needs a
 * domain or other arguments stops there) or from its handler; an entry that
 * rejects, or resolves to anything but non-empty text, fails here. It does
 * not prove that each handler is reached: the per-tool suites do that.
 */
describe('every catalogue tool has a dispatcher entry that answers', () => {
  const failingClient = new Proxy(
    {},
    {
      get: () => async () => {
        throw new Error('stub client');
      },
    },
  ) as EdgeRouterClient;

  it.each(toolDefinitions.map(tool => tool.name))(
    'dispatches %s to an entry that resolves to answer text',
    async name => {
      const outcome: unknown = await callTool(failingClient, name, {});
      expect(isValidOutcome(outcome)).toBe(true);
      expect(outcome).not.toContain('Unknown tool');
    },
  );

  it('list_audit_logs needs no arguments, so its handler is reached and answers a fixed failure', async () => {
    expect(await callTool(failingClient, 'list_audit_logs', {})).toBe(
      AUDIT_FAILURE_TEXT.unreadable,
    );
  });

  it('the outcome check refuses what is not an outcome', () => {
    for (const bad of [undefined, null, '', 42, {}, { text: 'x' }]) {
      expect(isValidOutcome(bad)).toBe(false);
    }
    expect(isValidOutcome('Error: refused')).toBe(true);
  });
});

describe('delete_route catalogue and schema parity (v1.38.0)', () => {
  it('the catalogue advertises exactly the fields the schema reads', () => {
    const catalogue = toolDefinitions.find(tool => tool.name === 'delete_route');
    expect(Object.keys(catalogue?.inputSchema.properties ?? {}).toSorted()).toEqual(
      Object.keys(DeleteRouteInputSchema.shape).toSorted(),
    );
  });
});

/** The first value of `key` anywhere in the recorded client calls' arguments. */
function sentValue(key: string): unknown {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = visit(item);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (typeof value === 'object' && value !== null && !(value instanceof Uint8Array)) {
      if (Object.hasOwn(value, key)) return (value as Record<string, unknown>)[key];
      return visit(Object.values(value));
    }
    return undefined;
  };
  return visit(calls.map(call => call.args));
}

/**
 * Some MCP clients send every argument as a string. Before the dispatcher
 * validated arguments (v1.38.0) such numbers reached the query string and the
 * Worker coerced them; a stringified number or boolean is now parsed by the
 * tool schema itself (`mcpNumber`, `mcpBoolean`), never refused.
 */
describe('stringified numeric and boolean arguments keep working', () => {
  const CASES: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['get_analytics_summary', { days: '7' }, { days: 7 }],
    // The summary's filters (v1.47.0); a stringified flag is read as the flag
    [
      'get_analytics_summary',
      { country: 'SG', search: 'promo', include_monitoring: 'true' },
      { country: 'SG', search: 'promo', includeMonitoring: true },
    ],
    ['get_clicks', { days: '7', limit: '20', offset: '5' }, { days: 7, limit: 20, offset: 5 }],
    ['get_views', { days: '7', limit: '20', offset: '5' }, { days: 7, limit: 20, offset: 5 }],
    ['get_slug_stats', { slug: '/promo', domain: DOMAIN, days: '7' }, { days: 7 }],
    // The audit search (v1.50.0): whole numbers, read from decimal text too
    ['list_audit_logs', { days: '7', limit: '20', offset: '5' }, { days: 7, limit: 20, offset: 5 }],
    ['list_objects', { bucket: 'files', limit: '20' }, { limit: 20 }],
    ['list_qrs', { domain: DOMAIN, limit: '20', offset: '0' }, { limit: 20, offset: 0 }],
    ['get_route_qr', { domain: DOMAIN, path: '/promo', size: '512' }, { size: 512 }],
    [
      'create_route',
      {
        path: '/promo',
        type: 'redirect',
        target: 'https://example.net/',
        statusCode: '301',
        preserveQuery: 'false',
        preservePath: 'true',
        forceDownload: 'false',
        // The link-preview video size (v1.48.0), as decimal text
        previewVideoWidth: '1920',
        previewVideoHeight: ' 1080 ',
        showInGallery: 'true',
        galleryTitle: 'Promo',
        galleryFeatured: 'false',
        acknowledgeCredentialTarget: 'true',
        domain: DOMAIN,
      },
      {
        statusCode: 301,
        preserveQuery: false,
        preservePath: true,
        forceDownload: false,
        previewVideoWidth: 1920,
        previewVideoHeight: 1080,
        showInGallery: true,
        galleryFeatured: false,
        acknowledgeCredentialTarget: true,
      },
    ],
    [
      'update_route',
      {
        path: '/promo',
        statusCode: '308',
        preserveQuery: 'true',
        preservePath: 'false',
        forceDownload: 'true',
        previewVideoWidth: '640',
        previewVideoHeight: '360',
        showInGallery: 'false',
        galleryFeatured: 'true',
        acknowledgeCredentialTarget: 'false',
        domain: DOMAIN,
      },
      {
        statusCode: 308,
        preserveQuery: true,
        preservePath: false,
        forceDownload: true,
        previewVideoWidth: 640,
        previewVideoHeight: 360,
        showInGallery: false,
        galleryFeatured: true,
        acknowledgeCredentialTarget: false,
      },
    ],
    [
      'toggle_route',
      { path: '/promo', enabled: 'false', acknowledgeCredentialTarget: '1', domain: DOMAIN },
      { acknowledgeCredentialTarget: true },
    ],
    ['delete_route', { path: '/promo', domain: DOMAIN, recover_invalid: 'false' }, {}],
    [
      'transfer_route',
      {
        path: '/promo',
        from_domain: DOMAIN,
        to_domain: 'secondary.example.net',
        acknowledgeCredentialTarget: 'yes',
      },
      { acknowledgeCredentialTarget: true },
    ],
    ['get_object', { bucket: 'files', key: 'a.txt', metadata_only: 'true' }, {}],
    [
      'upload_object',
      { bucket: 'files', key: 'a.txt', content_base64: 'aGk=', overwrite: 'false' },
      { overwrite: false },
    ],
    ['update_qr', { id: 'promo', domain: DOMAIN, clearLinkedRoute: 'false' }, {}],
  ];

  it.each(CASES)('%s parses its stringified arguments', async (name, args, sent) => {
    const result = await callTool(client, name, args);
    expect(result).not.toMatch(/invalid arguments/);
    expect(calls.length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(sent)) expect(sentValue(key)).toBe(value);
  });

  it.each(['10', '10.0', ' 10 ', '+10', '010'])(
    'list_audit_logs reads the whole-number text %j as 10',
    async limit => {
      await callTool(client, 'list_audit_logs', { limit });
      expect(sentValue('limit')).toBe(10);
    },
  );

  it('reads the strings by value, never by truthiness', async () => {
    await callTool(client, 'toggle_route', { path: '/promo', enabled: 'false', domain: DOMAIN });
    expect(calls[0]?.args[1]).toBe(false);
    calls = [];
    await callTool(client, 'update_qr', { id: 'promo', domain: DOMAIN, clearLinkedRoute: 'false' });
    expect(sentValue('linkedRoute')).toBeUndefined();
    calls = [];
    await callTool(client, 'update_qr', { id: 'promo', domain: DOMAIN, clearLinkedRoute: 'true' });
    expect(sentValue('linkedRoute')).toBeNull();
  });

  it.each([
    ['get_clicks', { limit: '' }],
    ['get_clicks', { limit: 'twenty' }],
    ['get_clicks', { days: '7 days' }],
    ['get_clicks', { limit: '0x10' }],
    ['list_qrs', { domain: DOMAIN, limit: '1.5' }],
    ['list_audit_logs', { limit: '2.5' }],
    ['list_audit_logs', { offset: '10001' }],
    // A fraction too small for a double to hold is still a fraction: refused as written
    ['list_audit_logs', { limit: '100.000000000000001' }],
    ['list_audit_logs', { days: '365.00000000000001' }],
    ['list_audit_logs', { offset: '10000.0000000000001' }],
    ['get_route_qr', { domain: DOMAIN, path: '/promo', size: '99999' }],
    ['get_object', { bucket: 'files', key: 'a.txt', metadata_only: 'maybe' }],
  ])('still refuses %s %j, sending nothing', async (name, args) => {
    expect(await callTool(client, name, args)).toMatch(
      new RegExp(`^Error: invalid arguments for ${name}: `),
    );
    expect(calls).toEqual([]);
  });

  it('covers every numeric and boolean field the catalogue advertises', () => {
    const advertised = toolDefinitions.flatMap(tool =>
      Object.entries(tool.inputSchema.properties ?? {})
        .filter(([, field]) => ['number', 'integer', 'boolean'].includes(String(field.type)))
        .map(([field]) => `${tool.name}.${field}`),
    );
    const covered = new Set(
      CASES.flatMap(([name, args]) => Object.keys(args).map(key => `${name}.${key}`)),
    );
    expect(advertised.filter(field => !covered.has(field))).toEqual([]);
  });
});

describe('an argument the tool does not know', () => {
  const at = { domain: DOMAIN };
  const file = { bucket: 'files', key: 'a.txt' };
  const WRITES: Record<string, Record<string, unknown>> = {
    create_route: { ...at, path: '/a', type: 'redirect', target: 'https://example.org/' },
    update_route: { ...at, path: '/a', target: 'https://example.org/' },
    delete_route: { ...at, path: '/a' },
    toggle_route: { ...at, path: '/a', enabled: false },
    migrate_route: { ...at, oldPath: '/a', newPath: '/b' },
    transfer_route: { path: '/a', from_domain: DOMAIN, to_domain: 'secondary.example.net' },
    upload_object: { ...file, content_base64: 'YQ==' },
    delete_object: file,
    rename_object: { bucket: 'files', old_key: 'a.txt', new_key: 'b.txt' },
    move_object: { ...file, destination_bucket: 'assets' },
    update_object_metadata: { ...file, content_type: 'text/plain' },
    update_object_comment: { ...file, comment: 'x' },
    purge_cache: file,
    create_qr: { ...at, type: 'text', payload: { text: 'x' } },
    update_qr: { ...at, id: 'code', description: 'x' },
    delete_qr: { ...at, id: 'code' },
  };

  it('is tested for every tool that writes', () => {
    const writes = toolDefinitions
      .map(tool => tool.name)
      .filter(name => !/^(get|list)_/.test(name));
    expect(Object.keys(WRITES).toSorted()).toEqual(writes.toSorted());
  });

  it('purge_cache takes no read-only bucket and sends nothing', async () => {
    const answer = await callTool(client, 'purge_cache', { ...file, bucket: 'bifrost-backups' });
    expect(answer).toMatch(/^Error: invalid arguments for purge_cache: /);
    expect(calls).toEqual([]);
  });

  it.each(Object.entries(WRITES))('%s refuses it and sends nothing', async (name, args) => {
    expect(await callTool(client, name, { ...args, colour: 'red' })).toBe(
      `Error: invalid arguments for ${name}: Unknown argument: colour. Nothing was changed.`,
    );
    expect(calls).toEqual([]);
    // The same call without it goes out
    await callTool(client, name, args);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('is refused inside an argument too, and ignored by a tool that reads', async () => {
    const linkedRoute = { domain: DOMAIN, path: '/a', colour: 'red' };
    expect(await callTool(client, 'update_qr', { ...at, id: 'code', linkedRoute })).toContain(
      'Unknown argument: linkedRoute.colour.',
    );
    expect(calls).toEqual([]);
    await callTool(client, 'list_routes', { ...at, colour: 'red' });
    expect(calls).toHaveLength(1);
  });
});
