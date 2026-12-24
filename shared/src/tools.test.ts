import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { QRLinkedRouteInputSchema } from './qr.js';
import {
  ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION,
  ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH,
  AuditActionSchema,
  AuditSourceSchema,
  ListAuditLogsInputSchema,
  RECOVER_INVALID_DESCRIPTION,
} from './schemas.js';
import {
  analyticsTools,
  getToolDefinition,
  getToolsByCategory,
  qrTools,
  routeTools,
  storageTools,
  toClaudeTools,
  toMCPTools,
  toolCategories,
  toolDefinitions,
} from './tools.js';
import { SUPPORTED_DOMAINS } from './types.js';

describe('tools', () => {
  describe('toolDefinitions', () => {
    it('contains all route, analytics, and storage tools', () => {
      expect(toolDefinitions.length).toBe(
        routeTools.length + analyticsTools.length + storageTools.length + qrTools.length,
      );
    });

    it('has all expected route tools', () => {
      const names = toolDefinitions.map(t => t.name);
      expect(names).toContain('list_routes');
      expect(names).toContain('get_route');
      expect(names).toContain('create_route');
      expect(names).toContain('update_route');
      expect(names).toContain('delete_route');
      expect(names).toContain('toggle_route');
      expect(names).toContain('migrate_route');
      expect(names).toContain('transfer_route');
    });

    it('has all expected analytics tools', () => {
      const names = toolDefinitions.map(t => t.name);
      expect(names).toContain('get_analytics_summary');
      expect(names).toContain('get_clicks');
      expect(names).toContain('get_views');
      expect(names).toContain('get_slug_stats');
      expect(names).toContain('list_audit_logs');
    });

    it('each tool has required fields', () => {
      for (const tool of toolDefinitions) {
        expect(tool.name).toBeDefined();
        expect(tool.description).toBeDefined();
        expect(tool.inputSchema).toBeDefined();
        expect(tool.inputSchema.type).toBe('object');
        expect(tool.inputSchema.properties).toBeDefined();
      }
    });
  });

  describe('getToolDefinition', () => {
    it('returns tool by name', () => {
      const tool = getToolDefinition('list_routes');
      expect(tool).toBeDefined();
      expect(tool?.name).toBe('list_routes');
    });

    it('returns undefined for unknown tool', () => {
      expect(getToolDefinition('unknown_tool')).toBeUndefined();
    });
  });

  describe('toMCPTools', () => {
    it('returns all tools in MCP format', () => {
      const mcpTools = toMCPTools();
      expect(mcpTools.length).toBe(toolDefinitions.length);

      // MCP uses inputSchema (camelCase)
      for (const tool of mcpTools) {
        expect(tool.inputSchema).toBeDefined();
      }
    });
  });

  describe('toClaudeTools', () => {
    it('returns all tools in Claude API format', () => {
      const claudeTools = toClaudeTools();
      expect(claudeTools.length).toBe(toolDefinitions.length);

      // Claude API uses input_schema (snake_case)
      for (const tool of claudeTools) {
        expect(tool.input_schema).toBeDefined();
        expect(tool.inputSchema).toBeUndefined();
      }
    });
  });

  describe('toolCategories', () => {
    it('maps route tools correctly', () => {
      expect(toolCategories.list_routes).toBe('route');
      expect(toolCategories.get_route).toBe('route');
      expect(toolCategories.create_route).toBe('route');
      expect(toolCategories.update_route).toBe('route');
      expect(toolCategories.delete_route).toBe('route');
      expect(toolCategories.toggle_route).toBe('route');
      expect(toolCategories.migrate_route).toBe('route');
    });

    it('maps analytics tools correctly', () => {
      expect(toolCategories.get_analytics_summary).toBe('analytics');
      expect(toolCategories.get_clicks).toBe('analytics');
      expect(toolCategories.get_views).toBe('analytics');
      expect(toolCategories.get_slug_stats).toBe('analytics');
      expect(toolCategories.list_audit_logs).toBe('analytics');
    });

    it('maps storage tools correctly', () => {
      expect(toolCategories.list_buckets).toBe('storage');
      expect(toolCategories.list_objects).toBe('storage');
      expect(toolCategories.get_object_meta).toBe('storage');
      expect(toolCategories.get_object).toBe('storage');
      expect(toolCategories.upload_object).toBe('storage');
      expect(toolCategories.delete_object).toBe('storage');
      expect(toolCategories.rename_object).toBe('storage');
      expect(toolCategories.update_object_metadata).toBe('storage');
    });
  });

  describe('getToolsByCategory', () => {
    it('returns route tools', () => {
      const tools = getToolsByCategory('route');
      expect(tools.length).toBe(routeTools.length);
      for (const tool of tools) {
        expect(toolCategories[tool.name]).toBe('route');
      }
    });

    it('returns analytics tools', () => {
      const tools = getToolsByCategory('analytics');
      expect(tools.length).toBe(analyticsTools.length);
      for (const tool of tools) {
        expect(toolCategories[tool.name]).toBe('analytics');
      }
    });

    it('returns storage tools', () => {
      const tools = getToolsByCategory('storage');
      expect(tools.length).toBe(storageTools.length);
      for (const tool of tools) {
        expect(toolCategories[tool.name]).toBe('storage');
      }
    });
  });

  describe('routeTools', () => {
    it('contains all route tools', () => {
      expect(routeTools.length).toBeGreaterThan(0);
      for (const tool of routeTools) {
        expect(toolCategories[tool.name]).toBe('route');
      }
    });
  });

  describe('analyticsTools', () => {
    it('contains all analytics tools', () => {
      expect(analyticsTools.length).toBeGreaterThan(0);
      for (const tool of analyticsTools) {
        expect(toolCategories[tool.name]).toBe('analytics');
      }
    });
  });

  describe('storageTools', () => {
    it('contains all storage tools', () => {
      expect(storageTools.length).toBe(11);
      for (const tool of storageTools) {
        expect(toolCategories[tool.name]).toBe('storage');
      }
    });

    it('has all expected storage tools', () => {
      const names = storageTools.map(t => t.name);
      expect(names).toContain('list_buckets');
      expect(names).toContain('list_objects');
      expect(names).toContain('get_object_meta');
      expect(names).toContain('get_object');
      expect(names).toContain('upload_object');
      expect(names).toContain('delete_object');
      expect(names).toContain('rename_object');
      expect(names).toContain('move_object');
      expect(names).toContain('update_object_metadata');
      expect(names).toContain('purge_cache');
    });
  });

  describe('v1.30.0 catalog pins', () => {
    it('exposes exactly 30 tools (8 route + 5 analytics + 11 storage + 6 qr; list_audit_logs since v1.50.0)', () => {
      expect(toolDefinitions.length).toBe(30);
      expect(routeTools.length).toBe(8);
      expect(analyticsTools.length).toBe(5);
      expect(storageTools.length).toBe(11);
      expect(qrTools.length).toBe(6);
    });

    it('names the new v1.30.0 tools explicitly', () => {
      const names = toolDefinitions.map(t => t.name);
      expect(names).toContain('update_object_comment');
      for (const qrTool of [
        'list_qrs',
        'get_qr',
        'create_qr',
        'update_qr',
        'delete_qr',
        'get_route_qr',
      ]) {
        expect(names).toContain(qrTool);
      }
    });
  });
});

