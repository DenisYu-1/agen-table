import { AI_ACCESS, ENGINES, TIERS, type AiConnectionList } from '@agentable/shared';
import { z, type ZodRawShape } from 'zod';
import type { AiCall } from '../aiActivity.ts';

/** What a tool works with. One per MCP session; tools to come add to it (sessions). */
export interface ToolContext {
  /** The Store's Connections, each with its AI access in effect, None included. */
  connections(): AiConnectionList;
  /** Keeps a call in AI activity. The MCP server does it for every call: no tool needs to. */
  record(call: AiCall): void;
}

/**
 * A call that was not let through: `blocked` by AI access or a switch in Settings, `denied` by the user. Thrown
 * by a tool, the AI client is shown the message and AI activity says which it was.
 */
export class RefusedCall extends Error {
  readonly status: 'blocked' | 'denied';
  constructor(status: 'blocked' | 'denied', message: string) {
    super(message);
    this.status = status;
  }
}

export const blocked = (message: string) => new RefusedCall('blocked', message);
export const denied = (message: string) => new RefusedCall('denied', message);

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
