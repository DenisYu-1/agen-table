/**
 * What ran in the Consoles, in `<dataDir>/history.sqlite`. Writing it never holds up or fails a query: it
 * happens after the answer is on its way, waits for no lock, and a failure only loses the entry.
 */
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  API_PATHS,
  type ConnectionInput,
  type ConnectionRef,
  type HistoryEntry,
  type HistoryList,
  type RunOutcome,
} from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { httpError } from './jsonFile.ts';
import { redact } from './redact.ts';

/** The retention limit: this many entries are kept, the oldest going first. */
const KEPT = 10_000;
/** Of a statement or a message, no more characters than this are kept. */
const LENGTH = 64 * 1024;
/** Ends a statement that is not whole, on a line of its own: so that it cannot be run as if it were. */
const CUT = '\n<cut>';
/** One answer lists no more entries than this, each with no more of its statement than that. */
const LISTED = 200;
const PREVIEW = 300;
const RETRY_MS = 1000;

/** The schema, one step for each version: a file is brought up from the version it is at. Never edit one. */
const MIGRATIONS = [
  `CREATE TABLE entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    connection TEXT NOT NULL,
    project TEXT,
    name TEXT NOT NULL,
    database TEXT,
    sql TEXT NOT NULL,
    ms INTEGER NOT NULL,
    status TEXT NOT NULL,
    rows INTEGER,
    more INTEGER,
    affected INTEGER,
    error TEXT,
    redacted INTEGER,
    cut INTEGER
  )`,
];

/** One statement that was run. */
export interface Ran {
  ref: ConnectionRef;
  target: ConnectionInput;
  sql: string;
  outcome: RunOutcome;
  /** It was stopped on request, rather than refused. */
  cancelled?: boolean;
}

/** Whether a statement failed because it was asked to stop. */
export function isCancellation(error: unknown): boolean {
  const { code, errno, message } = (error ?? {}) as { code?: unknown; errno?: unknown; message?: unknown };
  // PostgreSQL's `query_canceled`, MySQL's and MariaDB's `ER_QUERY_INTERRUPTED`, and the Driver's own words.
  return code === '57014' || errno === 1317 || String(message).startsWith('the query was cancelled');
}

type Row = Record<string, string | number | null>;

function entryOf(row: Row): HistoryEntry {
  const { id, at, actor, connection, project, name, database, sql, ms, status, rows, affected, error } = row;
  return {
    id: id as number,
    at: at as string,
    actor: actor as HistoryEntry['actor'],
    connection: { id: connection as string, ...(project !== null && { project: project as string }) },
    connectionName: name as string,
    ...(database !== null && { database: database as string }),
    sql: sql as string,
    ms: ms as number,
    status: status as HistoryEntry['status'],
    ...(rows !== null && { rows: rows as number }),
    ...(row.more && { more: true }),
    ...(affected !== null && { affected: affected as number }),
    ...(error !== null && { error: error as string }),
    ...(row.redacted && { redacted: true }),
    ...(row.cut && { cut: true }),
  };
}

