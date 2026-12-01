import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { safetyOf, type StatementResult, type Value } from '@agentable/shared';
import { byName, hex, oneAtATime, type Driver, type FileTarget } from './driver.ts';
import { checkFile } from './file.ts';
import { explaining, sqlitePlan } from './plan.ts';
import { sqliteObjects } from './sqliteObjects.ts';

/**
 * What the worker runs: `node:sqlite` is synchronous, so it must not run on the server's thread. Source text,
 * because the server is also shipped as one bundled file; `getBuiltinModule` works whether Node takes the
 * text for CommonJS or for a module.
 */
const WORKER = `
const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const database = new DatabaseSync(workerData.file, { readOnly: workerData.readOnly });
// Opening reads nothing: this fails on a file that is not a database.
database.prepare('PRAGMA schema_version').get();
const changed = () => database.prepare('SELECT total_changes() AS total').get().total;
// What may follow the one statement: space, comments and semicolons. Written for a template literal.
const nothing = /^(?:\\s|;|--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$))*$/;
function run(sql) {
  const statement = database.prepare(sql);
  // prepare() takes the first statement and says nothing about the rest.
  const first = statement.sourceSQL;
  if (!nothing.test(sql.slice(sql.indexOf(first) + first.length))) {
    throw new Error('only one statement can be run at a time');
  }
  statement.setReadBigInts(true);
  const columns = statement.columns().map(({ name }) => name);
  if (columns.length) {
    statement.setReturnArrays(true);
    return { columns, rows: statement.all() };
  }
  const before = changed();
  const { changes } = statement.run();
  // 'changes' still counts an earlier write after a statement that writes no rows.
  return { affected: changed() === before ? 0 : Number(changes) };
}
parentPort.on('message', ({ sql, params, whole }) => {
  try {
    parentPort.postMessage(whole ? { ran: run(sql) } : { rows: database.prepare(sql).all(...params) });
  } catch (error) {
    parentPort.postMessage({ error: error.message });
  }
});
parentPort.postMessage('open');
`;

/** What the worker's `run` answers. */
type Ran = { columns: string[]; rows: unknown[][] } | { affected: number };

/** A value written so that its type shows: a real keeps its point. */
function valueOf(value: unknown): Value {
  if (value === null) return null;
  if (value instanceof Uint8Array) return hex(value);
  if (typeof value !== 'number') return String(value);
  if (!Number.isFinite(value)) return value > 0 ? 'Inf' : '-Inf';
  const written = String(value);
  return /[.e]/.test(written) ? written : `${written}.0`;
}

/** SQLite types values, not columns: a column holds numbers if all it holds here are. */
function resultOf(ran: Ran): StatementResult {
  if (!('columns' in ran)) return ran;
  const { columns, rows } = ran;
  const numeric = (at: number) => {
    const held = rows.map((row) => row[at]).filter((value) => value !== null);
    return held.length > 0 && held.every((value) => typeof value === 'number' || typeof value === 'bigint');
  };
  return {
    columns: columns.map((name, at) => ({ name, ...(numeric(at) && { numeric: true }) })),
    rows: rows.map((row) => row.map(valueOf)),
  };
}

export const sqlite: Driver<FileTarget> = {
  capabilities: {
    schemas: false,
    triggers: true,
    events: false,
    routines: false,
    grants: false,
    tls: false,
    ssh: false,
  },
  async connect(target, { timeoutMs, queryTimeoutMs }) {
    const { file } = target;
    checkFile(file);

    const { readOnly } = safetyOf(target);
    const worker = new Worker(WORKER, { eval: true, workerData: { file, readOnly } });
    // An error between two questions would otherwise end the process.
    worker.on('error', () => {});
    let lost = false;
    worker.on('exit', () => (lost = true));
    // A terminated worker says nothing more to what waits for it.
    const closed = new AbortController();
    /** The worker's next message; its error, closing, or silence for too long throws and ends it. */
    const answer = async (limitMs?: number): Promise<unknown> => {
      const signals = [closed.signal, ...(limitMs === undefined ? [] : [AbortSignal.timeout(limitMs)])];
      try {
        const [message] = await once(worker, 'message', { signal: AbortSignal.any(signals) });
        return message;
      } catch (error) {
        void worker.terminate();
        throw closed.signal.aborted ? closed.signal.reason : error;
      }
    };
    await answer(timeoutMs);
    const inTurn = oneAtATime();
    /** Sends the worker one message, and answers what it says to it. */
    const ask = <T>(message: object) =>
      inTurn(async () => {
        const answered = answer(queryTimeoutMs);
        worker.postMessage(message);
        const said = (await answered) as T & { error?: string };
        if (said.error !== undefined) throw new Error(said.error);
        return said;
      });
    const query = async (sql: string, params: string[] = []) => (await ask<{ rows: unknown[] }>({ sql, params })).rows;
    return {
      query: (sql) => query(sql),
      run: async (sql) => resultOf((await ask<{ ran: Ran }>({ sql, whole: true })).ran),
      // Only prepares the statement.
      explain: (sql) =>
        explaining('sqlite', sql, 'EXPLAIN QUERY PLAN ', async (explain) => {
          const { ran } = await ask<{ ran: { rows: unknown[][] } }>({ sql: explain, whole: true });
          return sqlitePlan(ran.rows.map(([id, parent, , detail]) => ({ id, parent, detail })));
        }),
      lost: () => lost,
      // The one database opened; another cannot be attached from here.
      schemas: async () => [{ name: 'main', isDefault: true }],
      tables: async (schema) =>
        byName(
          (await query(
            // `shadow` tables hold a virtual table's data, and `sqlite_` ones are SQLite's own.
            `SELECT name FROM pragma_table_list
              WHERE schema = ? AND type IN ('table', 'virtual') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`,
            [schema],
          )) as { name: string }[],
        ),
      ...sqliteObjects(query),
      async serverVersion() {
        return String(((await query('SELECT sqlite_version() AS version')) as { version: string }[])[0]!.version);
      },
      async close() {
        closed.abort(new Error('the session was closed'));
        await worker.terminate();
      },
    };
  },
};
