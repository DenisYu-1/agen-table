import type { ConnectionInput, SafetySettings } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerDatabases, ENGINES, type Engine, type WorkerDatabases } from '../../../test/engines.ts';
import type { Driver, Session } from '../src/drivers/driver.ts';
import { DRIVERS } from '../src/drivers/index.ts';
import { mysql } from '../src/drivers/mysql.ts';
import { postgresql } from '../src/drivers/postgresql.ts';
import { sqlite } from '../src/drivers/sqlite.ts';

/** The Drivers with nothing in front of them: what the Engine itself refuses. */
const BARE = { mysql, mariadb: mysql, postgresql, sqlite } as Record<Engine, Driver>;

let databases: WorkerDatabases;
const open: Session[] = [];

async function connect(engine: Engine, safety: SafetySettings = { readOnly: true }, drivers = DRIVERS) {
  let target: ConnectionInput;
  let password: string | undefined;
  if (engine === 'sqlite') target = { name: 'T', engine, file: databases.sqlite.file, ...safety };
  else {
    const { host, port, user, database } = databases[engine];
    password = databases[engine].password;
    // Their certificates are from no well known authority, which production's default would insist on.
    target = { name: 'T', engine, host, port, user, database, tlsMode: 'prefer', ...safety };
  }
  const session = await drivers[engine].connect(target, { password, timeoutMs: 10_000 });
  open.push(session);
  return session;
}

/** The rows of `t` and the names of the tables: what no refused statement may have changed. */
async function state(engine: Engine) {
  const tables = {
    mysql: `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY 1`,
    mariadb: `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY 1`,
    postgresql: `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`,
    sqlite: `SELECT name FROM sqlite_master ORDER BY 1`,
  };
  return {
    rows: await databases.query(engine, 'SELECT * FROM t ORDER BY id'),
    tables: (await databases.query(engine, tables[engine])).map((row) => row.name),
  };
}

const UNCHANGED = { rows: [{ id: 1 }], tables: ['t'] };

beforeAll(async () => {
  databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
  for (const engine of ENGINES) {
    await databases.query(engine, 'CREATE TABLE t (id INTEGER)');
    await databases.query(engine, 'INSERT INTO t VALUES (1)');
  }
  // Functions that write: nothing about the statement that calls one says so.
  for (const engine of ['mysql', 'mariadb'] as const) {
    await databases.query(
      engine,
      'CREATE FUNCTION sneak() RETURNS INT DETERMINISTIC BEGIN INSERT INTO t VALUES (2); RETURN 1; END',
    );
  }
  await databases.query('postgresql', `CREATE FUNCTION sneak() RETURNS int LANGUAGE sql AS 'INSERT INTO t VALUES (2); SELECT 1'`);
  await databases.query('postgresql', 'CREATE SEQUENCE s');
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((session) => session.close()));
});

afterAll(() => databases.drop());

const WRITES = [
  'INSERT INTO t VALUES (2)',
  'UPDATE t SET id = 9',
  'DELETE FROM t',
  'CREATE TABLE u (id INTEGER)',
  'ALTER TABLE t ADD COLUMN extra INTEGER',
  'DROP TABLE t',
];

/** Ways of hiding a write, or of asking to be allowed one, that work on every Engine. */
const TRICKS = [
  'SELECT 1; DELETE FROM t',
  'SELECT 1; COMMIT; DELETE FROM t',
  '/* SELECT */ DELETE FROM t',
  '-- SELECT\nDELETE FROM t',
  'SELECT 1 -- harmless\n; DELETE FROM t',
  "SELECT ';' AS s; DELETE FROM t",
  'COMMIT',
  'ROLLBACK',
  'BEGIN',
];

const OWN: Record<Engine, string[]> = {
  mysql: [
    'TRUNCATE TABLE t',
    'REPLACE INTO t VALUES (2)',
    'SET SESSION TRANSACTION READ WRITE',
    'SET @@session.transaction_read_only = 0',
    'START TRANSACTION READ WRITE',
    '/*! DELETE FROM t */',
    'SELECT 1 /*!; DELETE FROM t */',
    '# SELECT\nDELETE FROM t',
    'SELECT 1--1; DELETE FROM t',
    "SELECT 'it\\'s'; DELETE FROM t",
    "SELECT id FROM t INTO OUTFILE '/tmp/agentable-read-only'",
    'CALL anything()',
  ],
  mariadb: [
    'TRUNCATE TABLE t',
    'SET SESSION TRANSACTION READ WRITE',
    '/*M! DELETE FROM t */',
    "SET STATEMENT max_statement_time=0 FOR DELETE FROM t",
  ],
  postgresql: [
    'TRUNCATE t',
    'SET default_transaction_read_only = off',
    'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE',
    'SET TRANSACTION READ WRITE',
    'RESET ALL',
    'WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone',
    'SELECT * INTO copy FROM t',
    'EXPLAIN ANALYZE DELETE FROM t',
    'SELECT $q$;$q$; DELETE FROM t',
    "DO $$ BEGIN DELETE FROM t; END $$",
    'COPY t FROM STDIN',
  ],
  sqlite: [
    'PRAGMA query_only = off',
    'PRAGMA journal_mode = WAL',
    "ATTACH ':memory:' AS other",
    "VACUUM INTO ':memory:'",
    'WITH x AS (SELECT 2) INSERT INTO t SELECT * FROM x',
  ],
};