/**
 * v1.35.0 domain contract, pinned catalog-side.
 *
 * There is no hosted MCP server in this repo and the stdio server's low-level
 * `Server` validates nothing, so the JSON-Schema catalog is what a client
 * actually sees: it is the only machine-readable half of the contract, and the
 * handler guards (mcp/src/tools/routes.no-domain.test.ts) are the enforcement.
 * These assertions keep the two halves from drifting apart.
 */
describe('v1.35.0 domain contract (catalog)', () => {
  /** 7 route + 6 QR + get_slug_stats. */
  const REQUIRED_DOMAIN_TOOLS = [
    'list_routes',
    'get_route',
    'create_route',
    'update_route',
    'delete_route',
    'toggle_route',
    'migrate_route',
    'list_qrs',
    'get_qr',
    'create_qr',
    'update_qr',
    'delete_qr',
    'get_route_qr',
    'get_slug_stats',
  ] as const;

  /** The only four tools where an omitted domain means "all domains" (list_audit_logs since v1.50.0). */
  const OPTIONAL_DOMAIN_TOOLS = [
    'get_analytics_summary',
    'get_clicks',
    'get_views',
    'list_audit_logs',
  ] as const;

  it('pins the split at 14 required and 4 optional', () => {
    expect(REQUIRED_DOMAIN_TOOLS).toHaveLength(14);
    expect(OPTIONAL_DOMAIN_TOOLS).toHaveLength(4);
  });

  it.each(REQUIRED_DOMAIN_TOOLS)('%s requires an enumerated domain', name => {
    const tool = getToolDefinition(name);
    expect(tool).toBeDefined();
    const schema = tool?.inputSchema;
    expect(schema?.required ?? []).toContain('domain');
    expect(schema?.properties.domain?.enum).toEqual([...SUPPORTED_DOMAINS]);
  });

  it('transfer_route requires both domains, enumerated', () => {
    const schema = getToolDefinition('transfer_route')?.inputSchema;
    expect(schema?.required ?? []).toEqual(
      expect.arrayContaining(['from_domain', 'to_domain', 'path']),
    );
    expect(schema?.properties.from_domain?.enum).toEqual([...SUPPORTED_DOMAINS]);
    expect(schema?.properties.to_domain?.enum).toEqual([...SUPPORTED_DOMAINS]);
  });

  it.each(OPTIONAL_DOMAIN_TOOLS)('%s keeps domain optional but enumerated', name => {
    const schema = getToolDefinition(name)?.inputSchema;
    // `required` may be absent entirely on these tools; either way domain is not in it.
    expect(schema?.required ?? []).not.toContain('domain');
    expect(schema?.properties.domain?.enum).toEqual([...SUPPORTED_DOMAINS]);
  });

  it('no catalog description mentions a default-domain environment variable', () => {
    const rendered = JSON.stringify(toolDefinitions);
    expect(rendered).not.toContain('EDGE_ROUTER_DOMAIN');
    expect(rendered).not.toContain('ADMIN_API_DOMAIN');
  });

  it('every tool carrying a domain property is covered by exactly one list', () => {
    const withDomain = toolDefinitions
      .filter(tool => 'domain' in tool.inputSchema.properties)
      .map(tool => tool.name)
      .toSorted();
    expect(withDomain).toEqual([...REQUIRED_DOMAIN_TOOLS, ...OPTIONAL_DOMAIN_TOOLS].toSorted());
  });
});

