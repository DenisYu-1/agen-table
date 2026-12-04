import {
  AI_ACCESS,
  ENGINES,
  TIERS,
  type AiAccess,
  type AiConnection,
  type AiConnectionList,
  type ConnectionRef,
  type Engine,
  type ReadOrWrite,
  type SavedQueryList,
  type SavedQueryRef,
  type StatementResult,
  type Value,
} from '@agentable/shared';
import { classify, quoteName, statementKind } from '@agentable/shared/sql';
import { editableIndexes, indexRowsOf, schemaSql, type IndexChange } from '@agentable/shared/indexChanges';
import { rowsOf, type ColumnChange, type ColumnDraft } from '@agentable/shared/schemaChanges';
import type { SchemaChange } from '@agentable/shared/schemaDown';
import { FILE_FORMATS, type FileFormat, type SqlFileSettings } from '@agentable/shared/sqlFile';
import { z, type ZodRawShape } from 'zod';
import type { AiCall } from '../aiActivity.ts';
import { aiConnectionOf } from '../aiSettings.ts';
import type { Session } from '../drivers/driver.ts';
import { GENERATORS, writeSqlFile } from '../schemaFile.ts';
import type { ApprovalRequest } from './approval.ts';
import { blocked } from './refused.ts';
import {
  maskedUse,
  maskedWrite,
  maskOf,
  maskRows,
  NOTHING_MASKED,
  type Masked,
  type WholeRow,
} from './masking.ts';

/** What a tool works with. One per MCP session. */
export interface ToolContext {
  /** The Store's Connections, each with its AI access in effect, None included. */
  connections(): AiConnectionList;
  /** Keeps a call in AI activity. The MCP server does it for every call: no tool needs to. */
  record(call: AiCall): void;
  /** Whether the tool of that name is turned on in Settings. */
  toolOn(name: string): boolean;
  /**
   * Runs `use` on a new session of the saved Connection, closed afterwards. The session is read only, on the
   * Engine too, unless `writable`: then it is as the Connection says (a Read-only connection stays read only).
   * Fails when the Connection needs the user (a password not saved, files not allowed, a host key not trusted).
   * AI access is not checked here.
   */
  session<T>(ref: ConnectionRef, use: (session: Session) => Promise<T>, options?: { writable?: boolean }): Promise<T>;
  /**
   * Asks the user to allow what an AI client wants to do, in the native dialog. Throws `denied(...)` when they
   * deny it or do not answer in time; what they allowed for the session is not asked again.
   */
  approve(request: ApprovalRequest): Promise<void>;
  /** How each Project writes its Migrations: its format, and the folder and pattern of a format. */
  fileSettings: { format(project: string): FileFormat; get(project: string, format: FileFormat): SqlFileSettings };
  /** The Saved queries: the user's own, and each opened Project's. `read` answers undefined for none of that name. */
  savedQueries: { list(): SavedQueryList; read(ref: SavedQueryRef): string | undefined };
  limits: Limits;
}

/** About the call a tool is running. */
export interface Call {
  /** The AI client, as it named itself. */
  client: string;
}

/** What a result given to an AI client may hold, and how long its statement may take. */
export interface Limits {
  rows: number;
  /** Of the rows, as JSON. */
  bytes: number;
  ms: number;
}

export const LIMITS: Limits = { rows: 200, bytes: 256 * 1024, ms: 30_000 };

export { RefusedCall, blocked, denied } from './refused.ts';

/**
 * One MCP tool. `kind` says whether it may change a database: Settings show it, and AI access is checked
 * against it.
 */
