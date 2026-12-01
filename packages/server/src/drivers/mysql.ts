import { connect as openSocket, isIP } from 'node:net';
import { safetyOf, type StatementResult, type Value } from '@agentable/shared';
import { classify } from '@agentable/shared/sql';
import {
  createConnection,
  type FieldPacket,
  type ResultSetHeader,
  type RowDataPacket,
  type SslOptions,
} from 'mysql2/promise';
import { byName, faultAt, hex, oneAtATime, schemasFrom, type Driver, type ServerTarget } from './driver.ts';
import { mysqlObjects } from './mysqlObjects.ts';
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

/** What one statement answered, read with `rowsAsArray` and no type casting: every value as the server sent it. */
function resultOf(rows: unknown, fields: unknown): StatementResult {
  // A procedure answers each of its results, and last how it went: the first result with columns is taken.
  if (Array.isArray(fields) && (fields[0] === undefined || Array.isArray(fields[0]))) {
    const at = Math.max(fields.findIndex(Array.isArray), 0);
    return resultOf((rows as unknown[])[at], fields[at]);
  }
  if (!Array.isArray(rows)) return { affected: (rows as ResultSetHeader).affectedRows };
  const columns = fields as (FieldPacket & { columnType: number; characterSet: number })[];
  const binary = columns.map((field) => field.characterSet === BINARY_CHARSET && BYTES.has(field.columnType));
  return {
    columns: columns.map(({ name, columnType }) => ({ name, ...(NUMBERS.has(columnType) && { numeric: true }) })),
    rows: (rows as (Buffer | null)[][]).map((row) =>
      row.map((value, at): Value => (value === null ? null : binary[at] ? hex(value) : value.toString('utf8'))),
    ),
  };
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
/** The server status flag that says a transaction is open. */
const IN_TRANSACTION = 1;

/** MySQL and MariaDB, which speak the same protocol. */
export const mysql: Driver<ServerTarget> = {
  // A MySQL schema is a database, not a level inside one.
  capabilities: { schemas: false, triggers: true, events: true, routines: true, grants: true, tls: true, ssh: true },
  async connect(target, { password, timeoutMs, queryTimeoutMs, stream }) {
    const { host, port, user, database } = target;
    // One statement at a time, said out loud: with more, a read could be followed by a write.
    const options = { host, port, user, database, password, connectTimeout: timeoutMs, multipleStatements: false };
    const connection = await withTls(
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
    let lost = false;
    // A connection lost later fails the next question; without a listener it would end the process.
    connection.on('error', () => (lost = true));
    let broken = false;
    const { readOnly } = safetyOf(target);
    /** What waits for an answer. mysql2 says nothing to it when the connection is destroyed. */
    const waiting = new Set<(error: Error) => void>();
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
    /** What a failure says of the connection. */
    const noteFailure = (error: unknown) => {
      const { code, fatal } = error as { code?: string; fatal?: boolean };
      broken ||= code === 'PROTOCOL_SEQUENCE_TIMEOUT';
      lost ||= fatal === true;
    };
    /** One statement of the user's, kept from writing on a Read-only connection. */
    const statement = <T>(ask: () => Promise<T>): Promise<T> =>
      inTurn(async () => {
        if (readOnly) {
          // Said before every statement, in case an earlier one took it back. The session's setting stops
          // what commits by itself, such as DDL; the transaction does not follow a change of the setting.
          await run('SET SESSION TRANSACTION READ ONLY');
          await run('START TRANSACTION READ ONLY');
        }
        try {
          return await ask();
        } catch (error) {
          noteFailure(error);
          throw error;
        } finally {
          if (readOnly && !broken && !lost) await run('ROLLBACK').catch(() => {});
        }
      });
    /**
     * MariaDB runs functions while it plans. So what planning writes is undone: in a transaction of its own,
     * read only where the Engine then still plans the statement, or back to a savepoint in the session's open
     * one. What a table without transactions took stays taken where the transaction could not be read only.
     */
    const planned = <T>(statement: string, ask: () => Promise<T>): Promise<T> =>
      inTurn(async () => {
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
      });
    /** A listing's rows. Prepared by the server, so that a name stays a value whatever its `sql_mode` is. */
    const listed = (sql: string, values: string[] = []) =>
      inTurn(async () => {
        const [rows] = await answered(connection.execute({ sql, values, timeout: queryTimeoutMs }));
        return rows as RowDataPacket[];
      });
    return {
      tls: tlsVersion(connection),
      async serverVersion() {
        try {
          const [rows] = await answered(
            connection.query<RowDataPacket[]>({ sql: 'SELECT VERSION() AS version', timeout: queryTimeoutMs }),
          );
          return String(rows[0]!.version);
        } catch (error) {
          broken = true;
          throw error;
        }
      },
      query: (sql) =>
        statement(async () => {
          const rows = await run(sql);
          return Array.isArray(rows) ? rows : [];
        }),
      run: (sql) =>
        statement(async () => {
          const options = { sql, timeout: queryTimeoutMs, rowsAsArray: true, typeCast: false };
          try {
            const [rows, fields] = await answered(connection.query(options));
            return resultOf(rows, fields);
          } catch (error) {
            throw placed(error, sql);
          }
        }),
      explain: (sql) =>
        explaining(target.engine, sql, 'EXPLAIN FORMAT=JSON ', (explain, statement) =>
          planned(statement, async () => {
            try {
              const rows = (await run(explain)) as { EXPLAIN: string }[];
              return mysqlPlan(JSON.parse(rows[0]!.EXPLAIN));
            } catch (error) {
              throw placed(error, explain);
            }
          }),
        ),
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
      // A goodbye would wait behind a question still running, or one the server never answered.
      async close() {
        if (!broken && !lost && !waiting.size) return connection.end();
        connection.destroy();
        waiting.forEach((fail) => fail(new Error('the session was closed')));
      },
    };
  },
};
