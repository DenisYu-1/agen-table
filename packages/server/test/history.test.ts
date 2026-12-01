import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  API_PATHS,
  TOKEN_HEADER,
  type ConnectionInput,
  type ConsoleRunResult,
  type Engine,
  type HistoryEntry,
  type HistoryList,
  type SavedConnection,
} from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkerDatabases, ENGINES, type WorkerDatabases } from '../../../test/engines.ts';
import { historyIn, isCancellation, type Ran } from '../src/history.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';
import { redact } from '../src/redact.ts';

describe('redacting passwords', () => {
  const mysql: Engine[] = ['mysql', 'mariadb'];
  const postgresql: Engine[] = ['postgresql'];
  const every: Engine[] = [...mysql, ...postgresql, 'sqlite'];

  /** Every password here is `hunter2`. The Engines, the statement, and what is kept of it. */
  it.each<[Engine[], string, string]>([
    [
      mysql,
      "CREATE USER 'bob'@'localhost' IDENTIFIED BY 'hunter2'",
      "CREATE USER 'bob'@'localhost' IDENTIFIED <redacted>",
    ],
    [mysql, "ALTER USER bob identified with caching_sha2_password by 'hunter2'", 'ALTER USER bob identified <redacted>'],
    [mysql, "ALTER USER bob IDENTIFIED BY 'new' REPLACE 'hunter2'", 'ALTER USER bob IDENTIFIED <redacted>'],
    [mysql, "CREATE USER bob IDENTIFIED VIA ed25519 USING PASSWORD('hunter2')", 'CREATE USER bob IDENTIFIED <redacted>'],
    [mysql, "GRANT ALL ON shop.* TO bob IDENTIFIED BY 'hunter2'", 'GRANT ALL ON shop.* TO bob IDENTIFIED <redacted>'],
    [mysql, "SET PASSWORD = 'hunter2'", 'SET PASSWORD <redacted>'],
    [mysql, "set password for 'bob'@'%' = PASSWORD('hunter2')", 'set password <redacted>'],
    [mysql, 'SET PASSWORD = hunter2', 'SET PASSWORD <redacted>'],
    [mysql, 'ALTER USER bob IDENTIFIED BY "hunter2"', 'ALTER USER bob IDENTIFIED <redacted>'],
    [mysql, "ALTER USER bob /*! IDENTIFIED BY 'hunter2' */", 'ALTER USER bob <redacted>'],
    [mysql, "CHANGE MASTER TO MASTER_PASSWORD='hunter2'", 'CHANGE MASTER TO MASTER_PASSWORD <redacted>'],
    [
      mysql,
      "CHANGE REPLICATION SOURCE TO SOURCE_PASSWORD='hunter2'",
      'CHANGE REPLICATION SOURCE TO SOURCE_PASSWORD <redacted>',
    ],
    [mysql, "PREPARE s FROM 'ALTER USER bob IDENTIFIED BY ''hunter2'''", 'PREPARE s FROM <redacted>'],
    [mysql, "CREATE TABLE t (x INT) CONNECTION='mysql://bob:hunter2@host/db/t'", 'CREATE TABLE t (x INT) CONNECTION= <redacted>'],
    [postgresql, "CREATE ROLE bob LOGIN PASSWORD 'hunter2'", 'CREATE ROLE bob LOGIN PASSWORD <redacted>'],
    [postgresql, "ALTER USER bob WITH ENCRYPTED PASSWORD $$hunter2$$", 'ALTER USER bob WITH ENCRYPTED PASSWORD <redacted>'],
    [postgresql, "alter role bob password E'hunter2' valid until '2030-01-01'", 'alter role bob password <redacted>'],
    [postgresql, 'ALTER ROLE bob PASSWORD "hunter2"', 'ALTER ROLE bob PASSWORD <redacted>'],
    [postgresql, "ALTER ROLE bob PASSWORD 'hunter2", 'ALTER ROLE bob PASSWORD <redacted>'],
    [postgresql, "DO $$ BEGIN CREATE ROLE bob PASSWORD 'hunter2'; END $$", 'DO <redacted>'],
    [
      postgresql,
      "CREATE SUBSCRIPTION s CONNECTION 'host=db password=hunter2' PUBLICATION p",
      'CREATE SUBSCRIPTION s CONNECTION <redacted>',
    ],
    [postgresql, "SELECT dblink_connect('dbname=a password = hunter2')", 'SELECT dblink_connect( <redacted>'],
    [
      postgresql,
      "CREATE USER MAPPING FOR bob SERVER s OPTIONS (user 'bob', password 'hunter2')",
      "CREATE USER MAPPING FOR bob SERVER s OPTIONS (user '***', password <redacted>",
    ],
    [every, "UPDATE users SET password = 'hunter2' WHERE id = 1", 'UPDATE users SET password <redacted>'],
    [every, 'UPDATE users SET pwd = 12345 WHERE id = 1', 'UPDATE users SET pwd <redacted>'],
    [
      every,
      "INSERT INTO users (email, password_hash) VALUES ('a@b.c', 'hunter2')",
      'INSERT INTO users (email, password_hash <redacted>',
    ],
    [
      every,
      "UPDATE settings SET value = 'hunter2' WHERE name = 'smtp_password'",
      "UPDATE settings SET value = '***' WHERE name = <redacted>",
    ],
    [every, "SELECT * FROM users WHERE password = 'hunter2'", 'SELECT * FROM users WHERE password <redacted>'],
    [every, "SELECT 'hunter2' AS password", "SELECT '***' AS password <redacted>"],
    [postgresql, "SELECT crypt('hunter2', gen_salt('bf'))", 'SELECT crypt <redacted>'],
  ])('%j: %s', (engines, sql, kept) => {
    for (const engine of engines) expect(redact(engine, sql)).toEqual({ sql: kept, redacted: true });
  });

  it.each([
    'SELECT * FROM orders WHERE note = \'x\'',
    'SELECT id, password FROM users WHERE password IS NULL',
    'ALTER TABLE users ADD password_hash VARCHAR(255)',
    'CREATE TABLE password_resets (id INT)',
    "SHOW VARIABLES LIKE 'validate_password%'",
    "SELECT * FROM information_schema.columns WHERE column_name = 'password'",
    "INSERT INTO notes VALUES ('reset your password today')",
  ])('keeps what sets none: %s', (sql) => {
    expect(redact('mysql', sql)).toEqual({ sql });
  });
});

