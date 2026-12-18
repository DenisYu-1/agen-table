/**
 * The database tools an Embedding host lends to AI clients (ADR 0001). They hold no AI access check, approval or
 * log: each says the Level it needs, and the host decides who may call it.
 */
import { safetyOf, type ConnectQuestions, type Connection, type ConnectionInput, type ConnectionRef, type Engine, type ResultColumn, type Value } from '@agentable/shared';
import { classify, splitStatements, writeLevelOf } from '@agentable/shared/sql';
import { z } from 'zod';
import type { connectionsFile } from './connections.ts';
import type { Session } from './drivers/driver.ts';
import type { McpLevel, McpScope, McpTool, McpTools } from './mcpContract.ts';
import type { sessionsFor } from './openSession.ts';
import type { passwordsIn } from './passwords.ts';
import type { projectsIn } from './projects.ts';

interface McpDependencies {
  personal: ReturnType<typeof connectionsFile>;
  projects: ReturnType<typeof projectsIn>;
  allowProject?: (folder: string) => boolean | Promise<boolean>;
  passwords: ReturnType<typeof passwordsIn>;
  /** Aborted when the handler closes. */
  closing: AbortSignal;
  /** How long one call may take. */
  timeoutMs?: number;
  /** The way to a session, whose tunnel and session close when `signal` aborts. */
  sessions: (signal: AbortSignal) => ReturnType<typeof sessionsFor>;
}

/** Under the 60 s after which AI clients give up, with room to close the session. */
const CALL_TIMEOUT_MS = 50_000;
const DEFAULT_ROWS = 100;
const MAX_ROWS = 1000;
/** Of one value, and of all rows of an answer, in characters: what one call may put into an AI client's context. */
const MAX_CELL = 10_000;
const MAX_ANSWER = 100_000;

/** The leading `items` that fit in an answer. */
function fitting<T>(items: T[]): { kept: T[]; cut: boolean } {
  let size = 0;
  const over = items.findIndex((item) => (size += JSON.stringify(item).length) > MAX_ANSWER);
  return over < 0 ? { kept: items, cut: false } : { kept: items.slice(0, over), cut: true };
}

const HIDDEN = '●●●';

/** MySQL's `'name'@'address'`, and an address by itself: the Engine may name the client's, or what a name led to. */
const ADDRESSES = [/'[^'\n]*'@'[^'\n]*'/g, /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, /(?<![\w:])(?:[\da-f]{1,4}:){2,}(?::?[\da-f]{1,4})*(?![\w:])/gi];

/** `message` with each of `values` and every address hidden. */
function scrub(message: string, values: (string | number | undefined)[]): string {
  const known = values
    .flatMap((value) => (value === undefined || value === '' ? [] : [String(value)]))
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const named = known.length ? message.replace(new RegExp(`(?<!\\w)(?:${known.join('|')})(?!\\w)`, 'gi'), HIDDEN) : message;
  return ADDRESSES.reduce((text, address) => text.replace(address, HIDDEN), named);
}

/** Why a sign-in failed, by the error's code alone: its words may name the server, the user or both. */
function unreachable(error: Error): Error {
  if (/^no answer within \d+ seconds$/.test(error.message)) return new Error(`could not connect to the database: ${error.message}`);
  const cause = error.cause as (NodeJS.ErrnoException & { errors?: NodeJS.ErrnoException[] }) | undefined;
  const code = cause?.code ?? cause?.errors?.[0]?.code;
  return new Error(`could not connect to the database${code ? ` (${code})` : ''}; test the connection in the app`);
}

/** Letters, digits and `._:+[]-`, with `user@` before it; no part starts with `-`. */
const PLAIN_HOST = /^(?!-)(?!.*@-)[\p{L}\p{N}._:+[\]@-]+$/u;

/**
 * A Project's file is anyone's who works there to write, an AI client too, and no one is asked before a lent tool
 * connects: it may not say what runs on this machine.
 */
function runsNothing(target: ConnectionInput) {
  if (target.engine === 'sqlite' || !target.sshHost) return;
  if (target.sshPath !== undefined) {
    throw new Error(
      "this project connection names the ssh program to run (sshPath), which these tools never do; remove it from the project's file, or use a personal connection",
    );
  }
  // The system `ssh` puts the name into commands of the user's configuration that a shell runs (`%h` in
  // `ProxyCommand`, `Match exec`), and before OpenSSH 9.6 it does so whatever the name holds.
  if (target.sshAuth === 'system' && !PLAIN_HOST.test(target.sshHost)) {
    throw new Error(
      'this project connection has an SSH host that is not a plain host name or alias (sshHost), so these tools do not hand it to ssh',
    );
  }
}

