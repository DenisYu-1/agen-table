import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { safetyOf, type StatementResult, type Value } from '@agentable/shared';
import { applying, byName, hex, oneAtATime, type Driver, type FileTarget } from './driver.ts';
import { checkFile } from './file.ts';
import { cancellable, unreadResult, type Source } from './reading.ts';
import { explaining, sqlitePlan } from './plan.ts';
import { sqliteObjects } from './sqliteObjects.ts';

/**
 * What the child process runs: `node:sqlite` is synchronous, so it must not run in the server's process. A
 * process rather than a thread, because nothing interrupts a long step of SQLite but ending what it runs in,
 * and a thread does not end before the step does (ADR 0004). Source text, because the server is also shipped
 * as one bundled file.
 */
const CHILD = `
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
let database;
const changed = () => database.prepare('SELECT total_changes() AS total').get().total;
// What may follow the one statement: space, comments and semicolons. Written for a template literal.
const nothing = /^(?:\\s|;|--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$))*$/;
// The rows of a result that are not read yet.
let unread;
let cancelled = false;
function release() {
  unread?.return();
  unread = undefined;
}
// Up to 'wanted' rows. Between rows it looks for a request to cancel.
async function read(wanted) {
  const rows = [];
  let look = Date.now() + 50;
  while (unread && rows.length < wanted) {
    const { value, done } = unread.next();
    if (done) unread = undefined;
    else rows.push(value);
    if (Date.now() < look) continue;
    await new Promise(setImmediate);
    if (cancelled) throw new Error('the query was cancelled');
    look = Date.now() + 50;
  }
  return rows;
}
async function run(sql, wanted) {
  const statement = database.prepare(sql);
  // prepare() takes the first statement and says nothing about the rest.
  const first = statement.sourceSQL;
  if (!nothing.test(sql.slice(sql.indexOf(first) + first.length))) {
    throw new Error('only one statement can be run at a time');
  }
  statement.setReadBigInts(true);
  if (statement.columns().length) {
    statement.setReturnArrays(true);
    unread = statement.iterate();
    const rows = await read(wanted ?? Infinity);
    // Named after the first step: SQLite recompiles there if another session changed the schema.
    return { columns: statement.columns().map(({ name }) => name), rows };
  }
  const before = changed();
  const { changes } = statement.run();
  // 'changes' still counts an earlier write after a statement that writes no rows.
  return { affected: changed() === before ? 0 : Number(changes) };
}
// Rows a statement affected, or answered. Bytes come as { hex }.
function execute(sql, params) {
  const statement = database.prepare(sql);
  const values = params.map((value) => (value && typeof value === 'object' ? Buffer.from(value.hex, 'hex') : value));
  if (statement.columns().length) return statement.all(...values).length;
  const before = changed();
  statement.run(...values);
  return changed() - before;
}
// Every answer says whether a transaction is open.
const reply = (answer) => process.send({ ...answer, transaction: database?.isTransaction });
process.on('message', async (message) => {
  const { open, sql, params, whole, page, more } = message;
  if (message.cancel) {
    cancelled = true;
    return;
  }
  cancelled = false;
  try {
    if (open) {
      database = new DatabaseSync(open.file, { readOnly: open.readOnly });
      // Opening reads nothing: this fails on a file that is not a database.
      database.prepare('PRAGMA schema_version').get();
      reply({});
    } else if (more) reply({ rows: await read(more) });
    else {
      release();
      if (message.release) reply({});
      else if (message.exec) reply({ count: execute(sql, params) });
      else if (whole) reply({ ran: await run(sql, page) });
      else reply({ rows: database.prepare(sql).all(...params) });
    }
  } catch (error) {
    release();
    reply({ error: error.message });
  }
});
`;

/** How long a statement has to stop by itself after it is cancelled, before the session is ended. */
const STOP_MS = 500;
const ENDED =
  'the query was cancelled. SQLite could only stop it by ending the session: ' +
  'its temporary tables and any open transaction are gone';

/** What the child's `run` answers. */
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

/** SQLite types values, not columns: a column holds numbers if all it holds in these rows are. */
function columnsOf(names: string[], rows: unknown[][]) {
  const numeric = (at: number) => {
    const held = rows.map((row) => row[at]).filter((value) => value !== null);
    return held.length > 0 && held.every((value) => typeof value === 'number' || typeof value === 'bigint');
  };
  return names.map((name, at) => ({ name, ...(numeric(at) && { numeric: true as const }) }));
}

