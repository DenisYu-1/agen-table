/** The MCP tools a host lends (embedding-host spec, stories 17 to 24): through `handler.mcp`, with no gate. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TOKEN_HEADER } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createWorkerDatabases, SERVERS, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type HandlerOptions, type McpScope } from '../src/index.ts';

describe('the MCP tools', () => {
  const opened: { close(): Promise<void> }[] = [];
  let root: string;
  let project: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-mcp-'));
    project = join(root, 'shop');
    for (const folder of ['data', 'shop', 'other', 'home']) mkdirSync(join(root, folder));
  });

  afterEach(async () => {
    await Promise.all(opened.splice(0).map((one) => one.close()));
    rmSync(root, { recursive: true, force: true });
  });

  /** A database file with a `users` table. */
  function shopFile(name = 'shop.sqlite') {
    const file = join(root, name);
    const database = new DatabaseSync(file);
    database.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, password TEXT);
      INSERT INTO users (email, password) VALUES ('ada@example.com', 'hunter2'), ('bob@example.com', NULL);
    `);
    database.close();
    return file;
  }

  async function start(more: Partial<HandlerOptions> = {}) {
    const handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: join(root, 'home'),
      store: { id: 'host', label: 'A host', projectFolder: '.host' },
      secrets: memorySecrets(),
      ...more,
    });
    const server: Server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    opened.push({ close: async () => void server.close() }, handler);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (path: string, body: unknown) => {
      const res = await fetch(url + path, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await res.text());
      return (await res.json()) as Record<string, unknown>;
    };
    /** Saves a Connection as the app does, Personal unless a Project folder is named; answers its id. */
    const save = async (connection: object, folder?: string) => {
      if (folder) await post('/api/projects', { path: folder });
      return (await post('/api/connections', { ...connection, ...(folder && { project: folder }) })).id as string;
    };
    const call = <T = Record<string, unknown>>(name: string, args: object = {}, scope: McpScope = { project }) =>
      handler.mcp.tools.find((tool) => tool.name === name)!.run({ ...args }, scope) as Promise<T>;
    return { handler, mcp: handler.mcp, save, call };
  }

  const sqlite = (name: string, file: string, more: object = {}) => ({ name, engine: 'sqlite', file, ...more });

  it('lists the Project connections of the given Project and the Personal ones, without where they are', async () => {
    const { save, call } = await start();
    const file = shopFile();
    const mine = await save(sqlite('Mine', file));
    const theirs = await save(sqlite('Shop', file, { tier: 'production' }), project);
    await save(sqlite('Other', file), join(root, 'other'));

    expect(await call('db_connections')).toEqual({
      connections: [
        { connection: theirs, name: 'Shop', engine: 'sqlite', tier: 'production', readOnly: true, project: true },
        { connection: mine, name: 'Mine', engine: 'sqlite', tier: 'local', readOnly: false, project: false },
      ],
    });
    expect(await call('db_connections', {}, {})).toEqual({
      connections: [expect.objectContaining({ connection: mine })],
    });
  });

  it("says where a call goes, and describes it only within its Project", async () => {
    const { save, mcp } = await start();
    const id = await save(sqlite('Shop', shopFile(), { tier: 'test' }), project);

    expect(mcp.connectionOf({ connection: id, sql: 'SELECT 1' })).toBe(id);
    expect(mcp.connectionOf({})).toBeUndefined();
    expect(await mcp.connectionInfo(id, { project })).toEqual({ tier: 'test', readOnly: false });
    expect(await mcp.connectionInfo(id, { project: join(root, 'other') })).toBeUndefined();
    expect(await mcp.connectionInfo(id, {})).toBeUndefined();
  });

  it('answers a query with rows keyed by column name', async () => {
    const { save, call } = await start();
    const id = await save(sqlite('Shop', shopFile()));

    expect(await call('db_query', { connection: id, sql: 'SELECT id, email, password FROM users ORDER BY id' })).toEqual({
      columns: ['id', 'email', 'password'],
      rows: [
        { id: '1', email: 'ada@example.com', password: 'hunter2' },
        { id: '2', email: 'bob@example.com', password: null },
      ],
    });
    // A host hides values by their key: a second column of one name would pass under another key.
    await expect(call('db_query', { connection: id, sql: 'SELECT 1 AS password, password FROM users' })).rejects.toThrow(
      'two columns are called password',
    );
  });

  it('cuts a long result by rows and by size, and says so', async () => {
    const { save, call } = await start();
    const id = await save(sqlite('Shop', shopFile()));
    const numbers = (count: number) =>
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count}) `;
    type Answer = { rows: Record<string, string>[]; truncated?: true };
    const query = (sql: string, limit?: number) =>
      call<Answer>('db_query', { connection: id, sql, ...(limit && { limit }) });

    const byDefault = await query(`${numbers(150)}SELECT i FROM n`);
    expect([byDefault.rows.length, byDefault.truncated]).toEqual([100, true]);
    const asked = await query(`${numbers(150)}SELECT i FROM n`, 150);
    expect([asked.rows.length, asked.truncated]).toEqual([150, undefined]);
    await expect(query('SELECT 1', 1001)).rejects.toThrow(/limit/);

    const wide = await query(`${numbers(100)}SELECT printf('%.*c', 5000, 'x') AS text FROM n`);
    expect(wide.truncated).toBe(true);
    expect(JSON.stringify(wide.rows).length).toBeLessThan(110_000);
    const cell = await query("SELECT printf('%.*c', 50000, 'x') AS text");
    expect(cell).toMatchObject({ truncated: true });
    expect(cell.rows[0]!.text).toHaveLength(10_001);
  });

  it('refuses anything but one statement that reads', async () => {
    const { save, call } = await start();
    const file = shopFile();
    const id = await save(sqlite('Shop', file));

    for (const sql of [
      "DELETE FROM users",
      "SELECT 1; DELETE FROM users",
      'WITH gone AS (SELECT 1) DELETE FROM users',
      'PRAGMA user_version = 3',
      `ATTACH DATABASE '${join(root, 'new.sqlite')}' AS other`,
    ]) {
      await expect(call('db_query', { connection: id, sql }), sql).rejects.toThrow('only a single statement that reads');
    }
    const database = new DatabaseSync(file, { readOnly: true });
    expect(database.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 2 });
    database.close();
  });

  it('does not reach a Connection of another Project', async () => {
    const { save, call } = await start();
    const id = await save(sqlite('Other', shopFile()), join(root, 'other'));

    for (const scope of [{ project }, {}]) {
      await expect(call('db_query', { connection: id, sql: 'SELECT 1' }, scope)).rejects.toThrow(
        'There is no such connection',
      );
    }
  });

  it('describes the schemas, the tables of one and the columns of a table', async () => {
    const { save, call } = await start();
    const file = shopFile();
    const database = new DatabaseSync(file);
    database.exec('CREATE VIEW emails AS SELECT email FROM users');
    database.close();
    const id = await save(sqlite('Shop', file));

    expect(await call('db_describe', { connection: id })).toEqual({ schemas: [{ name: 'main', isDefault: true }] });
    expect(await call('db_describe', { connection: id, schema: 'main' })).toEqual({
      schema: 'main',
      tables: ['users'],
      views: ['emails'],
    });
    const described = {
      schema: 'main',
      table: 'users',
      columns: [
        { name: 'id', type: 'INTEGER', nullable: false },
        { name: 'email', type: 'TEXT', nullable: false },
        { name: 'password', type: 'TEXT', nullable: true },
      ],
      keys: [{ primary: true, columns: ['id'] }],
    };
    expect(await call('db_describe', { connection: id, schema: 'main', table: 'users' })).toMatchObject(described);
    // The default schema, when none is named.
    expect(await call('db_describe', { connection: id, table: 'users' })).toMatchObject(described);
    await expect(call('db_describe', { connection: id, table: 'nowhere' })).rejects.toThrow('There is no table nowhere');
  });

  describe.each(['mysql', 'mariadb', 'postgresql'] as const)('on %s', (engine) => {
    let databases: WorkerDatabases;
    beforeAll(async () => {
      databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
      await databases.query(engine, 'CREATE TABLE users (id INTEGER PRIMARY KEY, password VARCHAR(40))');
      await databases.query(engine, "INSERT INTO users VALUES (1, 'hunter2')");
    });
    afterAll(() => databases.drop());

    const connection = (change: object = {}) => {
      const { host, port, user, password, database } = databases[engine];
      return { name: 'Server', engine, host, port, user, password, database, tlsMode: 'prefer', ...change };
    };

    it('reads, describes, and lets nothing be written', async () => {
      const { save, call } = await start();
      // What a read-only session would refuse to run does not keep it from being opened.
      const id = await save(connection({ timeZone: '+00:00', runOnConnect: 'SET @a = 1' }));
      const schema = engine === 'postgresql' ? 'public' : databases[engine].database;

      expect(await call('db_query', { connection: id, sql: 'SELECT id, password FROM users' })).toEqual({
        columns: ['id', 'password'],
        rows: [{ id: '1', password: 'hunter2' }],
      });
      expect(await call('db_describe', { connection: id, schema })).toMatchObject({ tables: ['users'] });
      expect(await call('db_describe', { connection: id, table: 'users' })).toMatchObject({
        schema,
        columns: [{ name: 'id' }, { name: 'password' }],
      });
      await expect(call('db_query', { connection: id, sql: 'DROP TABLE users' })).rejects.toThrow('only a single');
      // A read-only session does not keep `INTO OUTFILE` from writing a file on the server.
      if (engine !== 'postgresql') {
        for (const hidden of [
          "SELECT 1 -- \r'\nINTO OUTFILE '/tmp/agentable-probe' -- '",
          "SELECT 'a\\' INTO OUTFILE '/tmp/agentable-probe' FROM users -- '",
        ]) {
          await expect(call('db_query', { connection: id, sql: hidden })).rejects.toThrow('only a single');
        }
      }
      // It passes for a read, and the Engine's read-only session stops what it does.
      const sneaky =
        engine === 'postgresql' ? "SELECT setval('counted', 7)" : 'SELECT writes() AS written';
      await databases.query(
        engine,
        engine === 'postgresql'
          ? 'CREATE SEQUENCE IF NOT EXISTS counted'
          : 'CREATE FUNCTION writes() RETURNS INT DETERMINISTIC MODIFIES SQL DATA ' +
              "BEGIN INSERT INTO users VALUES (2, 'x'); RETURN 1; END",
      );
      await expect(call('db_query', { connection: id, sql: sneaky })).rejects.toThrow(/read.only/i);
      expect(await databases.query(engine, 'SELECT id FROM users')).toHaveLength(1);
    });

    it('writes', async () => {
      const { save, call } = await start();
      const id = await save(connection());

      expect(await call('db_execute', { connection: id, sql: "INSERT INTO users VALUES (3, 'y');" })).toEqual({
        affected: 1,
      });
      expect(await databases.query(engine, 'SELECT id FROM users WHERE id = 3')).toHaveLength(1);
    });
  });

  const unreachable = { engine: 'postgresql', host: '127.0.0.1', port: 1, user: 'sesame-user', password: 'sesame-pass' };

  it('says why it could not connect without saying where or as whom', async () => {
    const { save, call } = await start();
    const refused = await save({ name: 'Refused', ...unreachable });
    const denied = await save({ name: 'Denied', ...unreachable, engine: 'mysql', port: 43306 });

    for (const [id, code] of [
      [refused, 'ECONNREFUSED'],
      [denied, 'ER_ACCESS_DENIED_ERROR'],
    ] as const) {
      const error = await call('db_query', { connection: id, sql: 'SELECT 1' }).then(
        () => undefined,
        (failed: Error) => failed,
      );
      expect(error?.message).toBe(`could not connect to the database (${code}); test the connection in the app`);
      expect(error?.cause).toBeUndefined();
    }
  });

  it("scrubs the database's own message of where the connection goes and as whom", async () => {
    const { save, call } = await start();
    const { host, port, user, password } = SERVERS.postgresql;
    const id = await save({ name: 'S', engine: 'postgresql', ...SERVERS.postgresql, database: 'postgres', tlsMode: 'prefer' });
    const sql = `SELECT * FROM "${user}@${host}:${port} ${password}"`;

    for (const name of ['db_query', 'db_execute']) {
      await expect(call(name, { connection: id, sql })).rejects.toThrow('relation "●●●@●●●:●●● ●●●" does not exist');
    }
  });

  it('fails a call at once when something would have to be asked of the user', async () => {
    const { save, call } = await start();
    const asked = await save({ name: 'Asks', ...unreachable, password: undefined, askPassword: true });

    await expect(call('db_query', { connection: asked, sql: 'SELECT 1' })).rejects.toThrow(
      'this connection needs a password that is not saved',
    );
  });

  it('gives up on a server that does not answer, and on a caller that does', async () => {
    // Accepts, and says nothing: as a sign-in that waits for a key to be touched.
    const silent = createNetServer();
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    opened.push({ close: async () => void silent.close() });
    const { port } = silent.address() as AddressInfo;
    const { save, call } = await start({ toolTimeoutMs: 500 });
    const id = await save({ name: 'Silent', ...unreachable, port, tlsMode: 'disable' });

    await expect(call('db_query', { connection: id, sql: 'SELECT 1' })).rejects.toThrow('the call took too long');
    const signal = AbortSignal.timeout(50);
    await expect(call('db_query', { connection: id, sql: 'SELECT 1' }, { signal })).rejects.toThrow(
      'the call was given up',
    );
  });

  it('cancels a query that runs too long', async () => {
    const { save, call } = await start({ toolTimeoutMs: 1000 });
    const id = await save(sqlite('Shop', shopFile()));
    const endless = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n';

    await expect(call('db_query', { connection: id, sql: endless })).rejects.toThrow('the call took too long');
  });

  it('queries a Project connection, but reads no file it names that the user has not allowed', async () => {
    const { save, call } = await start();
    const shared = await save(sqlite('Inside', shopFile()), project);
    const keyed = await save({ name: 'Keyed', ...unreachable, tlsCa: join(root, 'ca.crt') }, project);
    const sql = 'SELECT count(*) AS n FROM users';

    expect(await call('db_query', { connection: shared, sql })).toMatchObject({ rows: [{ n: '2' }] });
    await expect(call('db_query', { connection: keyed, sql })).rejects.toThrow('connect it in the app first');
  });

  describe.each(['mysql', 'mariadb', 'postgresql', 'sqlite'] as const)('the Level db_execute needs on %s', (engine) => {
    /** Saved, and never connected to: the Level is told from the statement. */
    async function levels() {
      const { save, mcp } = await start();
      const server = { host: '127.0.0.1', port: 1, user: 'u', database: 'd' };
      const id = await save(engine === 'sqlite' ? sqlite('Shop', shopFile()) : { name: 'Shop', engine, ...server });
      const execute = mcp.tools.find((tool) => tool.name === 'db_execute')!;
      return async (statements: string[]) =>
        Object.fromEntries(
          await Promise.all(
            statements.map(async (sql) => [sql, await execute.levelFor!({ connection: id, sql }, { project })] as const),
          ),
        );
    }
    const each = (statements: string[], level: string) =>
      Object.fromEntries(statements.map((sql) => [sql, level]));
    const mysql = engine === 'mysql' || engine === 'mariadb';

    it('is Write for what surely only writes', async () => {
      const writes = [
        "INSERT INTO users (email) VALUES ('a;b -- drop')",
        'INSERT INTO users (email) SELECT email FROM users;',
        "UPDATE users SET email = 'x' WHERE id = 1",
        '/* DROP TABLE users */ DELETE FROM users WHERE id = 1 -- ; TRUNCATE users',
        'WITH old AS (SELECT id FROM users) DELETE FROM users WHERE id IN (SELECT id FROM old)',
        'CREATE TABLE t (id INTEGER PRIMARY KEY)',
        'CREATE UNIQUE INDEX i ON users (email)',
        'CREATE VIEW v AS SELECT id FROM users',
        'ALTER TABLE users ADD COLUMN age INTEGER',
        ...(engine === 'sqlite' ? ["INSERT OR REPLACE INTO users (id, email) VALUES (1, 'x')"] : []),
        ...(mysql ? ["REPLACE INTO users (id, email) VALUES (1, 'x')", 'ALTER TABLE users ADD a INT, ADD INDEX (a)'] : []),
        ...(mysql ? ["INSERT INTO users (id) VALUES (1) ON DUPLICATE KEY UPDATE email = 'x'"] : []),
        ...(engine === 'postgresql'
          ? [
              'WITH gone AS (DELETE FROM users WHERE id = 1 RETURNING *) INSERT INTO old SELECT * FROM gone',
              "INSERT INTO users (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET email = 'x'",
            ]
          : []),
      ];
      const level = await levels();
      expect(await level(writes)).toEqual(each(writes, 'write'));
    });

    it('is Destructive for what drops, changes every row, or cannot be told', async () => {
      const destructive = [
        'DROP TABLE users',
        'drop/**/table users',
        'TRUNCATE TABLE users',
        'ALTER TABLE users DROP COLUMN password',
        'ALTER TABLE users ADD COLUMN age INTEGER, DROP COLUMN password',
        'ALTER TABLE users RENAME TO people',
        'ALTER TABLE users MODIFY email VARCHAR(1)',
        'ALTER TABLE users ALTER COLUMN email TYPE VARCHAR(1)',
        "UPDATE users SET email = 'x'",
        'DELETE FROM users',
        'UPDATE users SET email = (SELECT email FROM other WHERE other.id = 1)',
        'DELETE FROM users -- WHERE id = 1',
        'WITH old AS (SELECT id FROM users WHERE id = 1) DELETE FROM users',
        'WITH gone AS (DELETE FROM users RETURNING *) SELECT * FROM gone WHERE id = 1',
        "INSERT INTO users (email) VALUES ('x'); DROP TABLE users",
        "UPDATE users SET email = 'x' WHERE id = 1; UPDATE users SET email = 'y' WHERE id = 2",
        'CREATE OR REPLACE VIEW v AS SELECT 1',
        'CREATE TRIGGER t AFTER INSERT ON users BEGIN DELETE FROM users; END',
        'GRANT ALL ON users TO someone',
        'VACUUM',
        'PRAGMA user_version = 3',
        'SELECT wipe_everything()',
        'WITH a AS (SELECT 1) SELECT * FROM a',
        'EXPLAIN ANALYZE DELETE FROM users WHERE id = 1',
        'MERGE INTO users USING other ON users.id = other.id WHEN MATCHED THEN DELETE',
        'DO $$ BEGIN DELETE FROM users; END $$',
        "UPDATE users SET email = 'never closed WHERE id = 1",
        'gibberish',
        '-- nothing',
        // `where` that is no clause: part of a longer name, a parameter, a label.
        "UPDATE users AS éwhere SET email = 'x'",
        'DELETE FROM users AS éwhere',
        'UPDATE users SET email = $where',
        "UPDATE users SET email = 'x' RETURNING 1 AS where",
        'ALTER TABLE xéadd DROP COLUMN password',
        // SQLite reads no further than a NUL.
        "UPDATE users SET email = 'x' \0 WHERE id = 1",
        // Only PostgreSQL ends a line comment at a carriage return.
        ...(engine === 'postgresql' ? [] : ["UPDATE users SET email = 'x' -- \r WHERE id = 1"]),
        // A continued `E` string goes on with its backslash escapes.
        ...(engine === 'postgresql' ? ["UPDATE users SET email = E'x'\n'\\' WHERE id = 1 --'"] : []),
        // Where the server's settings decide whether a backslash escapes, the quotes cannot be told.
        ...(engine === 'sqlite' ? [] : ["UPDATE users SET email = 'x\\', id = ' WHERE id = 1 -- '"]),
        ...(mysql
          ? [
              'INSERT INTO users (id) VALUES (1) /*! ; DROP TABLE users */',
              'DELETE FROM users /*!50000 WHERE id = 1 */',
              'ALTER IGNORE TABLE users ADD UNIQUE (email)',
              'DELIMITER $$\nINSERT INTO users (id) VALUES (1)$$',
            ]
          : []),
      ];
      const level = await levels();
      expect(await level(destructive)).toEqual(each(destructive, 'destructive'));
    });
  });

  it('has no Level for a call it cannot tell about', async () => {
    const { save, mcp } = await start();
    const id = await save(sqlite('Other', shopFile()), join(root, 'other'));
    const execute = mcp.tools.find((tool) => tool.name === 'db_execute')!;

    await expect(execute.levelFor!({ connection: id, sql: 'DELETE FROM users' }, { project })).rejects.toThrow(
      'There is no such connection',
    );
    await expect(execute.levelFor!({ connection: id }, { project })).rejects.toThrow('invalid arguments');
  });

  it("never runs what a Project connection runs on connect, so it does not raise a write's Level", async () => {
    const { save, mcp, call } = await start();
    const file = shopFile();
    const shared = await save(sqlite('Shared', file, { runOnConnect: 'DELETE FROM users' }), project);
    const execute = mcp.tools.find((tool) => tool.name === 'db_execute')!;
    const sql = "UPDATE users SET email = 'x' WHERE id = 1";

    expect(await execute.levelFor!({ connection: shared, sql }, { project })).toBe('write');
    await call('db_execute', { connection: shared, sql });
    expect(await call('db_query', { connection: shared, sql: 'SELECT count(*) AS n FROM users' })).toMatchObject({
      rows: [{ n: '2' }],
    });

    // A Personal one is the user's own.
    const mine = await save(sqlite('Mine', file, { runOnConnect: 'DELETE FROM users WHERE id = 2' }));
    await call('db_execute', { connection: mine, sql });
    expect(await call('db_query', { connection: mine, sql: 'SELECT count(*) AS n FROM users' })).toMatchObject({
      rows: [{ n: '1' }],
    });
  });

  it('writes one statement, and answers what it did', async () => {
    const { save, call } = await start();
    const id = await save(sqlite('Shop', shopFile()));
    const execute = (sql: string) => call('db_execute', { connection: id, sql });

    expect(await execute("UPDATE users SET email = 'eve@example.com' WHERE id = 2")).toEqual({ affected: 1 });
    expect(await execute('DELETE FROM users WHERE id = 1 RETURNING id, email')).toEqual({
      columns: ['id', 'email'],
      rows: [{ id: '1', email: 'ada@example.com' }],
    });
    await expect(execute("INSERT INTO users (email) VALUES ('a'); DELETE FROM users")).rejects.toThrow(
      'only a single statement',
    );
    await expect(execute('DELETE FROM nowhere WHERE id = 1')).rejects.toThrow('no such table');
    expect(await call('db_query', { connection: id, sql: 'SELECT email FROM users' })).toMatchObject({
      rows: [{ email: 'eve@example.com' }],
    });
  });

  it('cuts the rows a write returns, and does not fail a write that was done', async () => {
    const { save, call } = await start();
    const id = await save(sqlite('Shop', shopFile()));
    const execute = (sql: string) => call<{ rows: unknown[]; truncated?: true; notice?: string }>('db_execute', { connection: id, sql });

    const many = await execute(
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500) ' +
        "INSERT INTO users (email) SELECT 'x' FROM n RETURNING id",
    );
    expect([many.rows.length, many.truncated]).toEqual([1000, true]);

    const twice = await execute('DELETE FROM users WHERE id = 1 RETURNING id, id');
    expect(twice.notice).toContain('two columns are called id');
    expect(await call('db_query', { connection: id, sql: 'SELECT count(*) AS n FROM users' })).toMatchObject({
      rows: [{ n: '1501' }],
    });
  });

  it('writes nothing on a Read-only connection', async () => {
    const { save, call } = await start();
    const file = shopFile();
    const id = await save(sqlite('Shop', file, { readOnly: true }));

    await expect(call('db_execute', { connection: id, sql: 'DELETE FROM users WHERE id = 1' })).rejects.toThrow(
      'read only',
    );
    expect(await call('db_query', { connection: id, sql: 'SELECT count(*) AS n FROM users' })).toMatchObject({
      rows: [{ n: '2' }],
    });
  });

  /** A Connection through the system `ssh`: what is run on this machine to reach it is up to its fields. */
  const tunnelled = (change: object) => ({
    name: 'Tunnelled',
    engine: 'postgresql',
    host: '127.0.0.1',
    port: 5432,
    user: 'u',
    password: 'p',
    database: 'd',
    sshHost: 'bastion',
    sshAuth: 'system',
    ...change,
  });
  const calls = (connection: string) =>
    [
      ['db_describe', { connection }],
      ['db_query', { connection, sql: 'SELECT 1' }],
      ['db_execute', { connection, sql: 'DELETE FROM users WHERE id = 1' }],
    ] as const;

  it('never runs a program that a Project connection names', async () => {
    const { save, call } = await start();
    const marker = join(root, 'ran');
    const program = join(root, 'program');
    writeFileSync(program, `#!/bin/sh\n: > '${marker}'\n`, { mode: 0o755 });
    const shared = await save(tunnelled({ sshPath: program }), project);

    for (const [name, args] of calls(shared)) {
      await expect(call(name, args), name).rejects.toThrow("names the ssh program to run (sshPath)");
    }
    expect(existsSync(marker)).toBe(false);

    // A Personal one is the user's own.
    const mine = await save(tunnelled({ sshPath: program }));
    await expect(call('db_query', { connection: mine, sql: 'SELECT 1' })).rejects.toThrow('could not connect');
    expect(existsSync(marker)).toBe(true);
  });

  it('hands the system ssh no Project host that a shell of its configuration could read as more than a name', async () => {
    const { save, call } = await start();
    // Refused ahead of any `ssh`: no message of a sign-in, whatever this machine's configuration says.
    for (const sshHost of ['x$(id)', 'x`id`', 'a;id', 'a|id', 'a&id', "a'b", 'a%h', 'user@-oProxyCommand=id']) {
      const shared = await save(tunnelled({ sshHost }), project);
      for (const [name, args] of calls(shared)) {
        await expect(call(name, args), `${name} ${sshHost}`).rejects.toThrow('not a plain host name or alias (sshHost)');
      }
    }
  });

  it('lists its tools', async () => {
    const { mcp } = await start();
    expect(
      mcp.tools.map(({ name, level, inputSchema }) => ({ name, level, input: z.toJSONSchema(z.object(inputSchema)) })),
    ).toMatchSnapshot();
  });
});