export interface Tool<Input extends ZodRawShape = ZodRawShape> {
  name: string;
  title: string;
  description: string;
  kind: ReadOrWrite;
  input: Input;
  output: ZodRawShape;
  /** The structured result. A throw is the error the AI client is shown. */
  run(context: ToolContext, args: z.infer<z.ZodObject<Input>>, call: Call): Promise<Record<string, unknown>>;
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
export const maskedBy = ({ masking }: Pick<AiConnection, 'masking'>): Masked =>
  masking?.on ? maskOf(masking.patterns) : NOTHING_MASKED;

const MASKED_WHERE = "The user masks columns in Agentable's Settings.";

/**
 * Of the read `sql`, which result columns to mask, by name, and the whole rows it uses. Refused, as `blocked`,
 * when it uses a masked column other than as a bare output column: in an expression, a function, `WHERE`, `JOIN`,
 * `ORDER BY`, a subquery.
 */
export function unmasked(engine: Engine, sql: string, masked: Masked): { outputs: Masked; rows: WholeRow[] } {
  const { misused, outputs, rows } = maskedUse(engine, sql, masked);
  if (misused !== undefined) {
    throw blocked(
      `The masked column ${misused} may only be read as a column of its own, whose values are masked; ` +
        `it may not be used in an expression, a function, WHERE, JOIN, ORDER BY or a subquery. ${MASKED_WHERE}`,
    );
  }
  return { outputs, rows };
}

/**
 * The whole rows a statement that may write uses. Refused, as `blocked`, when it uses a masked column other than as
 * what it assigns to (`SET column = ...`, the column list of `INSERT`): no masked value is copied, compared or
 * answered.
 */
function unmaskedWrite(engine: Engine, sql: string, masked: Masked): WholeRow[] {
  const { misused, rows } = maskedWrite(engine, sql, masked);
  if (misused !== undefined) {
    throw blocked(
      `The masked column ${misused} may only be assigned to in a write (SET ${misused} = ..., or the column ` +
        `list of INSERT); its values may not be copied, compared or answered. ${MASKED_WHERE}`,
    );
  }
  return rows;
}

/**
 * Refuses, as `blocked`, a whole row (`row_to_json(t)`, `t.*` in a function, a copied `*`) of a table with masked
 * columns: it would carry their values. A row of a subquery, or of a table not found, is refused too.
 */
async function refuseMaskedRows(session: Session, rows: readonly WholeRow[], masked: Masked) {
  if (masked === NOTHING_MASKED || rows.length === 0) return;
  let defaultSchema: string | undefined;
  for (const { alias, table } of rows) {
    if (table) {
      const name = table.at(-1)!;
      const schema = table.at(-2) ?? (defaultSchema ??= (await session.schemas()).find((each) => each.isDefault)?.name);
      const { columns } = schema === undefined ? { columns: [] } : await session.table(schema, name);
      if (columns.length > 0 && !columns.some((column) => masked(column.name))) continue;
    }
    throw blocked(
      `${alias} is used as a whole row (as in row_to_json(${alias}), ${alias}.* in a function, or a * that is ` +
        'copied or answered by a write), and its columns are masked or not known; name its columns instead. ' +
        MASKED_WHERE,
    );
  }
}

/**
 * Runs `use` on a session of a Connection that AI clients may see, with at least the AI access `least`. One
 * with AI access None is refused as if it were not there. `masked` tells its masked columns.
 */
async function connected<T>(
  context: ToolContext,
  { connection: id, project }: Named,
  least: AiAccess,
  use: (session: Session, engine: Engine, masked: Masked) => Promise<T>,
): Promise<T> {
  const found = allowed(context, { connection: id, project }, least);
  const masked = maskedBy(found);
  return context.session({ id, ...(project !== undefined && { project }) }, (session) =>
    use(session, found.engine, masked),
  );
}

/** The Connection, if AI clients may see it and it has at least the AI access `least`; else an error. */
function allowed(context: ToolContext, { connection: id, project }: Named, least: AiAccess): AiConnection {
  const found = aiConnectionOf(context.connections(), { id, ...(project !== undefined && { project }) });
  if (!found || found.access === 'none') throw new Error(`There is no connection ${id}; list_connections lists those you may use`);
  if (AI_ACCESS.indexOf(found.access) < AI_ACCESS.indexOf(least)) {
    throw blocked(
      `The connection ${id} has AI access ${found.access}, and this takes ${least} or more. ` +
        'The user can change that in Agentable\'s Settings.',
    );
  }
  return found;
}

/** As `connected`, in `schema` or else the Connection's default one. */
function inSchema<T>(
  context: ToolContext,
  { schema, ...named }: Named & { schema?: string },
  least: AiAccess,
  use: (session: Session, schema: string, engine: Engine, masked: Masked) => Promise<T>,
): Promise<T> {
  return connected(context, named, least, async (session, engine, masked) => {
    const found = schema ?? (await session.schemas()).find((each) => each.isDefault)?.name;
    if (found === undefined) throw new Error('The connection has no default schema; name one');
    return use(session, found, engine, masked);
  });
}

/** Throws unless `sql` is one statement that reads, as `classify` tells: before anything runs. */
export function assertRead(engine: Engine, sql: string): void {
  if (classify(engine, sql) !== 'read') {
    throw blocked('Only a single statement that reads is allowed here (SELECT, WITH, SHOW, VALUES, ...)');
  }
}

/**
 * Up to `rows` rows of the read `sql`, within `limits`, the values of the columns `masked` tells masked; `cut`
 * says what was left out, and why.
 */
async function readRows(
  session: Session,
  sql: string,
  limits: Limits,
  masked: Masked,
  rows = limits.rows,
) {
  const result = await runTimed(session, sql, limits, rows);
  return 'columns' in result ? rowsWithin(result, limits, masked) : { columns: [], rows: [] };
}

/**
 * Runs `sql`, answering up to `rows` rows, and stops it at the time limit. `rows` undefined: all of its rows, as
 * a statement that may write must be read to its end to be done.
 */
async function runTimed(
  session: Session,
  sql: string,
  limits: Limits,
  rows: number | undefined,
): Promise<StatementResult> {
  const wanted = rows === undefined ? undefined : Math.min(rows, limits.rows);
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
  return result;
}

/**
 * The rows of `result` that fit in `limits`, the values of the columns `masked` tells masked; `cut` says what was
 * left out, and why.
 */
function rowsWithin(
  result: Extract<StatementResult, { columns: unknown }>,
  limits: Limits,
  masked: Masked,
) {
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

/** Runs the read `sql` for `query` and `run_saved_query`: read checks, masking and limits. */
const runRead = (context: ToolContext, args: Named & { sql: string; limit?: number | undefined }) =>
  connected(context, args, READS, async (session, engine, masked) => {
    assertRead(engine, args.sql);
    const { outputs, rows } = unmasked(engine, args.sql, masked);
    await refuseMaskedRows(session, rows, masked);
    return readRows(session, args.sql, context.limits, outputs, args.limit);
  });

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
  run: (context, args) => runRead(context, args),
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
      assertRead(engine, args.sql);
      await refuseMaskedRows(session, unmasked(engine, args.sql, masked).rows, masked);
      return { plan: await session.explain(args.sql) };
    }),
});

