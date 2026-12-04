import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { McpServer, type RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  type CallToolRequest,
  type CallToolResult,
  type RequestId,
} from '@modelcontextprotocol/sdk/types.js';
import type { AiCallStatus } from '@agentable/shared';
import product from '../../../../package.json' with { type: 'json' };
import { aiActivityIn, type AiCall } from '../aiActivity.ts';
import { aiConnections, aiSettingsFile } from '../aiSettings.ts';
import { connectionsFile } from '../connections.ts';
import { projectsIn } from '../projects.ts';
import { RefusedCall, TOOLS, type Tool, type ToolContext } from './tools.ts';

/** An MCP server offering `tools`, not yet connected to a transport. Every call to it goes into AI activity. */
export function createMcpServer(context: ToolContext, tools: readonly Tool[] = TOOLS): McpServer {
  const server = new McpServer({ name: 'agentable', title: 'Agentable', version: product.version });
  const refusals = new Map<RequestId, RefusedCall['status']>();
  const registered = new Map<string, RegisteredTool>();
  recordCalls(server, context, (name, requestId) => {
    const refusal = refusals.get(requestId);
    refusals.delete(requestId);
    // A tool turned off in Settings is refused by the SDK before it runs.
    return refusal ?? (registered.get(name)?.enabled === false ? 'blocked' : undefined);
  });
  for (const tool of tools) {
    const handle = server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output,
        annotations: { readOnlyHint: tool.kind === 'read', openWorldHint: false },
      },
      async (args: Record<string, unknown>, extra) => {
        try {
          const result = await tool.run(context, args);
          return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
        } catch (error) {
          if (error instanceof RefusedCall) refusals.set(extra.requestId, error.status);
          throw error;
        }
      },
    );
    registered.set(tool.name, handle);
  }
  return server;
}

/** `3 rows`, `1 connection`: the first list of a result, counted. */
function summaryOf(result: CallToolResult): string {
  if (result.isError) {
    return result.content.map((part) => (part.type === 'text' ? part.text : '')).join(' ').trim();
  }
  for (const [key, value] of Object.entries(result.structuredContent ?? {})) {
    if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? key.replace(/s$/, '') : key}`;
  }
  return 'ok';
}

/**
 * Records every `tools/call` request, whatever becomes of it: run, refused by a tool (`refusalOf`), or turned
 * away by the SDK (no such tool, arguments that do not fit). Wraps the handler `McpServer` installs, which it
 * keeps to itself.
 */
function recordCalls(
  server: McpServer,
  context: ToolContext,
  refusalOf: (tool: string, requestId: RequestId) => RefusedCall['status'] | undefined,
) {
  const low = server.server;
  const install = low.setRequestHandler.bind(low);
  type Handler = (request: CallToolRequest, extra: { requestId: RequestId }) => Promise<CallToolResult>;
  const recorded =
    (handler: Handler): Handler =>
    async (request, extra) => {
      const started = performance.now();
      const { name, arguments: args = {} } = request.params;
      const record = (status: AiCallStatus, result: string) =>
        context.record({
          client: low.getClientVersion()?.name ?? 'unknown',
          tool: name,
          arguments: args,
          connection: connectionIn(context, args),
          status,
          result,
          ms: Math.round(performance.now() - started),
        });
      try {
        const result = await handler(request, extra);
        const refusal = refusalOf(name, extra.requestId);
        record(result.isError ? (refusal ?? 'failed') : 'ok', summaryOf(result));
        return result;
      } catch (error) {
        refusalOf(name, extra.requestId);
        record('failed', (error as Error).message);
        throw error;
      }
    };
  low.setRequestHandler = ((schema: Parameters<typeof install>[0], handler: Handler) =>
    install(schema, schema === CallToolRequestSchema ? recorded(handler) : handler)) as typeof low.setRequestHandler;
}

/** The Connection that arguments name as `connection` (its id) and `project`, as it is now. */
function connectionIn(context: ToolContext, args: Record<string, unknown>): AiCall['connection'] {
  const { connection: id, project } = args;
  if (typeof id !== 'string') return undefined;
  const ref = { id, ...(typeof project === 'string' && { project }) };
  let found;
  try {
    found = context.connections().connections.find((each) => each.id === id && each.project === ref.project);
  } catch {
    // Kept without its name.
  }
  return { ref, ...(found && { name: found.name, engine: found.engine }) };
}

export interface McpOptions {
  /** This install's data folder, as given to `createHandler`. */
  dataDir: string;
  homeDir: string;
  /** Who this install is, as given to `createHandler`. */
  store: { id: string; label: string; projectFolder: string };
  /** Left out, this process's stdin and stdout. */
  input?: Readable;
  output?: Writable;
}

/** The context of this install's Store: read afresh on each call, so a change in Settings counts at once. */
export function storeContext({ dataDir, homeDir, store }: McpOptions): ToolContext {
  const personal = connectionsFile(join(dataDir, 'connections.json'));
  const projects = projectsIn(dataDir, homeDir, store.projectFolder);
  const settings = aiSettingsFile(dataDir);
  const activity = aiActivityIn(dataDir);
  return {
    record: activity.record,
    connections: () =>
      aiConnections(
        { personal: personal.list, projects: projects.list, project: (path) => projects.file(path).list() },
        settings,
      ),
  };
}

/**
 * `agentable --mcp`: the MCP server on stdio, until the AI client closes stdin. Nothing else may be written to
 * `output`: it carries the protocol.
 */
export async function serveMcp(options: McpOptions): Promise<void> {
  const { input = process.stdin, output = process.stdout } = options;
  const server = createMcpServer(storeContext(options));
  const transport = new StdioServerTransport(input, output);
  const ended = new Promise<void>((resolve) => {
    input.once('end', resolve);
    input.once('close', resolve);
  });
  await server.connect(transport);
  await ended;
  await server.close();
}