function open(dataDir: string): DatabaseSync {
  // Not imported: Node 22 warns as soon as it is loaded, and the server is also shipped as one bundled file.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = join(dataDir, 'history.sqlite');
  // It holds what the user typed: made for its owner only, as SQLite then makes its side files.
  closeSync(openSync(path, 'a', 0o600));
  const database = new DatabaseSync(path);
  try {
    // Another install of this Store may be at it: worth a moment while starting.
    database.exec('PRAGMA busy_timeout = 500');
    // No write then waits for the disk.
    database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL');
    database.exec('BEGIN IMMEDIATE');
    const { user_version: version } = database.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > MIGRATIONS.length) throw new Error(`${path} was written by a newer version of Agentable`);
    for (const migration of MIGRATIONS.slice(version)) database.exec(migration);
    database.exec(`PRAGMA user_version = ${MIGRATIONS.length}; COMMIT`);
    database.exec('PRAGMA busy_timeout = 0');
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export function historyIn(dataDir: string, kept = KEPT) {
  let database: DatabaseSync | undefined;
  let closed = false;
  /** Why the history cannot be used. */
  let problem: string | undefined;
  let waiting: Row[] = [];
  let timer: NodeJS.Timeout | undefined;

  const opened = (): DatabaseSync | undefined => {
    if (database || closed) return database;
    try {
      database = open(dataDir);
      problem = undefined;
    } catch (error) {
      problem = `The history cannot be used: ${(error as Error).message}`;
    }
    return database;
  };

  /** Writes what waits. */
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!waiting.length) return;
    const into = opened();
    if (!into) {
      waiting = [];
      return;
    }
    try {
      into.exec('BEGIN IMMEDIATE');
      for (const row of waiting) {
        const columns = Object.keys(row);
        into
          .prepare(`INSERT INTO entries (${columns.join()}) VALUES (${columns.map(() => '?').join()})`)
          .run(...Object.values(row));
      }
      into.prepare('DELETE FROM entries WHERE id <= (SELECT max(id) FROM entries) - ?').run(kept);
      into.exec('COMMIT');
      waiting = [];
    } catch (error) {
      if (into.isTransaction) into.exec('ROLLBACK');
      // `SQLITE_BUSY`: somebody else is writing, so later. Anything else would fail again.
      if ((error as { errcode?: number }).errcode === 5 && !closed) {
        timer = setTimeout(flush, RETRY_MS).unref();
      } else waiting = [];
    }
  };

  const safely = () => {
    try {
      flush();
    } catch {
      waiting = [];
    }
  };

  // The migrations run at start.
  opened();

  return {
    /** Keeps one run, soon. It never throws. */
    record({ ref, target, sql, outcome, cancelled }: Ran) {
      try {
        const written = redact(target.engine, sql);
        const failed = 'error' in outcome;
        const row: Row = {
          at: new Date().toISOString(),
          actor: 'you',
          connection: ref.id,
          project: ref.project ?? null,
          name: target.name,
          database: (target.engine === 'sqlite' ? target.file.split(/[/\\]/).at(-1) : target.database) ?? null,
          sql: written.sql.length > LENGTH ? written.sql.slice(0, LENGTH) + CUT : written.sql,
          ms: outcome.ms,
          status: !failed ? 'ok' : cancelled ? 'cancelled' : 'failed',
          rows: 'rows' in outcome ? outcome.rows.length : null,
          more: 'more' in outcome && outcome.more ? 1 : null,
          affected: 'affected' in outcome ? (outcome.affected ?? null) : null,
          // A database may quote the statement in its message, password and all.
          error: failed && !written.redacted ? outcome.error.slice(0, LENGTH) : null,
          redacted: written.redacted ? 1 : null,
          cut: written.sql.length > LENGTH ? 1 : null,
        };
        waiting.push(row);
        if (waiting.length > kept) waiting.shift();
        if (waiting.length === 1) setImmediate(safely);
      } catch {
        // Not a reason for the query to fail.
      }
    },
    /** The newest first. `search`: only those whose statement, message, Connection or database has it. */
    list(search = ''): HistoryList {
      safely();
      const from = opened();
      if (!from) return { entries: [], problem };
      const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
      const found = from
        .prepare(
          `SELECT * FROM entries
            WHERE sql LIKE ?1 ESCAPE '\\' OR error LIKE ?1 ESCAPE '\\'
              OR name LIKE ?1 ESCAPE '\\' OR database LIKE ?1 ESCAPE '\\'
            ORDER BY id DESC LIMIT ${LISTED + 1}`,
        )
        .all(like) as Row[];
      return {
        entries: found.slice(0, LISTED).map((row) => entryOf({ ...row, sql: String(row.sql).slice(0, PREVIEW) })),
        ...(found.length > LISTED && { more: true }),
      };
    },
    /** One entry with all that is kept of its statement. */
    entry(id: number): HistoryEntry | undefined {
      safely();
      const row = opened()?.prepare('SELECT * FROM entries WHERE id = ?').get(id) as Row | undefined;
      return row && entryOf(row);
    },
    close() {
      safely();
      closed = true;
      clearTimeout(timer);
      database?.close();
      database = undefined;
    },
  };
}

export type History = ReturnType<typeof historyIn>;

export function historyRoutes(app: FastifyInstance, history: History) {
  const text = { type: 'string' };
  app.get<{ Querystring: { search?: string; id?: string } }>(
    API_PATHS.history,
    { schema: { querystring: { type: 'object', properties: { search: text, id: text } } } },
    async (req): Promise<HistoryList | HistoryEntry> => {
      const { search, id } = req.query;
      if (id === undefined) return history.list(search);
      const found = history.entry(Number(id));
      if (!found) throw httpError(404, 'That entry is no longer in the history');
      return found;
    },
  );
  app.addHook('onClose', async () => history.close());
}
