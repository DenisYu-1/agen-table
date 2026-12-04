import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import product from '../../../../package.json' with { type: 'json' };
import { aiConnections, aiSettingsFile } from '../aiSettings.ts';
import { connectionsFile } from '../connections.ts';
import { projectsIn } from '../projects.ts';
import { TOOLS, type ToolContext } from './tools.ts';

/** An MCP server offering `TOOLS`, not yet connected to a transport. */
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
        annotations: { readOnlyHint: tool.kind === 'read', openWorldHint: false },
      },
      async (args: Record<string, unknown>) => {
        const result = await tool.run(context, args);
        return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      },
    );
  }
  return server;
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
  return {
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
