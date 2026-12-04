import { AI_ACCESS, ENGINES, TIERS, type AiConnectionList } from '@agentable/shared';
import { z, type ZodRawShape } from 'zod';

/** What a tool works with. One per MCP session; tools to come add to it (sessions, AI activity). */
export interface ToolContext {
  /** The Store's Connections, each with its AI access in effect, None included. */
  connections(): AiConnectionList;
  /** Whether the tool of that name is turned on in Settings. */
  toolOn(name: string): boolean;
}

/**
 * One MCP tool. `kind` says whether it may change a database: Settings show it, and AI access is checked
 * against it.
 */
export interface Tool<Input extends ZodRawShape = ZodRawShape> {
  name: string;
  title: string;
  description: string;
  kind: 'read' | 'write';
  input: Input;
  output: ZodRawShape;
  /** The structured result. A throw is the error the AI client is shown. */
  run(context: ToolContext, args: z.infer<z.ZodObject<Input>>): Promise<Record<string, unknown>>;
}

/** Infers the arguments' type from `input`. */
const tool = <Input extends ZodRawShape>(definition: Tool<Input>) => definition as unknown as Tool;

const listConnections = tool({
  name: 'list_connections',
  title: 'List connections',
  description:
    'Lists the database connections you may use, with their engine, tier and AI access: ' +
    'schema-only (structure, no rows), read-only (reads) or read-write.',
  kind: 'read',
  input: {},
  output: {
    connections: z.array(
      z.object({
        id: z.string(),
        project: z.string().optional().describe('The Project folder it belongs to; none for a personal connection'),
        name: z.string(),
        engine: z.enum(ENGINES),
        tier: z.enum(TIERS),
        access: z.enum(AI_ACCESS),
      }),
    ),
  },
  run: async (context) => ({
    connections: context.connections().connections.filter((connection) => connection.access !== 'none'),
  }),
});

/** Every tool, in the order AI clients and Settings list them. A new tool is added here. */
export const TOOLS: readonly Tool[] = [listConnections];
