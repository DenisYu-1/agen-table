import { connect as openSocket, isIP } from 'node:net';
import { safetyOf } from '@agentable/shared';
import { createConnection, type RowDataPacket, type SslOptions } from 'mysql2/promise';
import { byName, oneAtATime, schemasFrom, type Driver, type ServerTarget } from './driver.ts';
import { mysqlDdl } from './mysqlDdl.ts';
import { mysqlObjects } from './mysqlObjects.ts';
import { tlsVersion, withTls } from './tls.ts';

/**
 * mysql2 gives Node no host name for an IP address, and Node would then check the certificate against
 * 'localhost'. It falls back to the name noted on the socket, which `net` notes only for host names.
 */
const socketNamed = (host: string, port: number) => () => Object.assign(openSocket(port, host), { _host: host });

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
    // A connection lost later fails the next question; without a listener it would end the process.
    connection.on('error', () => {});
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
        inTurn(async () => {
          if (readOnly) {
            // Said before every statement, in case an earlier one took it back. The session's setting stops
            // what commits by itself, such as DDL; the transaction does not follow a change of the setting.
            await run('SET SESSION TRANSACTION READ ONLY');
            await run('START TRANSACTION READ ONLY');
          }
          try {
            const rows = await run(sql);
            return Array.isArray(rows) ? rows : [];
          } catch (error) {
            broken ||= (error as { code?: string }).code === 'PROTOCOL_SEQUENCE_TIMEOUT';
            throw error;
          } finally {
            if (readOnly && !broken) await run('ROLLBACK').catch(() => {});
          }
        }),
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
      ddl: mysqlDdl((sql) => inTurn(async () => (await run(sql)) as RowDataPacket[])),
      // A goodbye would wait behind a question still running, or one the server never answered.
      async close() {
        if (!broken && !waiting.size) return connection.end();
        connection.destroy();
        waiting.forEach((fail) => fail(new Error('the session was closed')));
      },
    };
  },
};