const valuesOf = (rows: unknown[][]) => rows.map((row) => row.map(valueOf));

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
    const child = spawn(process.execPath, ['--no-warnings', '-e', CHILD], {
      // Electron's own executable is Node only when told to be.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      // Big integers and bytes come through as they are.
      serialization: 'advanced',
    });
    let lost = false;
    /** Why the child is gone or about to be: what waits for it fails with this. */
    const ended = new AbortController();
    const end = (why: string) => {
      lost = true;
      ended.abort(new Error(why));
      child.kill('SIGKILL');
    };
    /** Only then are the file's locks gone. */
    const gone = new Promise<unknown>((resolve) => {
      child.once('exit', resolve);
      // One that never started does not exit.
      child.on('error', () => child.pid === undefined && resolve(undefined));
    });
    child.on('error', (error) => end(error.message));
    child.on('exit', () => end('the SQLite process ended'));
    /** The child's next message; its error, ending, or silence for too long throws and ends it. */
    const answer = async (limitMs?: number): Promise<unknown> => {
      const signals = [ended.signal, ...(limitMs === undefined ? [] : [AbortSignal.timeout(limitMs)])];
      try {
        const [message] = await once(child, 'message', { signal: AbortSignal.any(signals) });
        return message;
      } catch (error) {
        const why = (ended.signal.aborted ? ended.signal.reason : error) as Error;
        end(why.message);
        await gone;
        throw why;
      }
    };
    const send = (message: object) => {
      // A failure to send shows as the child ending.
      if (child.connected) child.send(message, () => {});
    };
    /** As the child last said; kept once it is gone, to tell what went with it. */
    let inTransaction = false;
    /** Sends the child one message, and answers what it says to it. */
    const ask = async <T>(message: object, limitMs = queryTimeoutMs) => {
      ended.signal.throwIfAborted();
      const answered = answer(limitMs);
      send(message);
      const said = (await answered) as T & { error?: string; transaction?: boolean };
      inTransaction = said.transaction === true;
      if (said.error !== undefined) throw new Error(said.error);
      return said;
    };
    try {
      await ask({ open: { file, readOnly } }, timeoutMs);
    } catch (error) {
      end('the session was closed');
      throw error;
    }

    const inTurn = oneAtATime();
    const pages = unreadResult();
    /** The statement, or the next rows of one, that the child is at. */
    let answering: Promise<unknown> | undefined;
    const askingFor = <T>(message: object) => {
      const asked = ask<T>(message);
      answering = asked;
      return asked;
    };
    const work = cancellable(async () => {
      send({ cancel: true });
      const over = new AbortController();
      // Between rows it stops by itself and the session is kept; inside a step only ending the process does.
      const stopped = await Promise.race([
        Promise.resolve(answering).then(
          () => true,
          () => true,
        ),
        delay(STOP_MS, false, { signal: over.signal }).catch(() => true),
      ]);
      over.abort();
      if (!stopped) end(ENDED);
    });
    const turn = <T>(what: () => Promise<T>) =>
      inTurn(async () => {
        // Asking for anything else ends the reading, here as in the child.
        await pages.release();
        return what();
      });
    const query = (sql: string, params: string[] = []) =>
      turn(async () => (await ask<{ rows: unknown[] }>({ sql, params })).rows);

    const run = async (sql: string, page?: number): Promise<StatementResult> => {
      // One row more than the page, to know whether there is more.
      const message = { sql, whole: true, page: page === undefined ? undefined : page + 1 };
      const { ran } = await askingFor<{ ran: Ran }>(message);
      if (!('columns' in ran)) return ran;
      const columns = columnsOf(ran.columns, ran.rows);
      if (page === undefined) return { columns, rows: valuesOf(ran.rows) };
      let first: unknown[][] | undefined = ran.rows;
      const source: Source = {
        async read(rows) {
          const got = first ?? (await askingFor<{ rows: unknown[][] }>({ more: rows })).rows;
          first = undefined;
          return valuesOf(got);
        },
        close: async () => void (lost || (await ask({ release: true }))),
      };
      const { rows, more } = await pages.first(source, page);
      return { columns, rows, ...(more && { more }) };
    };

    return {
      query: (sql) => query(sql),
      apply: (steps) =>
        turn(async () => {
          const exec = async (sql: string, params: Value[]) => (await ask<{ count: number }>({ exec: true, sql, params })).count;
          // A table rebuild starts by turning foreign keys off, which SQLite does not do inside a transaction;
          // dropping the old table must not act on the rows that refer to it.
          const off = /^\s*PRAGMA\s+foreign_keys\s*=\s*OFF\s*;?\s*$/i.test(steps[0]?.sql ?? '');
          if (!off) return applying(exec, steps);
          await exec('PRAGMA foreign_keys = OFF', []);
          try {
            // Still inside the transaction: a rebuild that leaves a row breaking a foreign key is not kept.
            const rest = steps.slice(1);
            const applied = await applying(exec, [...rest, { sql: 'PRAGMA foreign_key_check', params: [], expect: 0 }]);
            if (applied.done) return applied;
            if (!applied.done && applied.at === rest.length && !('error' in applied)) {
              return { done: false, at: steps.length - 1, error: 'The change leaves rows that break a foreign key, so it was not applied' };
            }
            return { ...applied, at: applied.at + 1 };
          } finally {
            // A session that cannot turn the keys back on must not go on: they would stay off for what follows.
            await exec('PRAGMA foreign_keys = ON', []).catch(() => end('foreign keys could not be turned back on'));
          }
        }),
      run: (sql, page) => work.work(turn, () => run(sql, page)),
      more: (rows) => work.work(inTurn, () => pages.more(rows)),
      release: () => inTurn(pages.release),
      cancel: work.cancel,
      // Only prepares the statement.
      explain: (sql) =>
        explaining('sqlite', sql, 'EXPLAIN QUERY PLAN ', (explain) =>
          work.work(turn, async () => {
            const { ran } = await askingFor<{ ran: { rows: unknown[][] } }>({ sql: explain, whole: true });
            return sqlitePlan(ran.rows.map(([id, parent, , detail]) => ({ id, parent, detail })));
          }),
        ),
      // A Read-only connection has none: BEGIN does not pass there.
      transaction: () => (!readOnly && inTransaction ? 'open' : undefined),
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
        // Killed whatever it is doing: SQLite takes back what a write had not committed.
        end('the session was closed');
        await gone;
      },
    };
  },
};
