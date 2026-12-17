import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  API_PATHS,
  TOKEN_HEADER,
  type ConsoleDatabasesResult,
  type ConsoleRunResult,
  type HistoryList,
  type SavedConnection,
} from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

const ENGINES = ['mysql', 'mariadb', 'postgresql'] as const;
const CURRENT = { mysql: 'DATABASE()', mariadb: 'DATABASE()', postgresql: 'current_database()' };

describe('the database of a Console', () => {
  let root: string;
  let databases: WorkerDatabases;
  let other: string;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    other = `${databases.name}_other`;
    for (const engine of ENGINES) await databases.query(engine, `CREATE DATABASE ${other}`);
  });
  afterAll(async () => {
    for (const engine of ENGINES) {
      await databases.query(engine, `DROP DATABASE ${other}${engine === 'postgresql' ? ' WITH (FORCE)' : ''}`);
    }
    await databases.drop();
  });

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-console-database-'));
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

  const create = async (engine: (typeof ENGINES)[number], more: object = {}) => {
    const { host, port, user, database, password } = databases[engine];
    const connection = { name: 'Shop', engine, host, port, user, database, ...more };
    const { id } = await call<SavedConnection>(API_PATHS.connections, 'POST', connection);
    return { id, password };
  };
  const run = (body: object) => call<ConsoleRunResult>(API_PATHS.consoleRun, 'POST', { console: 'one', ...body });
  const rows = (result: ConsoleRunResult) => (result.outcomes![0] as { rows: unknown }).rows;

  describe.each(ENGINES)('%s', (engine) => {
    it('lists the databases of the server, after asking what connecting needs', async () => {
      const { id, password } = await create(engine);
      const asked = await call<ConsoleDatabasesResult>(API_PATHS.consoleDatabases, 'POST', { id });
      expect(asked.passwordNeeded).toBeDefined();
      const { databases: listed } = await call<ConsoleDatabasesResult>(API_PATHS.consoleDatabases, 'POST', {
        id,
        password,
      });
      expect(listed).toEqual(expect.arrayContaining([databases.name, other]));
      for (const own of ['template0', 'template1', 'information_schema', 'performance_schema']) {
        expect(listed).not.toContain(own);
      }
    });

    it('runs on the database that is picked, which History shows, and leaves the Connection as it is', async () => {
      const { id, password } = await create(engine);
      const sql = `SELECT ${CURRENT[engine]}`;
      expect(rows(await run({ id, password, sql }))).toEqual([[databases.name]]);
      expect(rows(await run({ id, password, sql, database: other }))).toEqual([[other]]);
      expect(rows(await run({ id, password, sql }))).toEqual([[databases.name]]);
      const { entries } = await call<HistoryList>(API_PATHS.history);
      expect(entries.map(({ database }) => database)).toEqual([databases.name, other, databases.name]);
    });

    it('keeps a Read-only connection read-only on the database that is picked', async () => {
      const { id, password } = await create(engine, { readOnly: true });
      const result = await run({ id, password, database: other, sql: 'CREATE TABLE made (id INTEGER)' });
      expect(result.outcomes).toEqual([expect.objectContaining({ error: expect.any(String) })]);
    });
  });

  it('does not run outside the transaction when the database is another', async () => {
    const { id, password } = await create('postgresql');
    await run({ id, password, manual: true, sql: 'SELECT 1' });
    expect(await run({ id, password, manual: true, database: other, sql: 'SELECT 1' })).toEqual({
      transactionLost: true,
    });
  });
});
