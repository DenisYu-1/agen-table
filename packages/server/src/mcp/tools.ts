import {
  AI_ACCESS,
  ENGINES,
  TIERS,
  type AiAccess,
  type AiConnection,
  type AiConnectionList,
  type ConnectionRef,
  type Engine,
  type Value,
} from '@agentable/shared';
import { classify, quoteName } from '@agentable/shared/sql';
import { z, type ZodRawShape } from 'zod';
import type { AiCall } from '../aiActivity.ts';
import type { Session } from '../drivers/driver.ts';
import { maskedUse, maskOf, maskRows } from './masking.ts';

/** What a tool works with. One per MCP session; tools to come add to it (sessions). */
export interface ToolContext {
  /** The Store's Connections, each with its AI access in effect, None included. */
  connections(): AiConnectionList;
  /** Keeps a call in AI activity. The MCP server does it for every call: no tool needs to. */
  record(call: AiCall): void;
  /** Whether the tool of that name is turned on in Settings. */
  toolOn(name: string): boolean;
  /**
   * Runs `use` on a new session of the saved Connection, closed afterwards. The session is read only, on the
   * Engine too. Fails when the Connection needs the user (a password not saved, files not allowed, a host key
   * not trusted). AI access is not checked here.
   */
  session<T>(ref: ConnectionRef, use: (session: Session) => Promise<T>): Promise<T>;
  limits: Limits;
}

/** What a result given to an AI client may hold, and how long its statement may take. */
export interface Limits {
  rows: number;
  /** Of the rows, as JSON. */
  bytes: number;
  ms: number;
}

export const LIMITS: Limits = { rows: 200, bytes: 256 * 1024, ms: 30_000 };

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
    connections: context
      .connections()
      .connections.filter((connection) => connection.access !== 'none')
      .map(({ id, project, name, engine, tier, access }) => ({ id, project, name, engine, tier, access })),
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

type Named = { connection: string; project?: string };

/** What reading rows takes. */
const READS: AiAccess = 'read-only';

/** Whether a column of the Connection is masked: its values are never given to AI clients. */
export const maskedBy = ({ masking }: Pick<AiConnection, 'masking'>): ((column: string) => boolean) =>
  masking?.on ? maskOf(masking.patterns) : () => false;

/**
 * Of the read `sql`, which result columns to mask, by name. Refused, as `blocked`, when it uses a masked column
 * other than as a bare output column: in an expression, a function, `WHERE`, `JOIN`, `ORDER BY`, a subquery.
 */
export function unmasked(engine: Engine, sql: string, masked: (column: string) => boolean) {
  const { misused, outputs } = maskedUse(engine, sql, masked);
  if (misused !== undefined) {
    throw blocked(
      `The masked column ${misused} may only be read as a column of its own, whose values are masked; ` +
        'it may not be used in an expression, a function, WHERE, JOIN, ORDER BY or a subquery. ' +
        "The user masks columns in Agentable's Settings.",
    );
  }
  return outputs;
}

/**
 * Runs `use` on a session of a Connection that AI clients may see, with at least the AI access `least`. One
 * with AI access None is refused as if it were not there. `masked` tells its masked columns.
 */
async function connected<T>(
  context: ToolContext,
  { connection: id, project }: Named,
  least: AiAccess,
  use: (session: Session, engine: Engine, masked: (column: string) => boolean) => Promise<T>,
): Promise<T> {
  const found = context
    .connections()
    .connections.find((each) => each.id === id && each.project === project && each.access !== 'none');
  if (!found) throw new Error(`There is no connection ${id}; list_connections lists those you may use`);
  if (AI_ACCESS.indexOf(found.access) < AI_ACCESS.indexOf(least)) {
    throw blocked(
      `The connection ${id} has AI access ${found.access}, and this takes ${least} or more. ` +
        'The user can change that in Agentable\'s Settings.',
    );
  }
  const masked = maskedBy(found);
  return context.session({ id, ...(project !== undefined && { project }) }, (session) =>
    use(session, found.engine, masked),
  );
}

/** As `connected`, in `schema` or else the Connection's default one. */
function inSchema<T>(
  context: ToolContext,
  { schema, ...named }: Named & { schema?: string },
  least: AiAccess,
  use: (session: Session, schema: string, engine: Engine, masked: (column: string) => boolean) => Promise<T>,
): Promise<T> {
  return connected(context, named, least, async (session, engine, masked) => {
    const found = schema ?? (await session.schemas()).find((each) => each.isDefault)?.name;
    if (found === undefined) throw new Error('The connection has no default schema; name one');
    return use(session, found, engine, masked);
  });
}

/** The one statement of `sql` if it is a read, as `classify` tells; otherwise an error, before anything runs. */
export function readStatement(engine: Engine, sql: string): string {
  if (classify(engine, sql) !== 'read') {
    throw blocked('Only a single statement that reads is allowed here (SELECT, WITH, SHOW, VALUES, ...)');
  }
  return sql;
}

/**
 * Up to `rows` rows of the read `sql`, within `limits`, the values of the columns `masked` tells masked; `cut`
 * says what was left out, and why.
 */
