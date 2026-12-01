import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  API_PATHS,
  TOKEN_HEADER,
  type ConsoleRunResult,
  type ConsoleTransactionResult,
  type HistoryList,
  type SavedConnection,
} from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

const ENGINES = ['sqlite', 'postgresql', 'mariadb'] as const;
type Engine = (typeof ENGINES)[number];

describe("Consoles' transactions", () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    for (const engine of ENGINES) await databases.query(engine, 'CREATE TABLE kept (id INTEGER)');
  });
  afterAll(() => databases.drop());

  beforeEach(async () => {
    for (const engine of ENGINES) await databases.query(engine, 'DELETE FROM kept');
    root = mkdtempSync(join(tmpdir(), 'agentable-transactions-'));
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
    return { status: res.status, body: (await res.json()) as T };
  }

  const create = async (connection: object) =>
    (await call<SavedConnection>(API_PATHS.connections, 'POST', { name: 'Shop', ...connection })).body.id;
  const lite = (more: object = {}) => create({ engine: 'sqlite', file: databases.sqlite.file, ...more });
  async function onServer(engine: Exclude<Engine, 'sqlite'>) {
    const { host, port, user, database, password } = databases[engine];
    const id = await create({ engine, host, port, user, database, tlsMode: 'prefer' });
    return { id, password };
  }
  const run = async (id: string, sql: string, more: object = {}) =>
    (await call<ConsoleRunResult>(API_PATHS.consoleRun, 'POST', { id, console: 'one', sql, ...more })).body;
  const end = async (action: 'commit' | 'rollback') =>
    (await call<ConsoleTransactionResult>(API_PATHS.consoleTransaction, 'POST', { console: 'one', action })).body;
  const kept = async (engine: Engine = 'sqlite') => (await databases.query(engine, 'SELECT id FROM kept')).length;
  const manual = { manual: true };

  it('commits each statement by itself unless the mode is manual', async () => {
    const id = await lite();
    const body = await run(id, 'INSERT INTO kept VALUES (1)');
    expect(body.transaction).toBeUndefined();
    expect(await kept()).toBe(1);
  });

  it('keeps what runs in manual mode in one transaction, until it is committed or rolled back', async () => {
    const id = await lite();
    expect((await run(id, 'INSERT INTO kept VALUES (1)', manual)).transaction).toBe('open');
    expect((await run(id, 'INSERT INTO kept VALUES (2); SELECT id FROM kept', manual)).transaction).toBe('open');
    expect(await kept()).toBe(0);
    expect(await end('rollback')).toEqual({});
    expect(await kept()).toBe(0);

    await run(id, 'INSERT INTO kept VALUES (3)', manual);
    expect(await end('commit')).toEqual({});
    expect(await kept()).toBe(1);
    // With nothing open, there is nothing to end.
    expect(await end('commit')).toEqual({});
  });

  it('says that a transaction is open that the SQL itself began, and when it ended it', async () => {
    const id = await lite();
    expect((await run(id, 'BEGIN')).transaction).toBe('open');
    expect((await run(id, 'INSERT INTO kept VALUES (1)')).transaction).toBe('open');
    expect((await run(id, 'COMMIT')).transaction).toBeUndefined();
    expect(await kept()).toBe(1);
  });

  it('begins nothing in manual mode before a statement that is about the transaction', async () => {
    const id = await lite();
    const body = await run(id, 'BEGIN; INSERT INTO kept VALUES (1); COMMIT', manual);
    expect(body.outcomes!.filter((outcome) => 'error' in outcome)).toEqual([]);
    expect(body.transaction).toBeUndefined();
    expect((await run(id, 'PRAGMA foreign_keys = ON', manual)).transaction).toBeUndefined();
  });

  it('records Commit and Rollback in the history, and not what it began itself', async () => {
    const id = await lite();
    await run(id, 'INSERT INTO kept VALUES (1)', manual);
    await end('commit');
    const { entries } = (await call<HistoryList>(API_PATHS.history)).body;
    expect(entries.map(({ sql }) => sql)).toEqual(['COMMIT', 'INSERT INTO kept VALUES (1)']);
  });

  it('has no manual mode on a Read-only connection', async () => {
    const id = await lite({ readOnly: true });
    const body = await run(id, 'SELECT 1', manual);
    expect(body.outcomes![0]).toHaveProperty('rows');
    expect(body.transaction).toBeUndefined();
  });

  it('says that a transaction failed, and only rolls such a one back', async () => {
    const { id, password } = await onServer('postgresql');
    await run(id, 'INSERT INTO kept VALUES (1)', { ...manual, password });
    expect((await run(id, 'SELECT * FROM nowhere', manual)).transaction).toBe('failed');
    expect(await end('commit')).toEqual({ transaction: 'failed', failure: expect.stringMatching(/roll it back/) });
    expect(await end('rollback')).toEqual({});
    expect(await kept('postgresql')).toBe(0);
  });

  it('says why a commit failed, and what is left', async () => {
    const { id, password } = await onServer('postgresql');
    onTestFinished(async () => void (await databases.query('postgresql', 'DROP TABLE IF EXISTS deferred')));
    await databases.query('postgresql', 'CREATE TABLE deferred (id INTEGER UNIQUE DEFERRABLE INITIALLY DEFERRED)');
    await run(id, 'INSERT INTO deferred VALUES (1), (1)', { ...manual, password });
    expect(await end('commit')).toEqual({ failure: expect.stringMatching(/unique/) });
  });

  it('says that the transaction was lost with a Connection that changed, and runs nothing then', async () => {
    const id = await lite();
    await run(id, 'INSERT INTO kept VALUES (1)', manual);
    const change = { name: 'Shop', engine: 'sqlite', file: databases.sqlite.file, confirmWrites: 'always' };
    await call(`${API_PATHS.connections}/${id}`, 'PUT', change);
    expect(await run(id, 'INSERT INTO kept VALUES (2)')).toEqual({ transactionLost: true });
    expect(await kept()).toBe(0);
    // Said once.
    expect((await run(id, 'INSERT INTO kept VALUES (3)')).outcomes).toMatchObject([{ affected: 1 }]);
  });

  it('says that the transaction was lost to a Commit that comes too late', async () => {
    const id = await lite();
    await run(id, 'INSERT INTO kept VALUES (1)', manual);
    await call(`${API_PATHS.connections}/${id}`, 'DELETE');
    expect(await end('commit')).toEqual({ transactionLost: true });
    expect(await end('commit')).toEqual({ transactionLost: true });
    expect(await kept()).toBe(0);
  });

  it('says that the transaction was lost once the server has ended the session', async () => {
    const { id, password } = await onServer('mariadb');
    await run(id, 'INSERT INTO kept VALUES (1)', { ...manual, password });
    const [asked] = (await run(id, 'SELECT CONNECTION_ID()', manual)).outcomes as unknown as { rows: string[][] }[];
    await databases.query('mariadb', `KILL ${asked!.rows[0]![0]}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await end('commit')).toEqual({ transactionLost: true });
    expect(await kept('mariadb')).toBe(0);
  });

  it('says at once that the transaction was lost with the session that cancelling ended', async () => {
    const id = await lite();
    const slow =
      'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 1000000000) SELECT count(*) FROM c';
    const running = run(id, `INSERT INTO kept VALUES (1); ${slow}`, manual);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await call(API_PATHS.consoleCancel, 'POST', { console: 'one' });
    const body = await running;
    expect(body.transactionLost).toBe(true);
    expect(body.transaction).toBeUndefined();
    expect((await run(id, 'SELECT 1')).outcomes).toMatchObject([{ rows: [['1']] }]);
  });

  it('closes a session that is left idle for long, but never one with an open transaction', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const id = await lite();
    /** A temporary table is seen by the session that made it, and by no other. */
    const marked = async () => !('error' in (await run(id, 'SELECT * FROM mine')).outcomes![0]!);
    await run(id, 'CREATE TEMP TABLE mine (id INTEGER)');
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(await marked()).toBe(true);
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(await marked()).toBe(false);

    await run(id, 'CREATE TEMP TABLE mine (id INTEGER)');
    await run(id, 'BEGIN');
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(await marked()).toBe(true);
    expect((await run(id, 'COMMIT')).transaction).toBeUndefined();
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(await marked()).toBe(false);
  });

  it('refuses to end a transaction without a Console or an action', async () => {
    for (const body of [{}, { console: 'one' }, { console: 'one', action: 'abort' }, { action: 'commit' }]) {
      expect((await call(API_PATHS.consoleTransaction, 'POST', body)).status).toBe(400);
    }
  });
});
