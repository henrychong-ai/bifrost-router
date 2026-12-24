/**
 * The MCP server itself (v1.40.0: out of index.ts, so a test can connect a
 * client to it over an in-memory transport and check what goes on the wire).
 */
import { readFileSync } from 'node:fs';
import { type EdgeRouterClient, isRecord, toolDefinitions } from '@bifrost/shared';
import {
  isTaskAugmentedRequestParams,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  type Tool,
} from '@modelcontextprotocol/server';
import { callTool, isKnownTool } from './dispatch.js';
import { errorText, SERVER_INSTRUCTIONS, storedText } from './tools/stored-text.js';

/** The version the server reports when its package.json cannot be read. */
export const UNKNOWN_SERVER_VERSION = '0.0.0';

/**
 * This package's own version, from its package.json (v1.40.0; the server used
 * to report a fixed `1.0.0`). The file sits one level above both `src/` and
 * `dist/`, and npm always ships it. Read as unknown and checked.
 */
export function serverVersion(
  read: () => string = () => readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
): string {
  try {
    const parsed: unknown = JSON.parse(read());
    if (isRecord(parsed) && typeof parsed['version'] === 'string' && parsed['version'] !== '') {
      return parsed['version'];
    }
  } catch {
    // Unreadable or not JSON: the fallback below
  }
  return UNKNOWN_SERVER_VERSION;
}

/**
 * Whether a tool's answer is a refusal (v1.40.0). Every refusal and failure a
 * handler or the dispatcher returns begins with `Error` and then `:` or a
 * space (`Error: No domain specified…`, `Error creating route: …`); no
 * successful answer does, since each starts with its own heading.
 */
export function isRefusal(text: string): boolean {
  return /^Error[: ]/.test(text);
}

/** The MCP result of one tool answer: a refusal is `isError: true`. */
export function toolResult(text: string): {
  content: Array<{ type: 'text'; text: string }>;
  isError?: true;
} {
  return {
    content: [{ type: 'text', text }],
    ...(isRefusal(text) && { isError: true as const }),
  };
}

/** The Bifrost MCP server for `client`, not yet connected to a transport. */
export function createServer(client: EdgeRouterClient): Server {
  const server = new Server(
    { name: 'bifrost-mcp', version: serverVersion() },
    { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS },
  );

  server.setRequestHandler('tools/list', async () => ({
    tools: toolDefinitions.map(tool => ({
      name: tool.name,
      description: tool.description,
      // The catalogue's JSON Schema types have no index signature, which the
      // library's type asks for; the value is sent as it is
      inputSchema: tool.inputSchema as unknown as Tool['inputSchema'],
    })),
  }));

  // This server declares no task support, so a request that asks for a task is
  // refused before it runs. Version 1 of the library did this itself; version
  // 2 ignores the field and would run the call (v1.51.9).
  for (const method of ['initialize', 'ping', 'tools/list', 'tools/call'] as const) {
    server.use(method, async (request, ctx, next) => {
      const { params } = request;
      const asks = method === 'tools/call' || isTaskAugmentedRequestParams(params);
      if (asks && params?.task !== undefined) {
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          `Server does not support task creation (required for ${method})`,
        );
      }
      return next(request, ctx);
    });
  }

  // The arguments are raw JSON-RPC: they are read as unknown and validated
  // with each tool's shared schema before a handler sees them (dispatch.ts,
  // v1.38.0), never cast. A refusal (a missing domain, arguments that fail
  // the schema, an API error) goes back as `isError: true` (v1.40.0), so a
  // client sees it as a failed call, not as a result.
  server.setRequestHandler('tools/call', async request => {
    const { name } = request.params;
    if (!isKnownTool(name)) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${storedText(name)}` }],
        isError: true,
      };
    }
    try {
      return toolResult(await callTool(client, name, request.params.arguments));
    } catch (error) {
      return toolResult(`Error executing ${name}: ${errorText(error)}`);
    }
  });

  return server;
}