/**
 * The route-target acknowledgement is advertised on exactly the four write
 * tools that can publish a credential-bearing target, with the SAME wording as
 * the Zod tool schemas — a drifted description is a drifted instruction to an
 * agent.
 */
describe('credential-target acknowledgement (catalog)', () => {
  const ACK_TOOLS = ['create_route', 'update_route', 'toggle_route', 'transfer_route'] as const;
  /** A migrate moves the slug within one domain, so it needs no acknowledgement. */
  const NON_ACK_TOOLS = ['get_route', 'delete_route', 'migrate_route', 'list_routes'] as const;

  it.each(ACK_TOOLS)('%s advertises the flag with the shared wording', name => {
    const property = getToolDefinition(name)?.inputSchema.properties?.acknowledgeCredentialTarget as
      | { type?: string; description?: string }
      | undefined;
    expect(property).toBeDefined();
    expect(property?.type).toBe('boolean');
    expect(property?.description).toBe(ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION);
    // It tells the agent to ask the human rather than set it on its own.
    expect(property?.description).toMatch(/ask the human/i);
  });

  it.each(ACK_TOOLS)('%s never REQUIRES the flag', name => {
    expect(getToolDefinition(name)?.inputSchema.required ?? []).not.toContain(
      'acknowledgeCredentialTarget',
    );
  });

  it.each(NON_ACK_TOOLS)('%s does not advertise the flag', name => {
    expect(
      getToolDefinition(name)?.inputSchema.properties?.acknowledgeCredentialTarget,
    ).toBeUndefined();
  });
});