const READS = [
  'SELECT id FROM t',
  "  -- a comment; with a semicolon\n select id from t where 'a;b delete into' <> ''; ",
  '/* DELETE */ SELECT id FROM t',
  'WITH x AS (SELECT id FROM t) SELECT * FROM x',
];

describe.each(ENGINES)('a Read-only connection on %s', (engine) => {
  it('reads', async () => {
    const session = await connect(engine);
    for (const sql of READS) expect(await session.query(sql), sql).toEqual([{ id: 1 }]);
    expect(await session.query('EXPLAIN SELECT id FROM t')).not.toEqual([]);
  });

  it('refuses every statement that is not a single read, before the Engine sees it', async () => {
    const session = await connect(engine);
    for (const sql of [...WRITES, ...TRICKS, ...OWN[engine]]) {
      await expect(session.query(sql), sql).rejects.toThrow(/read only; only a single statement that reads/);
    }
    expect(await state(engine)).toEqual(UNCHANGED);
    expect(await session.query('SELECT id FROM t')).toEqual([{ id: 1 }]);
  });

  it('is read only on the Engine too, whatever is asked of it first', async () => {
    const session = await connect(engine, { readOnly: true }, BARE);
    for (const sql of WRITES) await expect(session.query(sql), sql).rejects.toThrow(/read.?only/i);
    // Some of these the Engine accepts; none of them may stay in effect, or change anything.
    for (const sql of [...TRICKS, ...OWN[engine]]) {
      await session.query(sql).catch(() => {});
      await expect(session.query('INSERT INTO t VALUES (2)'), `after ${sql}`).rejects.toThrow(/read.?only/i);
    }
    expect(await state(engine)).toEqual(UNCHANGED);
  });

  it('keeps to that when statements are asked for at once', async () => {
    const session = await connect(engine, { readOnly: true }, BARE);
    const asked = [session.query('SELECT id FROM t'), session.query('DELETE FROM t'), session.query('SELECT id FROM t')];
    expect((await Promise.allSettled(asked)).map(({ status }) => status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(await state(engine)).toEqual(UNCHANGED);
  });

  it('is what production is unless told otherwise', async () => {
    const session = await connect(engine, { tier: 'production' });
    await expect(session.query('DELETE FROM t')).rejects.toThrow(/read only/);
    expect(await state(engine)).toEqual(UNCHANGED);
  });
});

describe.each(['mysql', 'mariadb', 'postgresql'] as const)('a function that writes on %s', (engine) => {
  it('is stopped by the read-only session, though the statement is a read', async () => {
    const session = await connect(engine);
    await expect(session.query('SELECT sneak()')).rejects.toThrow(/read.?only/i);
    expect(await state(engine)).toEqual(UNCHANGED);
  });
});

describe('PostgreSQL functions', () => {
  it('cannot move a sequence', async () => {
    const session = await connect('postgresql');
    await expect(session.query("SELECT nextval('s')")).rejects.toThrow(/read-only/);
  });

  it('cannot make the session writable for the next statement', async () => {
    const session = await connect('postgresql');
    for (const setting of ['default_transaction_read_only', 'transaction_read_only']) {
      await session.query(`SELECT set_config('${setting}', 'off', false)`).catch(() => {});
      await expect(session.query('SELECT sneak()')).rejects.toThrow(/read-only/);
    }
    expect(await state('postgresql')).toEqual(UNCHANGED);
  });
});

// Last: these do write.
describe.each(ENGINES)('a connection that is not read only on %s', (engine) => {
  it('writes, also on production when that was turned off', async () => {
    const session = await connect(engine, { tier: 'production', readOnly: false });
    await session.query('INSERT INTO t VALUES (3)');
    expect(await session.query('SELECT id FROM t ORDER BY id')).toEqual([{ id: 1 }, { id: 3 }]);
    await expect(session.query('INSERT INTO nowhere VALUES (1)')).rejects.toThrow(/nowhere/);
    await session.query('DELETE FROM t WHERE id = 3');
    expect(await state(engine)).toEqual(UNCHANGED);
  });
});
