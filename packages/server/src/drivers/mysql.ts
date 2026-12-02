import { connect as openSocket, isIP } from 'node:net';
import { safetyOf, type StatementResult, type Value } from '@agentable/shared';
import type { Connection as CallbackConnection } from 'mysql2';
import { classify } from '@agentable/shared/sql';
import {
  createConnection,
  type Connection,
  type FieldPacket,
  type ResultSetHeader,
  type RowDataPacket,
  type SslOptions,
} from 'mysql2/promise';
import { applying, byName, faultAt, hex, oneAtATime, schemasFrom, type Driver, type ServerTarget } from './driver.ts';
import { mysqlDdl } from './mysqlDdl.ts';
import { mysqlObjects } from './mysqlObjects.ts';
import { cancellable, stopBeforeClosing, unreadResult, type Source } from './reading.ts';
import { explaining, mysqlPlan } from './plan.ts';
import { tlsVersion, withTls } from './tls.ts';

/**
 * mysql2 gives Node no host name for an IP address, and Node would then check the certificate against
 * 'localhost'. It falls back to the name noted on the socket, which `net` notes only for host names.
 */
const socketNamed = (host: string, port: number) => () => Object.assign(openSocket(port, host), { _host: host });

/** The protocol's column types that hold numbers: DECIMAL, the integers, FLOAT, DOUBLE, YEAR, NEWDECIMAL. */
const NUMBERS = new Set([0, 1, 2, 3, 4, 5, 8, 9, 13, 246]);
/** Those that hold bytes if their character set is `binary`: VARCHAR, BIT, VECTOR, the BLOBs, strings, GEOMETRY. */
const BYTES = new Set([15, 16, 242, 249, 250, 251, 252, 253, 254, 255]);
const BINARY_CHARSET = 63;
/**
 * How long the server may wait to send more of a result that is not being read, in seconds: longer than the
 * server of Consoles keeps one unread.
 */
const WRITE_WAIT_S = 600;

type CoreConnection = CallbackConnection & { pause(): void; resume(): void; stream: { destroy(): void } };
type Field = FieldPacket & { columnType: number; characterSet: number };

const columnsOf = (fields: Field[]) =>
  fields.map(({ name, columnType }) => ({ name, ...(NUMBERS.has(columnType) && { numeric: true as const }) }));

function valuesOf(fields: Field[], rows: (Buffer | null)[][]): Value[][] {
  const binary = fields.map((field) => field.characterSet === BINARY_CHARSET && BYTES.has(field.columnType));
  return rows.map((row) =>
    row.map((value, at): Value => (value === null ? null : binary[at] ? hex(value) : value.toString('utf8'))),
  );
}

/** What one statement answered, read with `rowsAsArray` and no type casting: every value as the server sent it. */
function resultOf(rows: unknown, fields: unknown): StatementResult {
  // A procedure answers each of its results, and last how it went: the first result with columns is taken.
  if (Array.isArray(fields) && (fields[0] === undefined || Array.isArray(fields[0]))) {
    const at = Math.max(fields.findIndex(Array.isArray), 0);
    return resultOf((rows as unknown[])[at], fields[at]);
  }
  if (!Array.isArray(rows)) return { affected: (rows as ResultSetHeader).affectedRows };
  const columns = fields as Field[];
  return { columns: columnsOf(columns), rows: valuesOf(columns, rows as (Buffer | null)[][]) };
}

/** A syntax error says on which line it is, and what is left of the statement from there. */
function placed(error: unknown, sql: string): unknown {
  const said = (error as { sqlMessage?: string }).sqlMessage?.match(/ near '([\s\S]*)' at line (\d+)$/);
  if (!said) return error;
  const [, near, line] = said;
  let start = 0;
  for (let at = 1; at < Number(line); at++) start = sql.indexOf("\n", start) + 1;
  // Nothing left: the statement ends too soon.
  const found = near ? sql.indexOf(near, start) : sql.length;
  return faultAt(error, found < 0 ? start : found);
}

/** A read that locks what it reads, which a read only transaction of MariaDB's refuses to plan. */
const LOCKS = /\b(for\s+update|for\s+share|lock\s+in\s+share\s+mode)\b/i;
/** The server status flags that say a transaction is open, and that a statement is committed by itself. */
const IN_TRANSACTION = 1;
const AUTOCOMMIT = 2;