/**
 * How a session differs from its Connection, and what refuses it. What a Project's file runs on connect is never
 * run: its Level was not told, and the file may be changed after any look at it.
 */
function ofFile(
  { project }: ConnectionRef,
  change: Partial<ConnectionInput> | undefined,
): [Partial<ConnectionInput> | undefined, typeof runsNothing?] {
  if (project === undefined) return [change];
  return [{ ...change, runOnConnect: undefined }, runsNothing];
}

/** Why a call cannot go on, when going on would take an answer from the user. */
function unanswerable(asked: ConnectQuestions): string {
  let needs = 'this connection needs a password that is not saved';
  if (asked.sshSecretNeeded !== undefined) needs = 'this connection needs an SSH password or passphrase that is not saved';
  if (asked.filesToAllow) needs = 'this connection names files that the user has not allowed yet';
  if (asked.hostKey) needs = 'the SSH server\'s host key is not trusted yet';
  return `${needs}; connect it in the app first`;
}

/** `answer` with each of its lists cut to what fits. */
function bounded(answer: Record<string, unknown>): object {
  let truncated = false;
  const entries = Object.entries(answer).map(([key, value]) => {
    if (!Array.isArray(value)) return [key, value];
    const { kept, cut } = fitting(value);
    truncated ||= cut;
    return [key, kept];
  });
  return Object.assign(Object.fromEntries(entries), truncated ? { truncated: true } : {});
}

/** Rows as objects, by column name, within the bounds of an answer. */
function answerOf(columns: ResultColumn[], rows: Value[][], more: boolean) {
  const names = columns.map(({ name }) => name);
  const twice = names.find((name, at) => names.indexOf(name) !== at);
  // A host hides values by their key: under any other key, a second column of the name would not be hidden.
  if (twice !== undefined) throw new Error(`two columns are called ${twice}; give each column its own name with AS`);
  let cut = false;
  const short = (text: string) => {
    if (text.length <= MAX_CELL) return text;
    cut = true;
    return `${text.slice(0, MAX_CELL)}…`;
  };
  const valueOf = (value: Value) => {
    if (value === null) return null;
    return typeof value === 'string' ? short(value) : { hex: short(value.hex) };
  };
  const { kept, cut: dropped } = fitting(
    rows.map((row) => Object.fromEntries(row.map((value, at) => [names[at]!, valueOf(value)]))),
  );
  return { columns: names, rows: kept, ...((more || cut || dropped) && { truncated: true as const }) };
}

/** A tool whose `run` and `levelFor` get their arguments checked against its own schema. */
function tool<Shape extends z.ZodRawShape>(of: {
  name: string;
  description: string;
  level: McpLevel;
  inputSchema: Shape;
  levelFor?(args: z.infer<z.ZodObject<Shape>>, scope: McpScope): Promise<McpLevel>;
  run(args: z.infer<z.ZodObject<Shape>>, scope: McpScope): Promise<object>;
}): McpTool {
  const schema = z.object(of.inputSchema);
  const checked = (args: Record<string, unknown>) => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`invalid arguments: ${z.prettifyError(parsed.error)}`);
    return parsed.data as z.infer<z.ZodObject<Shape>>;
  };
  const { levelFor, run, ...described } = of;
  return {
    ...described,
    ...(levelFor && { levelFor: async (args, scope) => levelFor(checked(args), scope) }),
    run: async (args, scope) => run(checked(args), scope),
  };
}

/** A Connection that may be reached from a scope, and where it is saved. */
interface Reachable {
  connection: Connection;
  ref: ConnectionRef;
}

