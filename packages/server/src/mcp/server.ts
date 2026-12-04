import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  type CallToolRequest,
  type CallToolResult,
  type RequestId,
  ListToolsRequestSchema,
  type Tool as ToolDefinition,
} from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodRawShape } from 'zod';
import product from '../../../../package.json' with { type: 'json' };
import type { AiCallStatus, ConnectQuestions } from '@agentable/shared';
import { aiActivityIn, type AiCall } from '../aiActivity.ts';
import { aiConnections, aiSettingsFile } from '../aiSettings.ts';
import { SQL_FILES, sqlFileSettingsIn } from '../schemaFile.ts';
import { allowedFilesIn } from '../allowedFiles.ts';
import { connectionsFile } from '../connections.ts';
import { knownHostsFile } from '../knownHosts.ts';
import { sessionsFor } from '../openSession.ts';
import { passwordsIn } from '../passwords.ts';
import { projectsIn } from '../projects.ts';
import { savedQueriesIn } from '../savedQueries.ts';
import { keychainSecrets, type SecretStore } from '../secrets.ts';
import { KEYCHAIN_PREFIX } from '../stores.ts';
import { approvals, nobodyToAsk, type Approver } from './approval.ts';
import { LIMITS, RefusedCall, TOOLS, blocked, type Limits, type Tool, type ToolContext } from './tools.ts';

export type { Approval, ApprovalRequest, Approver } from './approval.ts';

const annotationsOf = (tool: Tool) => ({ readOnlyHint: tool.kind === 'read', openWorldHint: false });

const jsonSchema = (shape: ZodRawShape, io: 'input' | 'output') =>
  z.toJSONSchema(z.object(shape), { target: 'draft-7', io }) as ToolDefinition['inputSchema'];

/**
 * An MCP server offering `tools`, not yet connected to a transport. A tool turned off in Settings is not listed,
 * and a call to it is refused; both are read afresh, so a switch counts at once. Every call goes into AI activity.
 */
export function createMcpServer(context: ToolContext, tools: readonly Tool[] = TOOLS): McpServer {
  const server = new McpServer({ name: 'agentable', title: 'Agentable', version: product.version });
  const refusals = new Map<RequestId, RefusedCall['status']>();
  recordCalls(server, context, (requestId) => {
    const refusal = refusals.get(requestId);
    refusals.delete(requestId);
    return refusal;
  });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output,
        annotations: annotationsOf(tool),
      },
      async (args: Record<string, unknown>, extra) => {
        try {
          if (!context.toolOn(tool.name)) {
            throw blocked(`The tool ${tool.name} is turned off in Agentable's Settings (AI > MCP server > Tools).`);
          }
          const result = await tool.run(context, args, { client: server.server.getClientVersion()?.name ?? 'unknown' });
          return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
        } catch (error) {
          if (error instanceof RefusedCall) refusals.set(extra.requestId, error.status);
          throw error;
        }
      },
    );
  }
  // In place of the SDK's list (the same definitions), which cannot ask Settings which tools are on.
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.filter((tool) => context.toolOn(tool.name)).map(
      (tool): ToolDefinition => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: jsonSchema(tool.input, 'input'),
        outputSchema: jsonSchema(tool.output, 'output'),
        annotations: annotationsOf(tool),
        execution: { taskSupport: 'forbidden' },
      }),
    ),
  }));
  return server;
}

/** `3 rows`, `1 connection`: the first list of a result, counted. */
function summaryOf(result: CallToolResult): string {
  if (result.isError) {
    return result.content.map((part) => (part.type === 'text' ? part.text : '')).join(' ').trim();
  }
  // A file written: where.
  const { file } = result.structuredContent ?? {};
  if (typeof file === 'string') return `Wrote ${file}`;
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
  refusalOf: (requestId: RequestId) => RefusedCall['status'] | undefined,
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
        const refusal = refusalOf(extra.requestId);
        record(result.isError ? (refusal ?? 'failed') : 'ok', summaryOf(result));
        return result;
      } catch (error) {
        refusalOf(extra.requestId);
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
  /** Where passwords are kept, as given to `createHandler`. Left out, the OS keychain of `store`. */
  secrets?: SecretStore;
  /** What a result may hold and a statement may take. Left out, `LIMITS`. */
  limits?: Limits;
  /** Asks the user to allow a write: the Desktop app's native dialog. Left out, every write that asks is denied. */
  approve?: Approver;
  /** How long the user has to answer. Left out, `APPROVAL_MS`. */
  approvalMs?: number;
  /** Left out, this process's stdin and stdout. */
  input?: Readable;
  output?: Writable;
}

/** The context of this install's Store: read afresh on each call, so a change in Settings counts at once. */
export function storeContext({
  dataDir,
  homeDir,
  store,
  secrets,
  limits = LIMITS,
  approve = nobodyToAsk,
  approvalMs,
}: McpOptions): ToolContext {
  const personal = connectionsFile(join(dataDir, 'connections.json'));
  const projects = projectsIn(dataDir, homeDir, store.projectFolder);
  const settings = aiSettingsFile(dataDir);
  const activity = aiActivityIn(dataDir);
  const sessions = sessionsFor({
    fileOf: (project) => (project === undefined ? personal : projects.file(project)),
    passwords: passwordsIn(secrets ?? keychainSecrets(`${KEYCHAIN_PREFIX}${store.id}`)),
    knownHosts: knownHostsFile(join(dataDir, 'known-hosts.json')),
    allowedFiles: allowedFilesIn(join(dataDir, 'allowed-files.json')),
    // Each session is closed when its call is done.
    signal: new AbortController().signal,
  });
  return {
    limits,
    record: activity.record,
    toolOn: (name) => settings.toolOn(name),
    // Allowed for the session: for as long as this context, one per MCP process.
    approve: approvals(approve, approvalMs),
    fileSettings: sqlFileSettingsIn(join(dataDir, SQL_FILES)),
    savedQueries: savedQueriesIn({ dataDir, projects, projectFolder: store.projectFolder }),
    async session(ref, use, { writable = false } = {}) {
      // Read only on the Engine too, whatever the Connection and its AI access say, unless it is to write.
      const opened = await sessions.open(ref, {}, { readOnly: !writable });
      if (!opened.session) throw new Error(unanswered(opened.asked));
      try {
        return await use(opened.session);
      } finally {
        await opened.session.close();
      }
    },
    connections: () =>
      aiConnections(
        { personal: personal.list, projects: projects.list, project: (path) => projects.file(path).list() },
        settings,
      ),
  };
}

/** Why a Connection cannot be opened without the user: nobody is there to ask. */
function unanswered(asked: ConnectQuestions): string {
  const why = asked.passwordNeeded ?? asked.sshSecretNeeded;
  const first = asked.filesToAllow
    ? 'Its Project names files that have not been allowed yet.'
    : asked.hostKey
      ? "The SSH server's host key is not trusted yet."
      : why;
  return `This connection needs the user first. ${first} Connect to it once in Agentable.`;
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
