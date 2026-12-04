/**
 * AI activity: the calls AI clients made or attempted, in `<dataDir>/ai-activity.sqlite`. The MCP server writes
 * it, the app reads it. Writing it never fails a call: a failure only loses the entry.
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  API_PATHS,
  type AiActivityEntry,
  type AiActivityList,
  type AiCallStatus,
  type ConnectionRef,
  type Engine,
} from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { redact } from './redact.ts';
import { openSqlite } from './sqliteFile.ts';

/** The retention limit: this many entries are kept, the oldest going first. */
const KEPT = 10_000;
/** Of the arguments or a result, no more characters than this are kept. */
const LENGTH = 64 * 1024;
/** One answer lists no more entries than this, each with no more of its arguments than that. */
const LISTED = 200;
const PREVIEW = 300;
/** How long a call waits for another process writing its own. */
const BUSY_MS = 1000;

/** The schema, one step for each version: a file is brought up from the version it is at. Never edit one. */
const MIGRATIONS = [
  `CREATE TABLE calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    client TEXT NOT NULL,
    tool TEXT NOT NULL,
    connection TEXT,
    project TEXT,
    name TEXT,
    arguments TEXT NOT NULL,
    status TEXT NOT NULL,
    result TEXT NOT NULL,
    ms INTEGER NOT NULL,
    redacted INTEGER
  )`,
];

/** One call, as the MCP server saw it. */
export interface AiCall {
  client: string;
  tool: string;
  arguments: unknown;
  /** The Connection the arguments named, when there is one. */
  connection?: { ref: ConnectionRef; name?: string; engine?: Engine };
  status: AiCallStatus;
  result: string;
  ms: number;
}

type Row = Record<string, string | number | null>;

function entryOf(row: Row): AiActivityEntry {
  const { id, at, client, tool, connection, project, name, arguments: args, status, result, ms } = row;
  return {
    id: id as number,
    at: at as string,
    client: client as string,
    tool: tool as string,
    ...(connection !== null && {
      connection: {
        id: connection as string,
        ...(project !== null && { project: project as string }),
      },
    }),
    ...(name !== null && { connectionName: name as string }),
    arguments: args as string,
    status: status as AiCallStatus,
    result: result as string,
    ms: ms as number,
    ...(row.redacted && { redacted: true }),
  };
}

/** The arguments with every text redacted as a statement of `engine` would be in the history. */
function redacted(engine: Engine, value: unknown): { value: unknown; redacted: boolean } {
  let found = false;
  const walk = (each: unknown): unknown => {
    if (typeof each === 'string') {
      const kept = redact(engine, each);
      if (kept.redacted) found = true;
      return kept.sql;
    }
    if (Array.isArray(each)) return each.map(walk);
    if (each && typeof each === 'object') {
      return Object.fromEntries(Object.entries(each).map(([key, inside]) => [key, walk(inside)]));
    }
    return each;
  };
  return { value: walk(value), redacted: found };
}

const cut = (text: string) => (text.length > LENGTH ? `${text.slice(0, LENGTH)}…` : text);

export function aiActivityIn(dataDir: string, kept = KEPT) {
  let database: DatabaseSync | undefined;
  let problem: string | undefined;
  const opened = (): DatabaseSync | undefined => {
    if (database) return database;
    try {
      database = openSqlite(dataDir, 'ai-activity.sqlite', MIGRATIONS);
      database.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
      problem = undefined;
    } catch (error) {
      problem = `AI activity cannot be used: ${(error as Error).message}`;
    }
    return database;
  };

  return {
    /** Keeps one call. It never throws. */
    record(call: AiCall) {
      try {
        const into = opened();
        if (!into) return;
        const args = redacted(call.connection?.engine ?? 'postgresql', call.arguments ?? {});
        // A failed call's message may quote the statement, password and all; a refusal is our own words.
        const result = args.redacted && call.status === 'failed' ? '' : call.result;
        const row: Row = {
          at: new Date().toISOString(),
          client: call.client,
          tool: call.tool,
          connection: call.connection?.ref.id ?? null,
          project: call.connection?.ref.project ?? null,
          name: call.connection?.name ?? null,
          arguments: cut(JSON.stringify(args.value)),
          status: call.status,
          result: cut(result),
          ms: call.ms,
          redacted: args.redacted ? 1 : null,
        };
        const columns = Object.keys(row);
        into.exec('BEGIN IMMEDIATE');
        try {
          into
            .prepare(`INSERT INTO calls (${columns.join()}) VALUES (${columns.map(() => '?').join()})`)
            .run(...Object.values(row));
          into.prepare('DELETE FROM calls WHERE id <= (SELECT max(id) FROM calls) - ?').run(kept);
          into.exec('COMMIT');
        } catch (error) {
          if (into.isTransaction) into.exec('ROLLBACK');
          throw error;
        }
      } catch {
        // Not a reason for the call to fail.
      }
    },
    /** The newest first. */
    list(): AiActivityList {
      const from = opened();
      if (!from) return { entries: [], problem };
      const found = from.prepare(`SELECT * FROM calls ORDER BY id DESC LIMIT ${LISTED + 1}`).all() as Row[];
      return {
        entries: found.slice(0, LISTED).map((row) =>
          entryOf({
            ...row,
            arguments: String(row.arguments).slice(0, PREVIEW),
          }),
        ),
        ...(found.length > LISTED && { more: true }),
      };
    },
    close() {
      database?.close();
      database = undefined;
    },
  };
}

export type AiActivity = ReturnType<typeof aiActivityIn>;

export function aiActivityRoutes(app: FastifyInstance, activity: AiActivity) {
  app.get(API_PATHS.aiActivity, async (): Promise<AiActivityList> => activity.list());
  app.addHook('onClose', async () => activity.close());
}