describe('the history file', () => {
  let dataDir: string;
  const target: ConnectionInput = { name: 'Shop', engine: 'sqlite', file: '/tmp/shop.db' };
  const ran = (sql: string, more: Partial<Ran> = {}): Ran => ({
    ref: { id: 'a' },
    target,
    sql,
    outcome: { from: 0, to: sql.length, ms: 3, columns: [], rows: [] },
    ...more,
  });
  const refused = (sql: string, error: string) => ({ outcome: { from: 0, to: sql.length, ms: 1, error } });

  beforeEach(() => (dataDir = join(mkdtempSync(join(tmpdir(), 'agentable-history-')), 'data')));
  afterEach(() => rmSync(join(dataDir, '..'), { recursive: true, force: true }));

  it('runs the migrations at start, and keeps what it has the next time', () => {
    const first = historyIn(dataDir);
    const file = join(dataDir, 'history.sqlite');
    expect(existsSync(file)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    first.record(ran('SELECT 1'));
    first.close();
    const database = new DatabaseSync(file);
    expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    database.close();
    const second = historyIn(dataDir);
    expect(second.list().entries).toEqual([
      {
        id: 1,
        at: expect.any(String),
        actor: 'you',
        connection: { id: 'a' },
        connectionName: 'Shop',
        database: 'shop.db',
        sql: 'SELECT 1',
        ms: 3,
        status: 'ok',
        rows: 0,
      },
    ]);
    second.close();
  });

  it('keeps no more than its limit, the oldest going first', () => {
    const history = historyIn(dataDir, 3);
    for (let number = 1; number <= 5; number++) history.record(ran(`SELECT ${number}`));
    expect(history.list().entries.map(({ sql }) => sql)).toEqual(['SELECT 5', 'SELECT 4', 'SELECT 3']);
    history.record(ran('SELECT 6'));
    expect(history.list().entries.map(({ sql }) => sql)).toEqual(['SELECT 6', 'SELECT 5', 'SELECT 4']);
    history.close();
  });

  it('writes no password, not in the message either', () => {
    const history = historyIn(dataDir);
    const sql = "ALTER USER bob IDENTIFIED BY 'hunter2'";
    history.record(ran(sql, refused(sql, "syntax error near 'hunter2'")));
    expect(history.list().entries[0]).toMatchObject({ redacted: true, status: 'failed' });
    expect(history.list().entries[0]!.error).toBeUndefined();
    history.close();
    const database = new DatabaseSync(join(dataDir, 'history.sqlite'));
    expect(JSON.stringify(database.prepare('SELECT * FROM entries').all())).not.toContain('hunter2');
    database.close();
  });

  it('records failed and cancelled runs as such', () => {
    const history = historyIn(dataDir);
    history.record(ran('SELECT a', refused('SELECT a', 'no such column: a')));
    history.record(ran('SELECT b', { ...refused('SELECT b', 'stopped'), cancelled: true }));
    expect(history.list().entries.map(({ status, error }) => [status, error])).toEqual([
      ['cancelled', 'stopped'],
      ['failed', 'no such column: a'],
    ]);
    history.close();
  });

  it.each([
    [{ code: '57014' }, true],
    [{ errno: 1317 }, true],
    [new Error('the query was cancelled'), true],
    [{ code: '42601', message: 'syntax error' }, false],
    [undefined, false],
  ])('tells a cancellation: %o', (error, cancelled) => expect(isCancellation(error)).toBe(cancelled));

  it('searches the statement, message, Connection and database, taking % and _ as they are', () => {
    const history = historyIn(dataDir);
    history.record(ran('SELECT * FROM orders'));
    history.record(ran("SELECT '100%'", { target: { ...target, name: 'Billing' } }));
    history.record(ran('SELECT x_y', refused('SELECT x_y', 'No Such Column')));
    const found = (search: string) => history.list(search).entries.map(({ sql }) => sql);
    expect(found('ORDERS')).toEqual(['SELECT * FROM orders']);
    expect(found('billing')).toEqual(["SELECT '100%'"]);
    expect(found('such col')).toEqual(['SELECT x_y']);
    expect(found('0%')).toEqual(["SELECT '100%'"]);
    expect(found('_')).toEqual(['SELECT x_y']);
    expect(found('shop.db')).toHaveLength(3);
    history.close();
  });

  it('lists how a long statement begins, and answers one entry with all of it', () => {
    const history = historyIn(dataDir);
    const sql = `SELECT '${'a'.repeat(1000)}'`;
    history.record(ran(sql));
    expect(history.list().entries[0]!.sql).toBe(sql.slice(0, 300));
    expect(history.entry(1)!.sql).toBe(sql);
    history.close();
  });

  it('keeps a statement that is too long so that it does not run', () => {
    const history = historyIn(dataDir);
    history.record(ran(`DELETE FROM t WHERE a = 1 --${'-'.repeat(70_000)}\nAND b = 2`));
    expect(history.entry(1)).toMatchObject({ cut: true, sql: expect.stringMatching(/^DELETE.*-\n<cut>$/s) });
    history.close();
  });

  it('does not wait for another that is writing, and writes once it is done', async () => {
    const history = historyIn(dataDir);
    const other = new DatabaseSync(join(dataDir, 'history.sqlite'));
    other.exec('BEGIN IMMEDIATE');
    history.record(ran('SELECT 1'));
    const started = performance.now();
    expect(history.list().entries).toEqual([]);
    expect(performance.now() - started).toBeLessThan(400);
    other.exec('COMMIT');
    other.close();
    expect(history.list().entries).toHaveLength(1);
    history.close();
  });

  it('says why a file it cannot use is not used, and never throws for it', () => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'history.sqlite'), 'not a database'.repeat(100));
    const history = historyIn(dataDir);
    history.record(ran('SELECT 1'));
    expect(history.list()).toEqual({ entries: [], problem: expect.stringContaining('cannot be used') });
    history.close();
  });
});

