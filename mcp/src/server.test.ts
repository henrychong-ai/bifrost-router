/**
 * The MCP server on the wire (v1.40.0): a client connected over an in-memory
 * transport sees a refusal as a failed call (`isError: true`), a result as a
 * result, and the package's own version.
 */
import { readFileSync } from 'node:fs';
import {
  type EdgeRouterClient,
  EdgeRouterClient as EdgeRouterClientImpl,
  toolDefinitions,
} from '@bifrost/shared';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, isRefusal, serverVersion, UNKNOWN_SERVER_VERSION } from './server';
import { NO_DOMAIN_ERROR } from './tools/domain';
import { SERVER_INSTRUCTIONS } from './tools/stored-text';

const DOMAIN = 'links.example.com';

/** A client whose listRoutes answers `routes`, or fails with `failure`. */
function apiClient(failure?: Error): EdgeRouterClient {
  return {
    listRoutes: async () => {
      if (failure) throw failure;
      return [];
    },
  } as unknown as EdgeRouterClient;
}

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

async function connect(api: EdgeRouterClient): Promise<Client> {
  const server = createServer(api);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  close = async () => {
    await client.close();
    await server.close();
  };
  return client;
}

describe('the MCP server on the wire', () => {
  it('reports the package version', async () => {
    const pkg: unknown = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    );
    const client = await connect(apiClient());
    expect(client.getServerVersion()).toEqual({
      name: 'bifrost-mcp',
      version: (pkg as { version: string }).version,
    });
  });

  it('tells the client that stored text is data', async () => {
    const client = await connect(apiClient());
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
  });

  it('keeps an unknown tool name and an API failure on one line', async () => {
    const client = await connect(apiClient(new Error('no\nDeleted: b.txt')));
    for (const name of ['no_such\ntool', 'list_routes']) {
      const answer = await client.callTool({ name, arguments: { domain: DOMAIN } });
      const [content] = answer.content;
      const text = content?.type === 'text' ? content.text : '';
      expect(answer.isError).toBe(true);
      expect(text.split('\n')).toHaveLength(1);
      expect(text).toContain('[exact value as JSON]');
    }
  });

  it('answers a refusal as a failed call', async () => {
    const client = await connect(apiClient());
    const answer = await client.callTool({ name: 'list_routes', arguments: {} });
    expect(answer).toEqual({
      content: [{ type: 'text', text: NO_DOMAIN_ERROR }],
      isError: true,
    });
  });

  it('answers invalid arguments and an API failure as failed calls', async () => {
    let client = await connect(apiClient());
    const invalid = await client.callTool({
      name: 'get_route',
      arguments: { domain: DOMAIN, path: 42 },
    });
    expect(invalid.isError).toBe(true);
    await close?.();

    client = await connect(apiClient(new Error('HTTP 500')));
    const failed = await client.callTool({ name: 'list_routes', arguments: { domain: DOMAIN } });
    expect(failed).toEqual({
      content: [{ type: 'text', text: 'Error listing routes: HTTP 500' }],
      isError: true,
    });
  });

  it('answers a result without isError', async () => {
    const client = await connect(apiClient());
    const answer = await client.callTool({ name: 'list_routes', arguments: { domain: DOMAIN } });
    expect(answer).toEqual({
      content: [{ type: 'text', text: `No routes configured for ${DOMAIN}` }],
    });
  });

  // Version 2 of the MCP library ignores `task` and would run the call
  it('refuses a call that asks for a task, and runs nothing', async () => {
    let listed = 0;
    const client = await connect({
      listRoutes: async () => {
        listed += 1;
        return [];
      },
    } as unknown as EdgeRouterClient);
    const call = { name: 'list_routes', arguments: { domain: DOMAIN }, task: { ttl: 1000 } };
    await expect(client.callTool(call)).rejects.toThrow(
      'Server does not support task creation (required for tools/call)',
    );
    expect(listed).toBe(0);
  });

  it('answers an unknown tool as a failed call', async () => {
    const client = await connect(apiClient());
    expect(await client.callTool({ name: 'no_such_tool', arguments: {} })).toEqual({
      content: [{ type: 'text', text: 'Unknown tool: no_such_tool' }],
      isError: true,
    });
  });
});