/** MySQL and MariaDB, which speak the same protocol. */
export const mysql: Driver<ServerTarget> = {
  // A MySQL schema is a database, not a level inside one.
  capabilities: { schemas: false, triggers: true, events: true, routines: true, grants: true, tls: true, ssh: true },
  async connect(target, { password, timeoutMs, queryTimeoutMs, stream }) {
    const { host, port, user, database } = target;
    // One statement at a time, said out loud: with more, a read could be followed by a write.
    const options = { host, port, user, database, password, connectTimeout: timeoutMs, multipleStatements: false };
    const dial = () => withTls(
      target,
      (error) => (error as { code?: string }).code === 'HANDSHAKE_NO_SSL_SUPPORT',
      async (tls) => {
        // mysql2 has its own switch for the host name check, and ignores `checkServerIdentity`.
        const verifyIdentity = safetyOf(target).tlsMode === 'verify-full';
        const named = verifyIdentity && isIP(host) !== 0;
        const through = await stream?.();
        // See `socketNamed`.
        if (through && named) Object.assign(through, { _host: host });
        return createConnection({
          ...options,
          // Its types name fewer of Node's options than it passes on.
          ssl: tls ? ({ ...tls, verifyIdentity } as SslOptions) : undefined,
          ...(through ? { stream: () => through } : named && { stream: socketNamed(host, port) }),
        });
      },
    );
    const connection: Connection = await dial();
    /** mysql2's connection under the promises: only it hands out a result row by row. */
    const core = (connection as unknown as { connection: CoreConnection }).connection;
    let lost = false;
    /** What waits for an answer. mysql2 says nothing to it when the connection is destroyed. */
    const waiting = new Set<(error: Error) => void>();
    // A connection lost later fails the next question; without a listener it would end the process.
    connection.on('error', (error: Error) => {
      lost = true;
      waiting.forEach((fail) => fail(error));
    });
    let broken = false;
    const { readOnly } = safetyOf(target);
    const answered = async <T>(asked: Promise<T>): Promise<T> => {
      let fail!: (error: Error) => void;
      const closed = new Promise<never>((_, reject) => (fail = reject));
      waiting.add(fail);
      try {
        return await Promise.race([asked, closed]);
      } finally {
        waiting.delete(fail);
      }
    };
    const run = async (sql: string) => (await answered(connection.query({ sql, timeout: queryTimeoutMs })))[0];
    const inTurn = oneAtATime();
    const pages = unreadResult();
    /** Asked over a connection of its own: this one is busy with what is to be stopped. */
    const stop = async () => {
      const other = await dial();
      other.on('error', () => {});
      try {
        await other.query({ sql: `KILL QUERY ${Number(connection.threadId)}`, timeout: timeoutMs });
      } finally {
        other.destroy();
      }
    };
    const work = cancellable(stop);
    /** A result that is not read to its end holds the connection: nothing else may be asked before. */
    const turn = <T>(ask: () => Promise<T>) =>
      inTurn(async () => {
        await pages.release();
        return ask();
      });
    let inTransaction = false;
    let autocommit = true;
    /** What the server said with the answer to a statement that has no rows. */
    const note = (answered: unknown) => {
      const status = (answered as ResultSetHeader | undefined)?.serverStatus;
      if (status === undefined) return;
      inTransaction = (status & IN_TRANSACTION) !== 0;
      autocommit = (status & AUTOCOMMIT) !== 0;
    };
    /**
     * Asks where the session's transaction stands, where no answer said it: rows and errors say nothing of it.
     * Only where it may have changed, since asking takes away what `SHOW WARNINGS` and `ROW_COUNT()` answer.
     */
    const ask = async () => {
      if (broken || lost) return;
      await run('DO 0').then(note, () => {});
    };
    /** After a statement failed: it may have committed, or rolled back, what was open. */
    const askAfterFailure = async (sql: string) => {
      if (inTransaction || !autocommit || /^call\b/i.test(sql)) await ask();
    };
    const noteFailure = (error: unknown) => {
      const { code, fatal } = error as { code?: string; fatal?: boolean };
      broken ||= code === 'PROTOCOL_SEQUENCE_TIMEOUT';
      lost ||= fatal === true;
    };
    const begin = async () => {
      if (!readOnly) return;
      // Said before every statement, in case an earlier one took it back. The session's setting stops
      // what commits by itself, such as DDL; the transaction does not follow a change of the setting.
      await run('SET SESSION TRANSACTION READ ONLY');
      await run('START TRANSACTION READ ONLY');
    };
    const rollBack = async () => void (readOnly && !broken && !lost && (await run('ROLLBACK').catch(() => {})));
    /** One statement of the user's, kept from writing on a Read-only connection. */
    const statement = async <T>(ask: () => Promise<T>, check = () => {}): Promise<T> => {
      await begin();
      try {
        check();
        return await ask();
      } catch (error) {
        noteFailure(error);
        throw error;
      } finally {
        await rollBack();
      }
    };

    let waitsToWrite = false;
    /** The first page of a statement, read row by row as pages are asked for. */
    const paged = async (sql: string, size: number, check: () => void): Promise<StatementResult> => {
      if (!waitsToWrite) await run(`SET SESSION net_write_timeout = ${WRITE_WAIT_S}`);
      waitsToWrite = true;
      await begin();
      try {
        check();
      } catch (error) {
        await rollBack();
        throw error;
      }
      // With autocommit off, reading a table opens a transaction: known for sure once the result is closed.
      const opens = !autocommit && !inTransaction;
      if (opens) inTransaction = true;
      let fields: Field[] | undefined;
      let header: ResultSetHeader | undefined;
      let buffer: (Buffer | null)[][] = [];
      let wanted = size + 1;
      let discarding = false;
      let ended = false;
      let failure: Error | undefined;
      /** Wakes the read that waits. */
      let wake = () => {};
      const query = core.query({ sql, rowsAsArray: true, typeCast: false });
      query.on('fields', (found: unknown) => (fields ??= found as Field[] | undefined));
      query.on('result', (row: unknown) => {
        if (!Array.isArray(row)) header = row as ResultSetHeader;
        else if (!discarding && buffer.push(row as (Buffer | null)[]) >= wanted) {
          // What the server sends further waits in the connection, and then in the server.
          core.pause();
          wake();
        }
      });
      const over = () => {
        ended = true;
        wake();
      };
      const fail = (error: Error) => {
        failure ??= error;
        over();
      };
      query.on('error', (error: Error) => fail(placed(error, sql) as Error));
      query.on('end', over);
      // A connection that is lost, or closed, says nothing to the query itself.
      waiting.add(fail);

      const flowTo = async (rows: number) => {
        wanted = rows;
        if (ended || buffer.length >= rows) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
          core.resume();
        });
        wake = () => {};
      };
      const source: Source = {
        async read(rows) {
          await flowTo(rows);
          if (failure) {
            noteFailure(failure);
            throw failure;
          }
          const taken = buffer.slice(0, rows);
          buffer = buffer.slice(rows);
          return valuesOf(fields ?? [], taken);
        },
        async close() {
          if (!ended && !lost) {
            // The rest is not wanted, and reading it all could take very long.
            discarding = true;
            await stop().catch(() => {});
            await flowTo(Infinity);
          }
          waiting.delete(fail);
          await rollBack();
          if (header) note(header);
          else if (failure) await askAfterFailure(sql);
          else if (opens) await ask();
        },
      };
      const { rows, more } = await pages.first(source, size);
      if (!fields) return { affected: header?.affectedRows };
      return { columns: columnsOf(fields), rows, ...(more && { more }) };
    };
    /**
     * MariaDB runs functions while it plans. So what planning writes is undone: in a transaction of its own,
     * read only where the Engine then still plans the statement, or back to a savepoint in the session's open
     * one. What a table without transactions took stays taken where the transaction could not be read only.
     */
    const planned = async <T>(statement: string, ask: () => Promise<T>): Promise<T> => {
      try {
        const inside = (((await run('DO 0')) as ResultSetHeader).serverStatus & IN_TRANSACTION) !== 0;
        // A Read-only connection keeps to it whatever the statement says.
        const reads = readOnly || (classify(target.engine, statement) === 'read' && !LOCKS.test(statement));
        if (inside) await run('SAVEPOINT agentable_explain');
        else await run(reads ? 'START TRANSACTION READ ONLY' : 'START TRANSACTION');
        try {
          return await ask();
        } finally {
          const undo = inside
            ? ['ROLLBACK TO SAVEPOINT agentable_explain', 'RELEASE SAVEPOINT agentable_explain']
            : ['ROLLBACK'];
          for (const sql of undo) await run(sql).catch(() => {});
        }
      } catch (error) {
        noteFailure(error);
        throw error;
      }
    };
    /** A listing's rows. Prepared by the server, so that a name stays a value whatever its `sql_mode` is. */
    const listed = (sql: string, values: string[] = []) =>
      turn(async () => {
        const [rows] = await answered(connection.execute({ sql, values, timeout: queryTimeoutMs }));
        return rows as RowDataPacket[];
      });
    return {
      tls: tlsVersion(connection),
      serverVersion: () =>
        turn(async () => {
          try {
            const [rows] = await answered(
              connection.query<RowDataPacket[]>({ sql: 'SELECT VERSION() AS version', timeout: queryTimeoutMs }),
            );
            return String(rows[0]!.version);
          } catch (error) {
            broken = true;
            throw error;
          }
        }),
      query: (sql) =>
        turn(() =>
          statement(async () => {
            const rows = await run(sql);
            return Array.isArray(rows) ? rows : [];
          }),
        ),
      apply: (steps) =>
        turn(() =>
          applying(async (sql, params) => {
            const values = params.map((value) => (value && typeof value === 'object' ? Buffer.from(value.hex, 'hex') : value));
            try {
              const asked = params.length
                ? connection.execute({ sql, values, timeout: queryTimeoutMs })
                : connection.query({ sql, timeout: queryTimeoutMs });
              const [answer] = await answered(asked);
              note(answer);
              return Array.isArray(answer) ? answer.length : (answer as ResultSetHeader).affectedRows;
            } catch (error) {
              noteFailure(error);
              throw error;
            }
          }, steps),
        ),
      run: (sql, page) =>
        work.work(turn, async (check) => {
          if (page !== undefined) return paged(sql, page, check);
          return statement(async () => {
            const options = { sql, timeout: queryTimeoutMs, rowsAsArray: true, typeCast: false };
            try {
              const [rows, fields] = await answered(connection.query(options));
              // A procedure's answer ends with how it went.
              const last = Array.isArray(rows) ? rows.at(-1) : rows;
              if (last && !Array.isArray(last) && 'serverStatus' in last) note(last);
              else if (!autocommit && !inTransaction) await ask();
              return resultOf(rows, fields);
            } catch (error) {
              noteFailure(error);
              await askAfterFailure(sql);
              throw placed(error, sql);
            }
          }, check);
        }),
      more: (rows) => work.work(inTurn, () => pages.more(rows)),
      release: () => inTurn(pages.release),
      cancel: work.cancel,
      explain: (sql) =>
        explaining(target.engine, sql, 'EXPLAIN FORMAT=JSON ', (explain, statement) =>
          work.work(turn, (check) =>
            planned(statement, async () => {
              check();
              try {
                const rows = (await run(explain)) as { EXPLAIN: string }[];
                return mysqlPlan(JSON.parse(rows[0]!.EXPLAIN));
              } catch (error) {
                throw placed(error, explain);
              }
            }),
          ),
        ),
      // What a Read-only connection has open is the Driver's own, and rolled back.
      transaction: () => (!readOnly && inTransaction ? 'open' : undefined),
      lost: () => lost || broken,
      // A schema of MySQL's is a database. Its own are left out, unless the Connection names one.
      schemas: async () =>
        schemasFrom(
          await listed(
            `SELECT schema_name AS name, schema_name = DATABASE() AS is_default FROM information_schema.schemata
              WHERE schema_name = DATABASE()
                 OR LOWER(schema_name) NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')`,
          ),
        ),
      tables: async (schema) =>
        byName(
          (
            await listed(
              // `SYSTEM VERSIONED` is MariaDB's table that keeps its history.
              `SELECT table_name AS name FROM information_schema.tables
                WHERE table_schema = ? AND table_type IN ('BASE TABLE', 'SYSTEM VERSIONED')`,
              [schema],
            )
          ).map(({ name }) => ({ name: String(name) })),
        ),
      ...mysqlObjects(listed),
      // As text: the server does not prepare every `SHOW CREATE`.
      ddl: mysqlDdl((sql) => turn(async () => (await run(sql)) as RowDataPacket[])),
      // A goodbye would wait behind a question still running, or one the server never answered.
      async close() {
        await stopBeforeClosing(work);
        // A result that is not read to its end: the server waits to send the rest, so the line is cut.
        if (pages.unread()) core.stream.destroy();
        else if (!broken && !lost && !waiting.size) return connection.end();
        connection.destroy();
        waiting.forEach((fail) => fail(new Error('the session was closed')));
      },
    };
  },
};
