import { AI_ACCESS, ENGINES, TIERS, type AiConnectionList, type ConnectionRef } from '@agentable/shared';
import { z, type ZodRawShape } from 'zod';
import type { AiCall } from '../aiActivity.ts';
import type { Session } from '../drivers/driver.ts';

/** What a tool works with. One per MCP session; tools to come add to it (sessions). */
export interface ToolContext {
  /** The Store's Connections, each with its AI access in effect, None included. */
  connections(): AiConnectionList;
  /** Keeps a call in AI activity. The MCP server does it for every call: no tool needs to. */
  record(call: AiCall): void;
  /** Whether the tool of that name is turned on in Settings. */
  toolOn(name: string): boolean;
  /**
   * Runs `use` on a new session of the saved Connection, closed afterwards. Fails when the Connection needs
   * the user (a password not saved, files not allowed, a host key not trusted). AI access is not checked here.
   */
  session<T>(ref: ConnectionRef, use: (session: Session) => Promise<T>): Promise<T>;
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

/** The input naming a Connection, as `list_connections` lists it. */
const connectionInput = {
  connection: z.string().describe('The id of the connection, as list_connections gives it'),
  project: z.string().optional().describe('Its project, as list_connections gives it; none for a personal one'),
};
const schemaInput = z
  .string()
  .optional()
  .describe("The schema (a database on MySQL); left out, the connection's default one");

/**
 * Runs `use` on a session of a Connection that AI clients may see, in `schema` or else its default one. One
 * with AI access None is refused as if it were not there.
 */
async function inSchema<T>(
  context: ToolContext,
  { connection: id, project, schema }: { connection: string; project?: string; schema?: string },
  use: (session: Session, schema: string) => Promise<T>,
): Promise<T> {
  const found = context
    .connections()
    .connections.find((each) => each.id === id && each.project === project && each.access !== 'none');
  if (!found) throw new Error(`There is no connection ${id}; list_connections lists those you may use`);
  return context.session({ id, ...(project !== undefined && { project }) }, async (session) => {
    const named = schema ?? (await session.schemas()).find((each) => each.isDefault)?.name;
    if (named === undefined) throw new Error('The connection has no default schema; name one');
    return use(session, named);
  });
}

const listTables = tool({
  name: 'list_tables',
  title: 'List tables',
  description: 'Lists the tables of a schema of a connection, by name. Views are not listed.',
  kind: 'read',
  input: { ...connectionInput, schema: schemaInput },
  output: { schema: z.string(), tables: z.array(z.string()) },
  run: (context, args) =>
    inSchema(context, args, async (session, schema) => ({
      schema,
      tables: (await session.tables(schema)).map((table) => table.name),
    })),
});

const describeTable = tool({
  name: 'describe_table',
  title: 'Describe table',
  description:
    'Describes a table: its columns in order with their types, nullability and defaults; its primary and ' +
    'unique keys, foreign keys, other indexes, checks and triggers.',
  kind: 'read',
  input: { ...connectionInput, schema: schemaInput, table: z.string().describe('The table, as list_tables gives it') },
  output: {
    schema: z.string(),
    table: z.string(),
    columns: z.array(
      z.object({
        name: z.string(),
        type: z.string().describe('As the database writes it'),
        nullable: z.boolean(),
        default: z.string().optional().describe('The SQL expression of its default'),
      }),
    ),
    keys: z
      .array(z.object({ name: z.string(), primary: z.literal(true).optional(), columns: z.array(z.string()) }))
      .describe('The primary key first, then unique keys'),
    foreignKeys: z.array(
      z.object({
        name: z.string(),
        columns: z.array(z.string()),
        references: z.object({ schema: z.string(), table: z.string(), columns: z.array(z.string()) }),
        onDelete: z.string(),
        onUpdate: z.string(),
      }),
    ),
    indexes: z
      .array(
        z.object({
          name: z.string(),
          columns: z.array(z.string()).describe('Column names, or the expressions indexed'),
          unique: z.literal(true).optional(),
          method: z.string().optional(),
        }),
      )
      .describe("Indexes that are not a key's"),
    checks: z.array(z.object({ name: z.string(), expression: z.string() })),
    triggers: z.array(z.object({ name: z.string(), timing: z.string() })),
  },
  run: (context, args) =>
    inSchema(context, args, async (session, schema) => {
      const structure = await session.table(schema, args.table);
      if (structure.columns.length === 0) throw new Error(`There is no table ${args.table} in ${schema}`);
      return { schema, table: args.table, ...structure };
    }),
});

/** Every tool, in the order AI clients and Settings list them. A new tool is added here. */
export const TOOLS: readonly Tool[] = [listConnections, listTables, describeTable];
