import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  API_PATHS,
  TOKEN_HEADER,
  type ConnectResult,
  type ExplorerState,
  type ObjectDdl,
  type SavedConnection,
} from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('the explorer', () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    await databases.query('sqlite', 'CREATE TABLE orders (id INTEGER)');
    await databases.query('mariadb', 'CREATE TABLE orders (id INTEGER)');
  });
  afterAll(() => databases.drop());

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-explorer-'));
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

  async function call<T = { message?: string }>(path: string, method = 'GET', body?: unknown) {
    const res = await fetch(origin + path, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  const create = async (connection: object) =>
    (await call<SavedConnection>(API_PATHS.connections, 'POST', { name: 'Shop', ...connection })).body.id;
  const lite = () => create({ engine: 'sqlite', file: databases.sqlite.file });
  const maria = () => {
    const { host, port, user, database } = databases.mariadb;
    return create({ engine: 'mariadb', host, port, user, database });
  };

  const connect = (id: string, answers: object = {}) =>
    call<ConnectResult & { message?: string }>(API_PATHS.explorer, 'POST', { id, ...answers });
  const disconnect = (id: string) => call(`${API_PATHS.explorer}?id=${id}`, 'DELETE');
  const connected = async () =>
    (await call<ExplorerState>(API_PATHS.explorer)).body.connected.map(({ id }) => id);
  const schemas = (id: string) => call(`${API_PATHS.explorerSchemas}?id=${id}`);
  const tables = (id: string, schema: string) =>
    call<{ name: string }[] & { message?: string }>(
      `${API_PATHS.explorerTables}?${new URLSearchParams({ id, schema })}`,
    );

  it('connects, and says what it is connected to', async () => {
    const id = await lite();
    const { status, body } = await connect(id);
    expect(status).toBe(200);
    expect(body.connected).toMatchObject({ id, capabilities: { schemas: false, triggers: true } });
    expect(body.connected!.serverVersion).toMatch(/^3\.\d+/);
    expect(await connected()).toEqual([id]);
  });

  it('lists the schemas and tables of what it is connected to', async () => {
    const id = await lite();
    await connect(id);
    expect((await schemas(id)).body).toEqual([{ name: 'main', isDefault: true }]);
    expect((await tables(id, 'main')).body).toEqual([{ name: 'orders' }]);
  });

  it('asks for the password it does not have, and connects once it has it', async () => {
    const id = await maria();
    const asked = await connect(id);
    expect(asked.body.passwordNeeded).toBeTruthy();
    expect(asked.body.connected).toBeUndefined();
    expect(await connected()).toEqual([]);

    const answered = await connect(id, { password: databases.mariadb.password });
    expect(answered.body.connected!.serverVersion).toContain('MariaDB');
    expect((await tables(id, databases.name)).body).toEqual([{ name: 'orders' }]);
  });

  it('says why it could not connect', async () => {
    const id = await maria();
    const { status, body } = await connect(id, { password: 'not it' });
    expect(status).toBe(500);
    expect(body.message).toContain('Access denied');
    expect(await connected()).toEqual([]);
  });

  it('keeps a listing until it is disconnected', async () => {
    const id = await lite();
    await connect(id);
    await tables(id, 'main');
    await databases.query('sqlite', 'CREATE TABLE later (id INTEGER)');
    try {
      expect((await tables(id, 'main')).body).toEqual([{ name: 'orders' }]);
      await disconnect(id);
      await connect(id);
      expect((await tables(id, 'main')).body).toEqual([{ name: 'later' }, { name: 'orders' }]);
    } finally {
      await databases.query('sqlite', 'DROP TABLE later');
    }
  });

  it('lists nothing of what it is not connected to', async () => {
    const id = await lite();
    expect(await schemas(id)).toMatchObject({ status: 409, body: { message: 'Not connected' } });
    await connect(id);
    expect((await disconnect(id)).status).toBe(200);
    expect(await connected()).toEqual([]);
    expect((await tables(id, 'main')).status).toBe(409);
  });

  it('keeps one session for a Connection asked for twice at once', async () => {
    const id = await lite();
    const both = await Promise.all([connect(id), connect(id)]);
    expect(both.map(({ body }) => body.connected?.id)).toEqual([id, id]);
    expect(await connected()).toEqual([id]);
  });

  it('is not connected after a disconnect that came while it was connecting', async () => {
    const id = await maria();
    const connecting = connect(id, { password: databases.mariadb.password });
    // Long enough for the request to arrive, shorter than signing in takes.
    await new Promise((resolve) => setImmediate(resolve));
    await disconnect(id);
    await connecting;
    await disconnect(id);
    expect(await connected()).toEqual([]);
  });

  it('is no longer connected once the Connection was changed', async () => {
    const id = await lite();
    await connect(id);
    await call(`${API_PATHS.connections}/${id}`, 'PUT', {
      name: 'Shop',
      engine: 'sqlite',
      file: databases.sqlite.file,
      readOnly: true,
    });
    expect((await tables(id, 'main')).status).toBe(409);
    expect(await connected()).toEqual([]);
  });

  it('stays connected when only the name or color of the Connection changed', async () => {
    const id = await lite();
    await connect(id);
    await call(`${API_PATHS.connections}/${id}`, 'PUT', {
      name: 'Store',
      engine: 'sqlite',
      file: databases.sqlite.file,
      color: 'red',
      // What was left out, said.
      tier: 'local',
      readOnly: false,
      confirmWrites: 'never',
    });
    expect(await connected()).toEqual([id]);
  });

  it('is no longer connected once the Connection was deleted', async () => {
    const id = await lite();
    await connect(id);
    await call(`${API_PATHS.connections}/${id}`, 'DELETE');
    expect(await connected()).toEqual([]);
  });

  it('says there is no such Connection', async () => {
    expect((await connect('nothing')).status).toBe(404);
  });

  const objects = (id: string, kind: string, schema = 'main') =>
    call(`${API_PATHS.explorerObjects}?${new URLSearchParams({ id, schema, kind })}`);

  it('lists views, and says what a table is made of, once until it is disconnected', async () => {
    const id = await lite();
    await connect(id);
    const of = new URLSearchParams({ id, schema: 'main', table: 'orders' });
    const table = () => call(`${API_PATHS.explorerTable}?${of}`);
    expect((await objects(id, 'views')).body).toEqual([]);
    const columns = [{ name: 'id', type: 'INTEGER', nullable: true }];
    expect((await table()).body).toMatchObject({ columns, keys: [], triggers: [] });
    await databases.query('sqlite', 'CREATE VIEW recent AS SELECT id FROM orders');
    try {
      expect((await objects(id, 'views')).body).toEqual([]);
      await disconnect(id);
      await connect(id);
      expect((await objects(id, 'views')).body).toEqual([{ name: 'recent' }]);
    } finally {
      await databases.query('sqlite', 'DROP VIEW recent');
    }
  });

  it('says what the Engine does not have, and takes no other kind', async () => {
    const id = await lite();
    await connect(id);
    expect(await objects(id, 'events')).toMatchObject({ status: 404, body: { message: 'This Engine has no events' } });
    expect((await objects(id, 'close')).status).toBe(400);
    expect((await call(`${API_PATHS.explorerTable}?id=${id}&schema=main`)).status).toBe(400);
  });

  it('takes only text for what names a Connection and a schema', async () => {
    expect((await call(API_PATHS.explorer, 'POST', { id: 1 })).status).toBe(400);
    expect((await call(API_PATHS.explorerTables + '?id=a')).status).toBe(400);
  });

  const ddl = (id: string, query: Record<string, string>) =>
    call<ObjectDdl & { message?: string }>(`${API_PATHS.explorerDdl}?${new URLSearchParams({ id, ...query })}`);

  it('answers the DDL of an object, and says why there is none', async () => {
    const id = await lite();
    await connect(id);
    const query = { schema: 'main', kind: 'table', name: 'orders' };
    expect(await ddl(id, query)).toEqual({ status: 200, body: { ddl: 'CREATE TABLE orders (id INTEGER);' } });
    expect((await ddl(id, { ...query, name: 'nowhere' })).body.message).toBe('There is no table nowhere');
    expect((await ddl(id, { ...query, kind: 'database' })).status).toBe(400);
    expect((await ddl(id, { schema: 'main', kind: 'trigger', name: 'audit' })).status).toBe(400);
    await disconnect(id);
    expect((await ddl(id, query)).status).toBe(409);
  });

  it('reads once, and again after the cache is dropped', async () => {
    const id = await lite();
    await connect(id);
    const query = { schema: 'main', kind: 'table', name: 'kept' };
    await databases.query('sqlite', 'CREATE TABLE kept (a INTEGER)');
    onTestFinished(async () => void (await databases.query('sqlite', 'DROP TABLE IF EXISTS kept')));
    const names = async () => (await tables(id, 'main')).body.map(({ name }) => name);
    expect(await names()).toEqual(['kept', 'orders']);
    expect((await ddl(id, query)).body.ddl).toContain('a INTEGER');

    await databases.query('sqlite', 'DROP TABLE kept');
    await databases.query('sqlite', 'CREATE TABLE kept (b INTEGER)');
    await databases.query('sqlite', 'CREATE TABLE later (id INTEGER)');
    onTestFinished(async () => void (await databases.query('sqlite', 'DROP TABLE later')));
    expect(await names()).toEqual(['kept', 'orders']);
    expect((await ddl(id, query)).body.ddl).toContain('a INTEGER');

    expect((await call(API_PATHS.explorerCache, 'DELETE')).status).toBe(200);
    expect(await names()).toEqual(['kept', 'later', 'orders']);
    expect((await ddl(id, query)).body.ddl).toContain('b INTEGER');
    expect(await connected()).toEqual([id]);
  });
});