/** What writing takes. */
const WRITES: AiAccess = 'read-write';

/**
 * Lets a write through, or throws why not: it takes Read-write AI access, a Connection that is not a Read-only
 * connection, and the user's yes when the Connection asks before writes, or always for a request allowed
 * `onlyOnce`. Checked in that order, so the user is asked only for what may run. Answers the Connection.
 */
export async function writeAllowed(
  context: ToolContext,
  named: Named,
  call: Call,
  request: Pick<ApprovalRequest, 'action' | 'details' | 'onlyOnce'>,
): Promise<AiConnection> {
  const found = allowed(context, named, WRITES);
  if (found.readOnly) {
    throw blocked(`The connection ${found.id} is a Read-only connection: no write is let through.`);
  }
  if (found.askBeforeWrites || request.onlyOnce) {
    await context.approve({ client: call.client, connection: found, ...request });
  }
  return found;
}

/**
 * Runs `sql`, one statement that may write, for `execute` and `run_saved_query`: write and masking checks, then the
 * user's yes to `action` when the Connection asks before writes.
 */
async function runWrite(context: ToolContext, args: Named & { sql: string }, call: Call, action: string) {
  const connection = allowed(context, args, WRITES);
  const { engine } = connection;
  const kind = statementKind(engine, args.sql);
  if (kind === 'not-one') throw blocked('One statement at a time');
  const masked = maskedBy(connection);
  const reads = kind === 'read';
  // A read keeps to a read's rules; anything else may name a masked column only as what it assigns to.
  const { outputs, rows } = reads
    ? unmasked(engine, args.sql, masked)
    : { outputs: masked, rows: unmaskedWrite(engine, args.sql, masked) };
  const ref = { id: connection.id, ...(connection.project !== undefined && { project: connection.project }) };
  if (masked !== NOTHING_MASKED && rows.length > 0) {
    await context.session(ref, (session) => refuseMaskedRows(session, rows, masked));
  }
  await writeAllowed(context, args, call, { action, details: args.sql });
  return context.session(
    ref,
    async (session) => {
      const result = await runTimed(session, args.sql, context.limits, reads ? context.limits.rows : undefined);
      // Rows it answers (RETURNING) are masked by column name, as a read's.
      if ('columns' in result) return rowsWithin(result, context.limits, outputs);
      return result.affected === undefined ? {} : { affected: result.affected };
    },
    { writable: true },
  );
}

