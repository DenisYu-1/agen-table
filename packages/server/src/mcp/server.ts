import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, type Tool as ToolDefinition } from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodRawShape } from 'zod';
import product from '../../../../package.json' with { type: 'json' };
import type { ConnectQuestions } from '@agentable/shared';
import { aiConnections, aiSettingsFile } from '../aiSettings.ts';
import { allowedFilesIn } from '../allowedFiles.ts';
import { connectionsFile } from '../connections.ts';
import { knownHostsFile } from '../knownHosts.ts';
import { sessionsFor } from '../openSession.ts';
import { passwordsIn } from '../passwords.ts';
import { projectsIn } from '../projects.ts';
import { keychainSecrets, type SecretStore } from '../secrets.ts';
import { KEYCHAIN_PREFIX } from '../stores.ts';
import { LIMITS, TOOLS, type Limits, type Tool, type ToolContext } from './tools.ts';

const annotationsOf = (tool: Tool) => ({ readOnlyHint: tool.kind === 'read', openWorldHint: false });

const jsonSchema = (shape: ZodRawShape, io: 'input' | 'output') =>
  z.toJSONSchema(z.object(shape), { target: 'draft-7', io }) as ToolDefinition['inputSchema'];

/**
 * An MCP server offering `TOOLS`, not yet connected to a transport. A tool turned off in Settings is not listed,
 * and a call to it is refused; both are read afresh, so a switch counts at once.
 */
export function createMcpServer(context: ToolContext): McpServer {
  const server = new McpServer({ name: 'agentable', title: 'Agentable', version: product.version });
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output,
        annotations: annotationsOf(tool),
      },
      async (args: Record<string, unknown>) => {
        if (!context.toolOn(tool.name)) {
          const text = `The tool ${tool.name} is turned off in Agentable's Settings (AI > MCP server > Tools).`;
          return { isError: true, content: [{ type: 'text' as const, text }] };
        }
        const result = await tool.run(context, args);
        return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      },
    );
  }
  // In place of the SDK's list (the same definitions), which cannot ask Settings which tools are on.
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: TOOLS.filter((tool) => context.toolOn(tool.name)).map(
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
  /** Left out, this process's stdin and stdout. */
  input?: Readable;
  output?: Writable;
}

/** The context of this install's Store: read afresh on each call, so a change in Settings counts at once. */
export function storeContext({ dataDir, homeDir, store, secrets, limits = LIMITS }: McpOptions): ToolContext {
  const personal = connectionsFile(join(dataDir, 'connections.json'));
  const projects = projectsIn(dataDir, homeDir, store.projectFolder);
  const settings = aiSettingsFile(dataDir);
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
    toolOn: (name) => settings.toolOn(name),
    async session(ref, use) {
      // Read only on the Engine too, whatever the Connection and its AI access say.
      const opened = await sessions.open(ref, {}, { readOnly: true });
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