export function mcpTools(dependencies: McpDependencies): McpTools {
  const { personal, projects, allowProject, sessions, passwords, closing, timeoutMs = CALL_TIMEOUT_MS } = dependencies;
  /** The scope's Project's, then the Personal ones. A Project that cannot be read does not hide the others. */
  async function reachable(scope: McpScope): Promise<{ found: Reachable[]; problem?: Error }> {
    let shared: Reachable[] = [];
    let problem: Error | undefined;
    if (scope.project !== undefined) {
      try {
        const path = await projects.open(scope.project, allowProject);
        shared = projects
          .file(path)
          .list()
          .map((connection) => ({ connection, ref: { id: connection.id, project: path } }));
      } catch (error) {
        problem = error as Error;
      }
    }
    const mine = personal.list().map((connection) => ({ connection, ref: { id: connection.id } }));
    return { found: [...shared, ...mine], problem };
  }

  async function find(id: string, scope: McpScope): Promise<Reachable | undefined> {
    const { found, problem } = await reachable(scope);
    const one = found.find(({ connection }) => connection.id === id);
    if (!one && problem) throw problem;
    return one;
  }

  async function named(id: string, scope: McpScope): Promise<Reachable> {
    const one = await find(id, scope);
    if (!one) throw new Error(`There is no such connection: ${id}`);
    return one;
  }

  /**
   * `work` on a session of its own. Fails, and ends the session, when the caller gives up or the call takes too
   * long. No error says where the Connection goes or as whom.
   * ponytail: each call connects anew, tunnel included; keep sessions once that is too slow.
   */
  function onSession<T extends object>(
    scope: McpScope,
    of: () => Promise<Reachable>,
    change: Partial<ConnectionInput> | undefined,
    work: (session: Session, engine: Engine) => Promise<T>,
  ) {
    return within(scope, async (signal) => {
      const one = await of();
      const { connection, ref } = one;
      const opened = await sessions(signal)
        .open(ref, {}, undefined, ...ofFile(ref, change))
        .catch(async (error: Error) => {
          // With a cause it is the database's or the tunnel's own, which may name an address or a user.
          if (error.cause === undefined || connection.engine === 'sqlite') throw await scrubbed(error, one);
          throw unreachable(error);
        });
      if (!opened.session) throw new Error(unanswerable(opened.asked));
      try {
        return await work(opened.session, connection.engine);
      } catch (error) {
        throw await scrubbed(error as Error, one);
      } finally {
        await opened.session.close();
      }
    });
  }

  /** `work` on a session in which the Engine itself cannot write. */
  const reading = <T extends object>(id: string, scope: McpScope, work: (session: Session, engine: Engine) => Promise<T>) =>
    // What the user wants run on connect, and the time zone, are statements that a read-only session refuses.
    onSession(scope, () => named(id, scope), { readOnly: true, timeZone: undefined, runOnConnect: undefined }, work);

  /** `work` on a session that may write; a Read-only connection is refused before it is reached. */
  const writing = <T extends object>(id: string, scope: McpScope, work: (session: Session, engine: Engine) => Promise<T>) =>
    onSession(
      scope,
      async () => {
        const one = await named(id, scope);
        if (safetyOf(one.connection).readOnly) throw new Error('This connection is read only; nothing can be written');
        return one;
      },
      undefined,
      work,
    );

  /** `work`, but not for longer than a call may take; the signal it is given aborts when it is given up. */
  async function within<T>(scope: McpScope, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const late = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([closing, late, ...(scope.signal ? [scope.signal] : [])]);
    const over = () => {
      if (late.aborted) return new Error(`the call took too long: more than ${timeoutMs / 1000} seconds`);
      return new Error(closing.aborted ? 'Agentable is closing' : 'the call was given up');
    };
    if (signal.aborted) throw over();
    let abort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = () => reject(over());
      signal.addEventListener('abort', abort);
    });
    const done = work(signal);
    try {
      return await Promise.race([done, aborted]);
    } catch (error) {
      // What fails after the session was ended under it says only that.
      throw signal.aborted ? over() : error;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  /** The error again, without where the Connection goes, as whom, and with what. */
  async function scrubbed(error: Error, { connection, ref }: Reachable): Promise<Error> {
    if (connection.engine === 'sqlite') return new Error(error.message);
    const { host, port, user, sshHost, sshPort, sshUser } = connection;
    const owner = { id: ref.id, project: ref.project };
    const { password } = await passwords.find(owner, connection, 'password').catch(() => ({ password: undefined }));
    return new Error(scrub(error.message, [host, port, user, password, sshHost, sshPort, sshUser]));
  }

  const id = z.string().min(1).describe('The id of the connection, as db_connections lists it');

  const connections = tool({
    name: 'db_connections',
    description:
      "Lists the database connections you can use: the project's and the personal ones. Pass `connection` of one to the other database tools.",
    level: 'browse',
    inputSchema: {},
    async run(_args, scope) {
      const { found, problem } = await reachable(scope);
      return {
        connections: found.map(({ connection, ref }) => {
          const { tier, readOnly } = safetyOf(connection);
          const { id, name, engine } = connection;
          return { connection: id, name, engine, tier, readOnly, project: ref.project !== undefined };
        }),
        ...(problem && { problem: problem.message }),
      };
    },
  });

  const query = tool({
    name: 'db_query',
    description:
      'Runs one statement that reads (SELECT, SHOW, EXPLAIN, WITH) in a read-only session, and answers its rows as objects keyed by column name. ' +
      `At most ${DEFAULT_ROWS} rows unless \`limit\` says otherwise; \`truncated\` says that rows or long values were cut.`,
    level: 'read',
    inputSchema: {
      connection: id,
      sql: z.string().min(1).describe('One statement, in the SQL of the connection\'s engine'),
      limit: z.number().int().min(1).max(MAX_ROWS).optional().describe(`Most rows to answer; ${DEFAULT_ROWS} unless given`),
    },
    run: ({ connection, sql, limit = DEFAULT_ROWS }, scope) =>
      reading(connection, scope, async (session, engine) => {
        // Before the database sees it; the read-only session then stops what a function it calls would write.
        if (classify(engine, sql) !== 'read') throw new Error('only a single statement that reads is allowed');
        const result = await session.run(sql, limit);
        if (!('columns' in result)) return { columns: [], rows: [] };
        return answerOf(result.columns, result.rows, result.more === true);
      }),
  });

  const describe = tool({
    name: 'db_describe',
    description:
      'Describes a database: with only `connection`, its schemas; with `schema`, the tables and views in it; with `table`, the columns, keys and indexes of that table (of the default schema unless `schema` is given).',
    level: 'browse',
    inputSchema: {
      connection: id,
      schema: z.string().min(1).optional().describe('A schema, as db_describe lists it'),
      table: z.string().min(1).optional().describe('A table or view of the schema'),
    },
    run: ({ connection, schema, table }, scope) =>
      reading(connection, scope, async (session) => {
        if (schema === undefined && table === undefined) return bounded({ schemas: await session.schemas() });
        const named = schema ?? (await session.schemas()).find(({ isDefault }) => isDefault)?.name;
        if (named === undefined) throw new Error('this connection has no default schema; name one in `schema`');
        if (table === undefined) {
          const tables = (await session.tables(named)).map(({ name }) => name);
          const views = (await session.views(named)).map(({ name }) => name);
          return bounded({ schema: named, tables, views });
        }
        const structure = await session.table(named, table);
        if (!structure.columns.length) throw new Error(`There is no table ${table} in the schema ${named}`);
        const { columns, keys, foreignKeys, indexes } = structure;
        return bounded({ schema: named, table, columns, keys, foreignKeys, indexes });
      }),
  });

  const execute = tool({
    name: 'db_execute',
    description:
      'Runs one statement that writes (INSERT, UPDATE, DELETE, CREATE, ALTER, DROP and the like), committed at once. ' +
      'Answers how many rows it affected, or the rows of a RETURNING clause. Use db_query to read.',
    level: 'write',
    inputSchema: {
      connection: id,
      sql: z.string().min(1).describe('One statement, in the SQL of the connection\'s engine'),
    },
    async levelFor({ connection, sql }, scope) {
      const one = await named(connection, scope);
      return writeLevelOf(one.connection.engine, sql);
    },
    run: ({ connection, sql }, scope) =>
      writing(connection, scope, async (session, engine) => {
        // One at a time, as its Level was told: PostgreSQL would run them all, and SQLite only the first.
        if (splitStatements(engine, sql).length !== 1) throw new Error('only a single statement can be run');
        const result = await session.run(sql);
        if (!('columns' in result)) return result;
        const { columns, rows } = result;
        try {
          return answerOf(columns, rows.slice(0, MAX_ROWS), rows.length > MAX_ROWS);
        } catch (error) {
          // It is written already: a failure would have the caller write it again.
          return { columns: [], rows: [], notice: `done, but its rows are not shown: ${(error as Error).message}` };
        }
      }),
  });

  return {
    tools: [connections, describe, query, execute],
    connectionOf: (args) => (typeof args.connection === 'string' ? args.connection : undefined),
    async connectionInfo(id, scope) {
      const one = await find(id, scope);
      if (!one) return undefined;
      const { tier, readOnly } = safetyOf(one.connection);
      return { tier, readOnly };
    },
  };
}