describe('history of the Consoles', () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    await databases.query('sqlite', 'CREATE TABLE orders (id INTEGER)');
  });
  afterAll(() => databases.drop());

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-history-'));
    handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: memorySecrets(),
    });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function call<T>(path: string, method = 'GET', body?: unknown) {
    const res = await fetch(origin + path, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await res.json()) as T;
  }
  const create = async (connection: object) =>
    (await call<SavedConnection>(API_PATHS.connections, 'POST', { name: 'Shop', ...connection })).id;
  const run = (id: string, sql: string) =>
    call<ConsoleRunResult>(API_PATHS.consoleRun, 'POST', { id, console: 'one', sql });
  const history = async (search = '') =>
    (await call<HistoryList>(`${API_PATHS.history}?${new URLSearchParams({ search })}`)).entries;

  it('has each statement that ran, and none of those left after a failure', async () => {
    const id = await create({ engine: 'sqlite', file: databases.sqlite.file });
    await run(id, 'INSERT INTO orders VALUES (1), (2); SELECT * FROM orders; SELECT * FROM nowhere; SELECT 4');
    const entries = await history();
    expect(entries.map(({ sql, status, rows, affected }) => ({ sql, status, rows, affected }))).toEqual([
      { sql: 'SELECT * FROM nowhere', status: 'failed' },
      { sql: 'SELECT * FROM orders', status: 'ok', rows: 2 },
      { sql: 'INSERT INTO orders VALUES (1), (2)', status: 'ok', affected: 2 },
    ]);
    expect(entries[0]).toMatchObject({ actor: 'you', connection: { id }, connectionName: 'Shop' });
    expect(await history('nowhere')).toHaveLength(1);
    expect(await call<HistoryEntry>(`${API_PATHS.history}?id=${entries[0]!.id}`)).toEqual(entries[0]);
  });

  it('records a run whose Console was closed as cancelled', async () => {
    const id = await create({ engine: 'sqlite', file: databases.sqlite.file });
    await run(id, 'SELECT 0');
    const long = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 5000000) SELECT count(*) FROM c';
    const running = run(id, long);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await call(`${API_PATHS.consoles}?console=one`, 'DELETE');
    await running;
    expect((await history('RECURSIVE'))[0]).toMatchObject({ status: 'cancelled' });
  });

  it.each(ENGINES)('has what ran on %s, failures included', async (engine) => {
    if (engine === 'sqlite') await databases.query(engine, 'SELECT 1');
    const connection =
      engine === 'sqlite'
        ? { engine, file: databases.sqlite.file }
        : (({ host, port, user, database }) => ({ engine, host, port, user, database }))(databases[engine]);
    const id = await create(connection);
    const password = engine === 'sqlite' ? undefined : databases[engine].password;
    await call(API_PATHS.consoleRun, 'POST', { id, console: engine, sql: 'SELECT 1; SELECT * FROM nowhere', password });
    expect((await history()).map(({ status }) => status)).toEqual(['failed', 'ok']);
  });
});
