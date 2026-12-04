import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, type Tool as ToolDefinition } from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodRawShape } from 'zod';
import product from '../../../../package.json' with { type: 'json' };
import { aiConnections, aiSettingsFile } from '../aiSettings.ts';
import { connectionsFile } from '../connections.ts';
import { projectsIn } from '../projects.ts';
import { TOOLS, type Tool, type ToolContext } from './tools.ts';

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
    toolOn: (name) => settings.toolOn(name),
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