const execute = tool({
  name: 'execute',
  title: 'Run a write',
  description:
    'Runs one statement that may write or change the schema (INSERT, UPDATE, DELETE, CREATE, ...). Takes ' +
    'read-write access, on a connection that is not read-only. Unless the user turned it off, they are asked ' +
    'first in a dialog and may deny it; a write not answered in time is denied. A masked column may only be ' +
    'assigned to (SET, the column list of INSERT), never read, compared or returned. Answers how many rows it ' +
    'changed, or its rows, within the limits.',
  kind: 'write',
  input: {
    ...connectionInput,
    sql: z.string().describe("One statement, in the connection's SQL; it runs in the connection's default schema"),
  },
  output: {
    affected: z.number().optional().describe('How many rows it changed, when the database says'),
    columns: rowsOutput.columns.optional(),
    rows: rowsOutput.rows.optional(),
    cut: rowsOutput.cut,
  },
  run: (context, args, call) => runWrite(context, args, call, 'Run this SQL'),
});

const listSavedQueries = tool({
  name: 'list_saved_queries',
  title: 'List saved queries',
  description:
    "Lists the user's Saved queries: their own, and each opened Project's, by name, with how each begins. " +
    'run_saved_query runs one against a connection.',
  kind: 'read',
  input: {},
  output: {
    queries: z.array(
      z.object({
        name: z.string(),
        project: z.string().optional().describe("The Project folder it is in; none for the user's own"),
        sql: z.string().describe('How it begins, on one line'),
      }),
    ),
    problems: z.array(z.string()).optional().describe('Why some are not listed'),
  },
  run: async (context) => {
    const { queries, problems } = context.savedQueries.list();
    return { queries, ...(problems.length > 0 && { problems }) };
  },
});

const runSavedQuery = tool({
  name: 'run_saved_query',
  title: 'Run a saved query',
  description:
    'Runs a Saved query, as list_saved_queries lists it, against a connection. One that reads runs as query ' +
    'does (read-only access or more, masked columns, limits); anything else runs as execute does (read-write ' +
    'access, one statement, and the user is asked first unless they turned that off).',
  kind: 'write',
  input: {
    name: z.string().describe('The Saved query, as list_saved_queries gives it'),
    queryProject: z
      .string()
      .optional()
      .describe("The Project the Saved query is in, as list_saved_queries gives it; none for the user's own"),
    ...connectionInput,
    limit: limitInput,
  },
  output: execute.output,
  run: async (context, { name, queryProject, limit, ...named }, call) => {
    const sql = context.savedQueries.read({ name, ...(queryProject !== undefined && { project: queryProject }) });
    if (sql === undefined) throw new Error(`There is no saved query ${name}; list_saved_queries lists them`);
    const { engine } = allowed(context, named, READS);
    if (classify(engine, sql) === 'read') return runRead(context, { ...named, sql, limit });
    return runWrite(context, { ...named, sql }, call, `Run the saved query ${name}`);
  },
});

const columnDraftInput = {
  type: z.string().describe('As the database writes it, such as VARCHAR(20)'),
  nullable: z.boolean(),
  default: z.string().optional().describe('The SQL expression of its default; left out, none'),
};
const columnChangeInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('add'), column: z.object({ name: z.string(), ...columnDraftInput }) }),
  z.object({ kind: z.literal('rename'), from: z.string(), to: z.string() }),
  z.object({
    kind: z.literal('change'),
    name: z.string().describe('The column, by its name after any rename'),
    to: z.object(columnDraftInput).describe('What it is to be'),
  }),
  z.object({ kind: z.literal('drop'), name: z.string() }),
]);
const indexChangeInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('add'),
    index: z.object({
      name: z.string(),
      columns: z.array(z.string()).min(1).describe('Column names, or expressions'),
      unique: z.boolean(),
    }),
  }),
  z.object({ kind: z.literal('rename'), from: z.string(), to: z.string() }),
  z.object({ kind: z.literal('drop'), name: z.string() }),
]);

/**
 * The column changes as `schemaSql` takes them, checked against the columns `before`: a change names a column that
 * is there by then. In an order that works, as the form's: renames and changes, then removals, then additions.
 */
function columnChangesOf(table: string, before: readonly ColumnDraft[], asked: z.infer<typeof columnChangeInput>[]) {
  // Each column there by now, by its name now, as it was read.
  const now = new Map(before.map((column) => [column.name, column]));
  const there = (name: string) => {
    const found = now.get(name);
    if (!found) throw new Error(`There is no column ${name} in ${table}`);
    return found;
  };
  const changes = asked.map((change): ColumnChange => {
    switch (change.kind) {
      case 'add':
        return change;
      case 'rename':
        now.set(change.to, there(change.from));
        now.delete(change.from);
        return change;
      case 'change': {
        const to: ColumnDraft = {
          name: change.name,
          type: change.to.type,
          nullable: change.to.nullable,
          ...(change.to.default !== undefined && { default: change.to.default }),
        };
        return { kind: 'change', name: change.name, from: there(change.name), to };
      }
      case 'drop':
        there(change.name);
        now.delete(change.name);
        return change;
    }
  });
  const of = (...kinds: ColumnChange['kind'][]) => changes.filter(({ kind }) => kinds.includes(kind));
  return [...of('rename', 'change'), ...of('drop'), ...of('add')];
}

