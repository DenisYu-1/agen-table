import type { EventEmitter } from 'node:events';
import type { Duplex } from 'node:stream';
import type { ConnectionOptions } from 'node:tls';
import { safetyOf, type StatementResult, type TransactionState, type Value } from '@agentable/shared';
import pg from 'pg';
import Cursor from 'pg-cursor';
import { applying, bound, byName, faultAt, oneAtATime, schemasFrom, type Driver, type ServerTarget } from './driver.ts';
import { explaining, postgresqlPlan } from './plan.ts';
import { postgresqlDdl } from './postgresqlDdl.ts';
import { postgresqlObjects } from './postgresqlObjects.ts';
import { cancellable, stopBeforeClosing, unreadResult, type Source } from './reading.ts';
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

/** The type ids of numbers: int8, int2, int4, oid, float4, float8, money, numeric. */
const NUMBERS = new Set([20, 21, 23, 26, 700, 701, 790, 1700]);
const BYTEA = 17;
/** Every value as the server wrote it, for one statement: pg's own parsers are shared with whoever else uses pg. */
const AS_WRITTEN = { getTypeParser: () => (text: string) => text };

type Row = (string | null)[];

const columnsOf = (fields: pg.FieldDef[]) =>
  fields.map(({ name, dataTypeID }) => ({ name, ...(NUMBERS.has(dataTypeID) && { numeric: true as const }) }));

const valuesOf = (fields: pg.FieldDef[], rows: Row[]) =>
  rows.map((row) =>
    row.map((value, at): Value => {
      // `\x…` unless the session says to write bytes the old way.
      if (fields[at]!.dataTypeID !== BYTEA || !value?.startsWith('\\x')) return value;
      return { hex: value.slice(2) };
    }),
  );

function resultOf({ fields, rows, rowCount }: pg.QueryArrayResult<Row>): StatementResult {
  if (!fields.length) return rowCount === null ? {} : { affected: rowCount };
  return { columns: columnsOf(fields), rows: valuesOf(fields, rows) };
}

/** `position` counts characters from 1, which a string index does not for all of them. */
function placed(error: unknown, sql: string): unknown {
  const { position } = error as { position?: string };
  if (position === undefined) return error;
  const before = Array.from(sql).slice(0, Number(position) - 1);
  return faultAt(error, before.join("").length);
}