async function readRows(
  session: Session,
  sql: string,
  limits: Limits,
  masked: (column: string) => boolean,
  rows = limits.rows,
) {
  const wanted = Math.min(rows, limits.rows);
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    void session.cancel().catch(() => {});
  }, limits.ms);
  const stopped = () => new Error(`The statement took longer than ${limits.ms / 1000} seconds and was stopped`);
  let result;
  try {
    result = await session.run(sql, wanted);
  } catch (error) {
    throw late ? stopped() : error;
  } finally {
    clearTimeout(timer);
  }
  // Stopped, some answer all the same: MySQL's SLEEP does.
  if (late) throw stopped();
  if (!('columns' in result)) return { columns: [], rows: [] };
  const columns = result.columns.map(({ name }) => name);
  const kept: Value[][] = [];
  let size = 2;
  for (const row of maskRows(columns, result.rows, masked)) {
    size += JSON.stringify(row).length + 1;
    if (size > limits.bytes) {
      return {
        columns,
        rows: kept,
        cut: `Only the first ${kept.length} rows: the result is limited to ${limits.bytes} bytes.`,
      };
    }
    kept.push(row);
  }
  return {
    columns,
    rows: kept,
    ...(result.more && { cut: `Only the first ${kept.length} rows; there are more.` }),
  };
}

const valueOutput = z
  .union([z.string(), z.null(), z.object({ hex: z.string() }).describe('Bytes, in hex')])
  .describe('As the database writes it');
const rowsOutput = {
  columns: z.array(z.string()),
  rows: z.array(z.array(valueOutput)).describe('Each one in the order of columns'),
  cut: z.string().optional().describe('Said when rows were left out, and why'),
};
const limitInput = z.number().int().positive().optional().describe(`How many rows at most; at most ${LIMITS.rows}`);

const listTables = tool({
  name: 'list_tables',
  title: 'List tables',
  description: 'Lists the tables of a schema of a connection, by name. Views are not listed.',
  kind: 'read',
  input: { ...connectionInput, schema: schemaInput },
  output: { schema: z.string(), tables: z.array(z.string()) },
  run: (context, args) =>
    inSchema(context, args, 'schema-only', async (session, schema) => ({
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
        masked: z
          .literal(true)
          .optional()
          .describe('Its values are masked: read it only as a column of its own, never in an expression or WHERE'),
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
    inSchema(context, args, 'schema-only', async (session, schema, _engine, masked) => {
      const structure = await session.table(schema, args.table);
      if (structure.columns.length === 0) throw new Error(`There is no table ${args.table} in ${schema}`);
      const columns = structure.columns.map((column) => ({ ...column, ...(masked(column.name) && { masked: true }) }));
      return { schema, table: args.table, ...structure, columns };
    }),
});

const sampleRows = tool({
  name: 'sample_rows',
  title: 'Sample rows',
  description:
    'Reads the first rows of a table, as they come; the values of masked columns are masked. Takes read-only ' +
    'access or more. Results are limited in rows, size and time.',
  kind: 'read',
  input: {
    ...connectionInput,
    schema: schemaInput,
    table: z.string().describe('The table, as list_tables gives it'),
    limit: limitInput,
  },
  output: { schema: z.string(), table: z.string(), ...rowsOutput },
  run: (context, args) =>
    inSchema(context, args, READS, async (session, schema, engine, masked) => {
      const from = `${quoteName(engine, schema)}.${quoteName(engine, args.table)}`;
      const read = await readRows(session, `SELECT * FROM ${from}`, context.limits, masked, args.limit ?? 20);
      return { schema, table: args.table, ...read };
    }),
});

const sqlInput = z
  .string()
  .describe("One statement that reads, in the connection's SQL; it runs in the connection's default schema");

const query = tool({
  name: 'query',
  title: 'Run a read query',
  description:
    'Runs one statement that reads (SELECT, WITH, SHOW, VALUES, ...) and answers its rows. Several statements, ' +
    'or one that may write, are refused; it runs in a read-only session. A masked column (describe_table ' +
    'marks them) may only be read as a column of its own, and its values are masked. Takes read-only access ' +
    'or more. Results are limited in rows, size and time.',
  kind: 'read',
  input: { ...connectionInput, sql: sqlInput, limit: limitInput },
  output: rowsOutput,
  run: (context, args) =>
    connected(context, args, READS, (session, engine, masked) => {
      const sql = readStatement(engine, args.sql);
      return readRows(session, sql, context.limits, unmasked(engine, sql, masked), args.limit);
    }),
});

interface PlanOutput {
  type: string;
  object?: string;
  note?: string;
  rows?: string;
  children: PlanOutput[];
}
const planNode: z.ZodType<PlanOutput> = z.object({
  type: z.string().describe('What the step does, as the database calls it'),
  object: z.string().optional().describe('The table or index it works on'),
  note: z.string().optional(),
  rows: z.string().optional().describe('How many rows the database expects'),
  get children() {
    return z.array(planNode);
  },
});

const explain = tool({
  name: 'explain',
  title: 'Explain a query',
  description:
    'Answers the plan of one statement that reads, as a tree of steps, without running it. Takes read-only ' +
    'access or more.',
  kind: 'read',
  input: { ...connectionInput, sql: sqlInput },
  output: { plan: z.array(planNode) },
  run: (context, args) =>
    connected(context, args, READS, async (session, engine, masked) => {
      const sql = readStatement(engine, args.sql);
      unmasked(engine, sql, masked);
      return { plan: await session.explain(sql) };
    }),
});

/** Every tool, in the order AI clients and Settings list them. A new tool is added here. */
export const TOOLS: readonly Tool[] = [listConnections, listTables, describeTable, sampleRows, query, explain];
