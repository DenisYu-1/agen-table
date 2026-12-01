import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  API_PATHS,
  TOKEN_HEADER,
  type ConsoleMoreResult,
  type ConsoleRunResult,
  type HistoryList,
  type SavedConnection,
} from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

const ENGINES = ['sqlite', 'postgresql', 'mysql', 'mariadb'] as const;
type Engine = (typeof ENGINES)[number];

describe('confirming writes in a Console', () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    for (const engine of ENGINES) {
      await databases.query(engine, 'CREATE TABLE guarded (id INTEGER PRIMARY KEY, n INTEGER)');
    }
  });
  afterAll(() => databases.drop());

  beforeEach(async () => {
    for (const engine of ENGINES) {
      await databases.query(engine, 'DELETE FROM guarded');
      await databases.query(engine, 'INSERT INTO guarded VALUES (1, 1), (2, 2), (3, 3)');
    }
    root = mkdtempSync(join(tmpdir(), 'agentable-confirm-'));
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

  /** A Connection to an Engine, and what it takes to sign in. */
  async function connect(engine: Engine, more: object = {}) {
    let connection: object = { engine, file: databases.sqlite.file };
    let password: string | undefined;
    if (engine !== 'sqlite') {
      const { host, port, user, database } = databases[engine];
      password = databases[engine].password;
      connection = { engine, host, port, user, database };
    }
    // The test engines' certificates are from no well known authority.
    const body = { name: 'Shop', tlsMode: 'prefer', ...connection, ...more };
    const { id } = await call<SavedConnection>(API_PATHS.connections, 'POST', body);
    return { id, password };
  }
  const run = (on: { id: string; password?: string }, sql: string, more: object = {}) =>
    call<ConsoleRunResult>(API_PATHS.consoleRun, 'POST', { ...on, console: 'one', sql, ...more });
  const ids = async (engine: Engine = 'sqlite') =>
    (await databases.query(engine, 'SELECT id FROM guarded ORDER BY id')).map(({ id }) => Number(id));

  it('asks before a write on staging, saying where and which statements, and runs nothing until then', async () => {
    const on = await connect('sqlite', { tier: 'staging' });
    const sql = 'SELECT 1; DELETE FROM guarded WHERE id = 1;\nINSERT INTO guarded VALUES (4, 4)';
    const asked = await run(on, sql);
    expect(asked.outcomes).toBeUndefined();
    expect(asked.confirm).toEqual({
      connection: 'Shop',
      tier: 'staging',
      statements: [
        { from: 10, to: 42 },
        { from: 44, to: 77 },
      ],
      approval: expect.any(String),
    });
    expect(await ids()).toEqual([1, 2, 3]);
    expect((await call<HistoryList>(API_PATHS.history)).entries).toEqual([]);

    const done = await run(on, sql, { confirmed: asked.confirm!.approval });
    expect(done.confirm).toBeUndefined();
    expect(done.outcomes).toHaveLength(3);
    expect(await ids()).toEqual([2, 3, 4]);
  });

  it('takes an approval for what it was given for only', async () => {
    const on = await connect('sqlite', { confirmWrites: 'always' });
    const asked = await run(on, 'DELETE FROM guarded WHERE id = 1');
    const other = await run(on, 'DELETE FROM guarded WHERE id = 2', { confirmed: asked.confirm!.approval });
    expect(other.confirm).toBeDefined();
    expect(await ids()).toEqual([1, 2, 3]);
  });

  it('asks about an UPDATE or DELETE without WHERE although writes are not confirmed', async () => {
    const on = await connect('sqlite', { confirmWrites: 'never' });
    expect((await run(on, 'INSERT INTO guarded VALUES (4, 4)')).outcomes).toMatchObject([{ affected: 1 }]);
    const asked = await run(on, 'DELETE FROM guarded');
    expect(asked.confirm).toMatchObject({ tier: 'local', statements: [{ noWhere: true }] });
    expect(await ids()).toEqual([1, 2, 3, 4]);
  });

  it('asks outside transactions only, where Confirm writes says so', async () => {
    const on = await connect('sqlite', { confirmWrites: 'outside-transactions' });
    const write = 'INSERT INTO guarded VALUES (4, 4)';
    expect((await run(on, write)).confirm).toBeDefined();
    expect((await run(on, write, { manual: true })).transaction).toBe('open');
    // The one that is open now, in either mode.
    expect((await run(on, 'INSERT INTO guarded VALUES (5, 5)')).confirm).toBeUndefined();
    // Closing a session does not wait for its lock on the file to be gone.
    await run(on, 'ROLLBACK');
  });

  it('does not ask on a Read-only connection, which refuses the write', async () => {
    const on = await connect('sqlite', { readOnly: true, confirmWrites: 'always' });
    const body = await run(on, 'DELETE FROM guarded');
    expect(body.confirm).toBeUndefined();
    expect(body.outcomes).toMatchObject([{ error: expect.stringMatching(/read only/) }]);
  });

  it('keeps an unread result readable while it asks', async () => {
    const on = await connect('sqlite', { confirmWrites: 'always' });
    const many = 'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 900) SELECT n FROM c';
    expect((await run(on, many)).outcomes).toMatchObject([{ more: true }]);
    expect((await run(on, 'DELETE FROM guarded WHERE id = 1')).confirm).toBeDefined();
    const rest = await call<ConsoleMoreResult>(API_PATHS.consoleMore, 'POST', { console: 'one' });
    expect(rest.rows).toHaveLength(400);
  });

  it.each(['postgresql', 'mysql', 'mariadb'] as const)(
    'says on %s how many rows a write is expected to touch, without running it',
    async (engine) => {
      const on = await connect(engine, { confirmWrites: 'always' });
      await databases.query(engine, engine === 'postgresql' ? 'ANALYZE guarded' : 'ANALYZE TABLE guarded');
      for (const sql of ['DELETE FROM guarded WHERE n > 0', 'UPDATE guarded SET n = n + 1']) {
        const { confirm } = await run(on, sql, { manual: true });
        const rows = confirm!.statements[0]!.rows;
        expect(rows, sql).toMatch(/^\d+$/);
        expect(Number(rows), sql).toBeGreaterThan(0);
      }
      expect(await ids(engine)).toEqual([1, 2, 3]);
      const sum = await databases.query(engine, 'SELECT SUM(n) AS n FROM guarded');
      expect(Number(sum[0]!.n)).toBe(6);
    },
  );

  it('has no estimate on SQLite', async () => {
    const on = await connect('sqlite', { confirmWrites: 'always' });
    const { confirm } = await run(on, 'DELETE FROM guarded WHERE id = 1');
    expect(confirm!.statements).toEqual([{ from: 0, to: 32 }]);
  });
});