describe('QR linkedRoute', () => {
  it.each(['create_qr', 'update_qr'])(
    '%s advertises linkedRoute as { domain (enumerated), path }, both required',
    name => {
      const linkedRoute = getToolDefinition(name)?.inputSchema.properties['linkedRoute'];
      expect(linkedRoute).toMatchObject({
        type: 'object',
        required: ['domain', 'path'],
        properties: {
          domain: { type: 'string', enum: [...SUPPORTED_DOMAINS] },
          path: { type: 'string', minLength: 1, pattern: '^/' },
        },
      });
    },
  );

  // v1.37.1: the catalogue advertised only the path's type, so a client could
  // send a path the server then refused. It now carries the same constraints.
  it('advertises the same path constraints as QRLinkedRouteInputSchema', () => {
    const zodShape = z.toJSONSchema(QRLinkedRouteInputSchema) as {
      properties: Record<string, { type?: string; minLength?: number; pattern?: string }>;
      required: string[];
    };
    for (const name of ['create_qr', 'update_qr']) {
      const linkedRoute = getToolDefinition(name)?.inputSchema.properties['linkedRoute'];
      expect(linkedRoute?.required?.toSorted()).toEqual(zodShape.required.toSorted());
      const path = linkedRoute?.properties?.['path'];
      const zodPath = zodShape.properties['path'];
      expect(path?.type).toBe(zodPath?.type);
      expect(path?.minLength).toBe(1);
      expect(path?.minLength).toBe(zodPath?.minLength);
      expect(path?.pattern).toBe('^/');
      // The catalogue pattern accepts and refuses exactly what Zod's does, and
      // both agree with the schema the server parses
      const ours = new RegExp(path?.pattern ?? '(?!)');
      const theirs = new RegExp(zodPath?.pattern ?? '(?!)');
      const samples = ['/', '/a', '/a/b', 'a', '', ' /a', 'https://example.com/'];
      const accepted = samples.map(sample => ours.test(sample));
      expect(accepted).toEqual([true, true, true, false, false, false, false]);
      expect(samples.map(sample => theirs.test(sample))).toEqual(accepted);
      expect(
        samples.map(
          sample =>
            QRLinkedRouteInputSchema.safeParse({ domain: SUPPORTED_DOMAINS[0], path: sample })
              .success,
        ),
      ).toEqual(accepted);
      // The server also applies the route path rules and the route key limit
      // (v1.37.2), which the catalogue cannot express
      for (const refused of ['/a/b?c=1', `/${'a'.repeat(2 * 1024 * 1024)}`]) {
        expect(
          QRLinkedRouteInputSchema.safeParse({ domain: SUPPORTED_DOMAINS[0], path: refused })
            .success,
        ).toBe(false);
      }
    }
  });

  it('reaches MCP clients unchanged', () => {
    const tool = toMCPTools().find(t => t.name === 'create_qr');
    expect(tool?.inputSchema).toEqual(getToolDefinition('create_qr')?.inputSchema);
    expect(JSON.stringify(tool)).toContain(JSON.stringify([...SUPPORTED_DOMAINS]));
  });
});

describe('get_analytics_summary search (v1.47.0)', () => {
  it('names its post-trim cap in the description, with no raw maxLength', () => {
    const search = getToolDefinition('get_analytics_summary')?.inputSchema.properties['search'];
    expect(search?.maxLength).toBeUndefined();
    expect(search?.description).toContain(
      `at most ${ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH} characters`,
    );
    expect(search?.description).toContain('trimmed');
  });
});

describe('search parameters (v1.38.0)', () => {
  it.each(['list_routes', 'list_qrs'])('%s bounds search at 2,048 characters', name => {
    const search = getToolDefinition(name)?.inputSchema.properties['search'];
    expect(search?.maxLength).toBe(2048);
    expect(search?.description).toContain('separators');
  });
});

describe('delete_route recovery of an unreadable record (v1.38.0)', () => {
  it('advertises recover_invalid with the shared wording, never required', () => {
    const schema = getToolDefinition('delete_route')?.inputSchema;
    expect(schema?.properties['recover_invalid']).toEqual({
      type: 'boolean',
      description: RECOVER_INVALID_DESCRIPTION,
    });
    expect(schema?.required ?? []).not.toContain('recover_invalid');
    expect(getToolDefinition('delete_route')?.description).toContain('recover_invalid: true');
  });
});

/**
 * list_audit_logs (v1.50.0): the catalogue an agent reads states the tool's
 * contract: read-only, attribution only, an optional domain scope, the
 * canonical action and source enums, and a page capped at 100 (the API takes
 * 1000).
 */