export const postgresql: Driver<ServerTarget> = {
  capabilities: { schemas: true, triggers: true, events: false, routines: true, grants: true, tls: true, ssh: true },
  async connect(target, { password, timeoutMs, queryTimeoutMs, stream }) {
    const { host, port, user, database } = target;
    let lost = false;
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
    let ended = () => {};
    const gone = new Promise<void>((resolve) => (ended = resolve));
    const losing = () => {
      lost = true;
      ended();
    };
    client.on('error', losing);
    client.on('end', losing);
    /** The server says after each query whether it is idle, in a transaction, or in a failed one. */
    let transaction: TransactionState | undefined;
    const wire = (client as unknown as { connection: EventEmitter }).connection;
    wire.on('readyForQuery', ({ status }: { status: string }) => {
      transaction = status === 'T' ? 'open' : status === 'E' ? 'failed' : undefined;
    });
    /**
     * A failure is answered before the server has said where it leaves the transaction: an empty query, which
     * even a failed one takes, waits for that.
     */
    const settled = async <T>(asked: Promise<T>): Promise<T> => {
      try {
        return await asked;
      } catch (error) {
        if (!lost) await client.query('').catch(() => {});
        throw error;
      }
    };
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
    const pages = unreadResult();
    /** Asked over a connection of its own: this one is busy with what is to be stopped. */
    const work = cancellable(async () => {
      const other = await withTls(target, declined, open);
      try {
        await other.query('SELECT pg_cancel_backend($1)', [(client as unknown as { processID: number }).processID]);
      } finally {
        await other.end();
      }
    });
    /** A cursor holds the connection until it is closed: nothing else may be asked before. */
    const turn = <T>(ask: () => Promise<T>) =>
      inTurn(async () => {
        await pages.release();
        return ask();
      });
    // Rolled back afterwards, so that nothing a statement set or wrote outlives it.
    /**
     * A page of a result is read in a transaction in which nothing can be written, when none is open: closing a
     * cursor early commits what a function it calls has written so far. The transaction is ours, not the user's.
     */
    let reading = false;
    const begin = async (paging = false) => {
      if (readOnly || (paging && !transaction)) {
        await client.query('BEGIN TRANSACTION READ ONLY');
        reading = !readOnly;
      }
    };
    const rollBack = async () => {
      if (readOnly || reading) await client.query('ROLLBACK').catch(() => {});
      reading = false;
    };
    /** One statement of the user's, kept from writing on a Read-only connection. */
    const statement = async <T>(ask: () => Promise<T>, check = () => {}): Promise<T> => {
      await begin();
      try {
        check();
        return await ask();
      } finally {
        await rollBack();
      }
    };
    /** The first page of a statement, read through a cursor which the result then keeps open. */
    const paged = async (sql: string, size: number, check: () => void): Promise<StatementResult> => {
      await begin(true);
      try {
        check();
      } catch (error) {
        await rollBack();
        throw error;
      }
      const cursor = client.query(new Cursor<Row>(sql, [], { rowMode: 'array', types: AS_WRITTEN }));
      let last: pg.QueryArrayResult<Row> | undefined;
      let failed = false;
      const source: Source = {
        read: (rows) =>
          new Promise((resolve, reject) => {
            cursor.read(rows, (error, found, result) => {
              if (error) {
                failed = true;
                return reject(placed(error, sql) as Error);
              }
              // A cursor that was read to its end answers no result.
              if (!result) return resolve([]);
              last = result as unknown as pg.QueryArrayResult<Row>;
              resolve(valuesOf(last.fields, found));
            });
          }),
        async close() {
          // After an error pg has closed it, and would never answer; so would a connection that is gone.
          if (!failed && !lost) await Promise.race([cursor.close(), gone]);
          await rollBack();
        },
      };
      const { rows, more } = await pages.first(source, size);
      const { fields, rowCount } = last!;
      if (!fields.length) return rowCount === null ? {} : { affected: rowCount };
      return { columns: columnsOf(fields), rows, ...(more && { more }) };
    };
    /**
     * Planning runs some functions. So it is done where nothing can be written, and then undone: in a
     * transaction of its own, or inside the session's open one.
     */
    const planned = async <T>(ask: () => Promise<T>): Promise<T> => {
      let inside = true;
      try {
        await client.query('SAVEPOINT agentable_explain');
      } catch (error) {
        // `no_active_sql_transaction`: there is none to be inside of.
        if ((error as { code?: string }).code !== '25P01') throw error;
        inside = false;
        await client.query('BEGIN TRANSACTION READ ONLY');
      }
      try {
        if (inside) await client.query('SET LOCAL transaction_read_only = on');
        return await ask();
      } finally {
        const undo = inside
          ? ['ROLLBACK TO SAVEPOINT agentable_explain', 'RELEASE SAVEPOINT agentable_explain']
          : ['ROLLBACK'];
        for (const sql of undo) await client.query(sql).catch(() => {});
      }
    };
    const listed = (sql: string, values: string[] = []) => turn(async () => (await client.query(sql, values)).rows);
    return {
      tls: tlsVersion(client),
      serverVersion: () => turn(async () => String((await client.query('SHOW server_version')).rows[0].server_version)),
      // The extended protocol takes one statement only; the simple one would run `a; b`.
      query: (sql) =>
        turn(() =>
          statement(async () => (await client.query({ text: sql, queryMode: 'extended' } as pg.QueryConfig)).rows),
        ),
      apply: (steps) =>
        turn(() =>
          applying(async (sql, params) => {
            const values = bound(params);
            const config = { text: sql, values, ...(values.length && { queryMode: 'extended' }) } as pg.QueryConfig;
            return (await client.query(config)).rowCount ?? 0;
          }, steps),
        ),
      run: (sql, page) =>
        work.work(turn, (check) => {
          if (page !== undefined) return settled(paged(sql, page, check));
          const run = statement(async () => {
            const config = { text: sql, queryMode: 'extended', rowMode: 'array' as const, types: AS_WRITTEN };
            try {
              return resultOf(await client.query<Row>(config));
            } catch (error) {
              throw placed(error, sql);
            }
          }, check);
          return settled(run);
        }),
      more: (rows) => work.work(inTurn, () => settled(pages.more(rows))),
      release: () => inTurn(pages.release),
      cancel: work.cancel,
      explain: (sql) =>
        explaining('postgresql', sql, 'EXPLAIN (FORMAT JSON) ', (explain) =>
          work.work(turn, (check) =>
            planned(async () => {
              check();
              try {
                const config = { text: explain, queryMode: 'extended' } as pg.QueryConfig;
                return postgresqlPlan((await client.query(config)).rows[0]['QUERY PLAN']);
              } catch (error) {
                throw placed(error, explain);
              }
            }),
          ),
        ),
      // What a Read-only connection has open is the Driver's own, and rolled back.
      transaction: () => (readOnly || reading ? undefined : transaction),
      lost: () => lost,
      databases: async () =>
        byName(
          (await listed(
            `SELECT datname AS name FROM pg_database
              WHERE NOT datistemplate AND datallowconn AND has_database_privilege(oid, 'CONNECT')`,
          )) as { name: string }[],
        ).map(({ name }) => name),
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
      async close() {
        await stopBeforeClosing(work);
        await client.end();
      },
    };
  },
};