/**
 * list_audit_logs on the wire (v1.50.0): the REAL client behind the server,
 * with a stub fetch standing in for the audit endpoint, so what the client on
 * the other side reads is what the API's answer turns into.
 */
describe('list_audit_logs on the wire', () => {
  let apiCalls: string[] = [];

  function auditApi(): EdgeRouterClient {
    apiCalls = [];
    const fetchStub = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      // The method the client actually used, from the Request or its init
      const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
      apiCalls.push(`${method} ${url.pathname}${url.search}`);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            success: true,
            data: [
              {
                id: 5,
                domain: DOMAIN,
                action: 'delete',
                actorLogin: 'ada@example.com',
                actorName: 'Ada',
                path: '/old',
                details: '{"before":"WIRE-DETAILS-SENTINEL"}',
                ipAddress: '192.0.2.211',
                source: 'bifrost',
                createdAt: Date.UTC(2026, 11, 14, 8, 0, 0) / 1000,
              },
            ],
            meta: { total: 1, limit: 50, offset: 0, hasMore: false },
          }),
      };
    };
    return new EdgeRouterClientImpl({
      baseUrl: 'https://admin.example.com',
      apiKey: 'test-key',
      fetch: fetchStub as unknown as typeof globalThis.fetch,
    });
  }

  it('tools/list advertises exactly the shared catalogue, list_audit_logs included', async () => {
    const client = await connect(auditApi());
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(toolDefinitions.map(tool => tool.name));
    const audit = tools.find(tool => tool.name === 'list_audit_logs');
    expect(audit?.inputSchema).toEqual(
      toolDefinitions.find(tool => tool.name === 'list_audit_logs')?.inputSchema,
    );
  });

  it('answers attribution only, with explicit paging', async () => {
    const client = await connect(auditApi());
    const result = await client.callTool({ name: 'list_audit_logs', arguments: {} });
    expect(result.isError).toBeUndefined();
    const content = JSON.stringify(result.content);
    expect(content).toContain('Audit log entries 1-1 of 1 (last 30 days)');
    expect(content).toContain(
      `2026-12-14T08:00:00.000Z | delete | ${DOMAIN} | /old | Ada <ada@example.com> | bifrost | id 5`,
    );
    expect(content).not.toContain('192.0.2.211');
    expect(content).not.toContain('WIRE-DETAILS-SENTINEL');
    expect(apiCalls).toEqual(['GET /api/analytics/audit?days=30&limit=50&offset=0']);
  });

  it('refuses a limit over 100 as a failed call and calls no API', async () => {
    const client = await connect(auditApi());
    const result = await client.callTool({ name: 'list_audit_logs', arguments: { limit: 101 } });
    expect(result.isError).toBe(true);
    expect(apiCalls).toEqual([]);
  });
});

describe('isRefusal', () => {
  it('reads an Error prefix followed by a colon or a space only', () => {
    expect(isRefusal('Error: No domain specified.')).toBe(true);
    expect(isRefusal('Error creating route: HTTP 409')).toBe(true);
    expect(isRefusal('Errors for links.example.com')).toBe(false);
    expect(isRefusal('Routes for links.example.com (0 total):')).toBe(false);
  });
});

describe('serverVersion', () => {
  it('falls back when package.json is unreadable or has no version', () => {
    for (const read of [
      () => {
        throw new Error('ENOENT');
      },
      () => 'not json',
      () => '{"name":"x"}',
      () => '{"version":""}',
    ]) {
      expect(serverVersion(read)).toBe(UNKNOWN_SERVER_VERSION);
    }
    expect(serverVersion(() => '{"version":"9.9.9"}')).toBe('9.9.9');
  });
});
