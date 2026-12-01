import type { Duplex } from 'node:stream';
import type { ConnectionOptions } from 'node:tls';
import { safetyOf } from '@agentable/shared';
import pg from 'pg';
import { byName, oneAtATime, schemasFrom, type Driver, type ServerTarget } from './driver.ts';
import { postgresqlDdl } from './postgresqlDdl.ts';
import { postgresqlObjects } from './postgresqlObjects.ts';
import { tlsVersion, withTls } from './tls.ts';

/** pg connects whatever stream it is given, as it would a socket; this one is connected already. */
const asSocket = (stream: Duplex) =>
  Object.assign(stream, {
    connect: () => process.nextTick(() => stream.emit('connect')),
    setNoDelay: () => {},
    setKeepAlive: () => {},
    ref: () => {},
    unref: () => {},
  });

export const postgresql: Driver<ServerTarget> = {
  capabilities: { schemas: true, triggers: true, events: false, routines: true, grants: true, tls: true, ssh: true },
  async connect(target, { password, timeoutMs, queryTimeoutMs, stream }) {
    const { host, port, user, database } = target;
    const open = async (tls: ConnectionOptions | false) => {
      const through = stream && asSocket(await stream());
      const client = new pg.Client({
        ...(through && { stream: () => through }),
        host,
        port,
        user,
        database,
        // Asked for by the server only. Given any other way, an empty one makes pg read PGPASSWORD and ~/.pgpass.
        password: () => {
          if (!password) throw new Error('the server asks for a password, and none was typed');
          return password;
        },
        // Always said: left out, pg would take PGSSLMODE.
        ssl: tls,
        connectionTimeoutMillis: timeoutMs,
        query_timeout: queryTimeoutMs,
      });
      // A connection lost later fails the next question; without a listener it would end the process.
      client.on('error', () => {});
      try {
        await client.connect();
      } catch (error) {
        void client.end().catch(() => {});
        throw error;
      }
      return client;
    };
    // pg gives this refusal no code.
    const declined = (error: unknown) => (error as Error).message === 'The server does not support SSL connections';
    const client = await withTls(target, declined, open);
    const { readOnly } = safetyOf(target);
    if (readOnly) {
      try {
        await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
      } catch (error) {
        void client.end().catch(() => {});
        throw error;
      }
    }
    const inTurn = oneAtATime();
    const listed = (sql: string, values: string[] = []) => inTurn(async () => (await client.query(sql, values)).rows);
    return {
      tls: tlsVersion(client),
      serverVersion: async () => String((await client.query('SHOW server_version')).rows[0].server_version),
      query: (sql) =>
        inTurn(async () => {
          // Rolled back afterwards, so that nothing a statement set or wrote outlives it.
          if (readOnly) await client.query('BEGIN TRANSACTION READ ONLY');
          try {
            // The extended protocol takes one statement only; the simple one would run `a; b`.
            return (await client.query({ text: sql, queryMode: 'extended' } as pg.QueryConfig)).rows;
          } finally {
            if (readOnly) await client.query('ROLLBACK').catch(() => {});
          }
        }),
      schemas: async () =>
        schemasFrom(
          await listed(
            `SELECT nspname AS name, (nspname = current_schema())::int AS is_default FROM pg_namespace
              WHERE nspname = current_schema() OR (nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%')`,
          ),
        ),
      // A partitioned table is one table: its partitions are not listed beside it.
      tables: async (schema) =>
        byName(
          await listed(
            `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'f') AND NOT c.relispartition`,
            [schema],
          ),
        ),
      ...postgresqlObjects(listed),
      ddl: postgresqlDdl(listed),
      close: () => client.end(),
    };
  },
};