/** The index changes, checked against the indexes `before`, in the form's order: drops, renames, additions. */
function indexChangesOf(table: string, before: readonly { name: string }[], asked: IndexChange[]) {
  const names = new Set(before.map(({ name }) => name));
  for (const change of asked) {
    const name = change.kind === 'drop' ? change.name : change.kind === 'rename' ? change.from : undefined;
    if (name !== undefined && !names.has(name)) {
      throw new Error(`There is no index ${name} on ${table} that can be changed`);
    }
  }
  const of = (kind: IndexChange['kind']) => asked.filter((change) => change.kind === kind);
  return [...of('drop'), ...of('rename'), ...of('add')];
}

const proposeMigration = tool({
  name: 'propose_migration',
  title: 'Propose a Migration',
  description:
    "Writes a change to a table's columns and indexes as a Migration file in the connection's Project, in the " +
    `Project's format (${FILE_FORMATS.map(({ label }) => label).join(', ')}: the one its last Migration was made ` +
    'in, else the only one set up for it, else plain SQL). The user is shown every file first and may deny it. The Migration is never run: the database is ' +
    'not changed. Takes read-write access, on a connection of a Project that is not read-only.',
  kind: 'write',
  input: {
    ...connectionInput,
    schema: schemaInput,
    table: z.string().describe('The table, as list_tables gives it'),
    columns: z.array(columnChangeInput).optional().describe('In the order they are made'),
    indexes: z.array(indexChangeInput).optional().describe("Indexes that are not a key's"),
  },
  output: {
    file: z.string().describe("Where the Migration was written, from the Project's folder"),
    format: z.enum(FILE_FORMATS.map(({ id }) => id) as [FileFormat, ...FileFormat[]]),
    statements: z.array(z.string()).describe('The SQL it runs, when it is run'),
  },
  run: async (context, args, call) => {
    const { project } = allowed(context, args, WRITES);
    if (project === undefined) {
      throw new Error(`The connection ${args.connection} belongs to no Project: a Migration is written in a Project`);
    }
    const { schema, engine, structure } = await inSchema(context, args, WRITES, async (session, schema, engine) => ({
      schema,
      engine,
      structure: await session.table(schema, args.table),
    }));
    if (structure.columns.length === 0) throw new Error(`There is no table ${args.table} in ${schema}`);
    const before = {
      columns: rowsOf(structure.columns).map(({ draft }) => draft),
      indexes: indexRowsOf(editableIndexes(engine, structure)).map(({ draft }) => draft),
    };
    const columns = columnChangesOf(args.table, before.columns, args.columns ?? []);
    const indexes = indexChangesOf(args.table, before.indexes, args.indexes ?? []);
    const statements = schemaSql(engine, { schema, table: args.table }, columns, indexes, structure);
    const change: SchemaChange = { engine, schema, table: args.table, columns, indexes, before };

    const format = context.fileSettings.format(project);
    const generator = GENERATORS[format];
    const request = { table: args.table, statements, change, ...context.fileSettings.get(project, format) };
    // One moment for the file shown and the file written: the same name, the same text.
    const now = new Date();
    const shown = writeSqlFile(generator, project, request, now);
    if (shown.problem !== undefined) throw new Error(shown.problem);
    const text = generator.text({ statements, change, now });
    if (typeof text !== 'string') throw new Error(text.problem);
    const details = `${shown.relative}\n\n${text}`;
    // Every Migration file is seen before it is written, whatever the Connection's "Ask before writes" says.
    await writeAllowed(context, args, call, { action: 'Write this Migration', details, onlyOnce: true });
    const written = writeSqlFile(generator, project, { ...request, create: true }, now);
    if (!written.created) throw new Error(`${written.relative} is there already; nothing was written`);
    return { file: written.relative!, format, statements };
  },
});

/** Every tool, in the order AI clients and Settings list them. A new tool is added here. */
export const TOOLS: readonly Tool[] = [
  listConnections,
  listTables,
  describeTable,
  sampleRows,
  query,
  explain,
  execute,
  listSavedQueries,
  runSavedQuery,
  proposeMigration,
];