describe('list_audit_logs catalogue entry (v1.50.0)', () => {
  const tool = getToolDefinition('list_audit_logs');
  const properties = tool?.inputSchema.properties ?? {};

  it('is an analytics tool that says it is read-only and omits IPs and raw details', () => {
    expect(tool).toBeDefined();
    expect(toolCategories['list_audit_logs']).toBe('analytics');
    expect(tool?.description).toBe(
      "Search the audit log to see who changed what and when. Read-only. Returns attribution (time, action, domain, path, actor) without the entry's recorded IP address or raw change details. Newest first. The actor is as recorded when the change was made: a change sent directly with the admin key carries the login its caller declared. A moved link's entry is filed under its new path and domain and ends with where it moved from, when recorded (a migrate's old path, a transfer's source domain); a path search also finds a migrate entry by its old path. A transfer is filed under the destination domain: to follow a link across domains, search its path without domain. A file rename or move is filed under its new bucket and key, ends with the old ones, and is found by either. File changes are recorded under `storage`, so leave `domain` out to see them.",
    );
  });

  it('takes exactly the contract inputs and requires none of them', () => {
    expect(Object.keys(properties).toSorted()).toEqual(
      ['action', 'actor', 'days', 'domain', 'limit', 'offset', 'path', 'source'].toSorted(),
    );
    expect(tool?.inputSchema.required ?? []).toEqual([]);
  });

  it('enumerates the domain, the canonical actions and the sources', () => {
    expect(properties['domain']?.enum).toEqual([...SUPPORTED_DOMAINS]);
    expect(properties['action']?.enum).toEqual([...AuditActionSchema.options]);
    expect(properties['source']?.enum).toEqual(['bifrost', 'r2_event', 'cf_audit']);
  });

  it('bounds every number and string as the contract states, the numbers whole', () => {
    expect(properties['days']).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 365,
      default: 30,
    });
    expect(properties['limit']).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 100,
      default: 50,
    });
    expect(properties['offset']).toMatchObject({
      type: 'integer',
      minimum: 0,
      maximum: 10_000,
      default: 0,
    });
    expect(properties['actor']).toMatchObject({ minLength: 1, maxLength: 320 });
    expect(properties['path']).toMatchObject({ minLength: 1, maxLength: 512 });
  });
});

/**
 * list_audit_logs catalogue and schema parity: the catalogue advertises
 * exactly the fields `ListAuditLogsInputSchema` reads, the same enums and
 * defaults, and the same accepted and refused edge values. One known
 * difference stays (TODO.md): the catalogue's `maxLength` counts code points of
 * the raw input, the schema UTF-16 units (after trimming, for `path`; `actor`
 * is not trimmed since v1.51.0).
 */
describe('list_audit_logs catalogue and schema parity (v1.50.0)', () => {
  const properties = getToolDefinition('list_audit_logs')?.inputSchema.properties ?? {};

  it('advertises exactly the fields the schema reads', () => {
    expect(Object.keys(properties).toSorted()).toEqual(
      Object.keys(ListAuditLogsInputSchema.shape).toSorted(),
    );
  });

  it('states the same enums and defaults', () => {
    expect(properties['action']?.enum).toEqual([...AuditActionSchema.options]);
    expect(properties['source']?.enum).toEqual([...AuditSourceSchema.options]);
    const defaults = ListAuditLogsInputSchema.parse({});
    for (const field of ['days', 'limit', 'offset'] as const) {
      expect({ field, value: properties[field]?.default }).toEqual({
        field,
        value: defaults[field],
      });
    }
  });

  it('accepts and refuses alike at each numeric bound', () => {
    for (const field of ['days', 'limit', 'offset'] as const) {
      const { minimum, maximum } = properties[field] ?? {};
      expect(minimum).toBeTypeOf('number');
      expect(maximum).toBeTypeOf('number');
      const accepts = (value: number) =>
        ListAuditLogsInputSchema.safeParse({ [field]: value }).success;
      expect({ field, min: accepts(minimum as number), max: accepts(maximum as number) }).toEqual({
        field,
        min: true,
        max: true,
      });
      expect({
        field,
        below: accepts((minimum as number) - 1),
        above: accepts((maximum as number) + 1),
        fraction: accepts((minimum as number) + 0.5),
      }).toEqual({ field, below: false, above: false, fraction: false });
    }
  });

  it('accepts and refuses alike at each string length bound (ASCII, untrimmed)', () => {
    for (const field of ['actor', 'path'] as const) {
      const { minLength, maxLength } = properties[field] ?? {};
      const accepts = (length: number) =>
        ListAuditLogsInputSchema.safeParse({ [field]: 'a'.repeat(length) }).success;
      expect({
        field,
        empty: accepts((minLength as number) - 1),
        shortest: accepts(minLength as number),
        longest: accepts(maxLength as number),
        tooLong: accepts((maxLength as number) + 1),
      }).toEqual({ field, empty: false, shortest: true, longest: true, tooLong: false });
    }
  });
});
