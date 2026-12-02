import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type GridPage, type SavedConnection } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('the grid route', () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    await databases.query('sqlite', 'CREATE TABLE orders (id INTEGER PRIMARY KEY, item TEXT)');
    await databases.query('sqlite', "INSERT INTO orders VALUES (1, 'a'), (2, 'b'), (3, 'c')");
  });
  afterAll(() => databases.drop());

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-grid-'));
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

  async function call<T = { message?: string }>(path: string, body: unknown) {
    const res = await fetch(origin + path, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  }
  const create = async (extra: object = {}) =>
    (await call<SavedConnection>(API_PATHS.connections, { name: 'Shop', engine: 'sqlite', file: databases.sqlite.file, ...extra }))
      .body.id;
  const page = (id: string, change: object = {}) =>
    call<GridPage & { message?: string }>(API_PATHS.grid, { id, schema: 'main', table: 'orders', offset: 0, limit: 2, count: true, ...change });

  it('answers 409 for a Connection that is not connected', async () => {
    expect((await page(await create())).status).toBe(409);
  });

  it('answers the rows of a connected table, filtered and sorted', async () => {
    const id = await create();
    await call(API_PATHS.explorer, { id });
    const first = await page(id, { orderBy: 'id DESC' });
    expect(first.body.rows).toEqual([['3', 'c'], ['2', 'b']]);
    expect(first.body.total).toEqual({ count: 3, kind: 'exact' });
    expect((await page(id, { where: "item <> 'a'", offset: 1 })).body.rows).toEqual([['3', 'c']]);
  });

  it('answers the database error with 200, so that the grid keeps its rows', async () => {
    const id = await create();
    await call(API_PATHS.explorer, { id });
    const { status, body } = await page(id, { where: 'nope' });
    expect(status).toBe(200);
    expect(body.error).toMatch(/nope/);
  });

  it('refuses a page of more rows than the limit', async () => {
    const id = await create();
    await call(API_PATHS.explorer, { id });
    expect((await page(id, { limit: 100_000 })).status).toBe(400);
  });

  it('reads on a Read-only connection, which cannot be written through a WHERE', async () => {
    const id = await create({ readOnly: true });
    await call(API_PATHS.explorer, { id });
    expect((await page(id)).body.rows).toHaveLength(2);
    const attack = await page(id, { where: '1=1); DELETE FROM orders; --' });
    expect(attack.body.error).toBeDefined();
    const after = await page(id, { limit: 10 });
    expect(after.body.rows).toHaveLength(3);
  });

  describe('export', () => {
    const exportTo = (id: string, change: object) =>
      call<{ path: string; rows: number; message?: string }>(API_PATHS.export, {
        id,
        format: 'csv',
        source: { schema: 'main', table: 'orders', orderBy: 'id' },
        ...change,
      });

    it('writes every row of the table to the file asked for', async () => {
      const id = await create();
      await call(API_PATHS.explorer, { id });
      const path = join(root, 'out', 'orders.csv');
      const done = await exportTo(id, { path });
      expect(done.body).toEqual({ path, rows: 3 });
      expect(readFileSync(path, 'utf8')).toBe('id,item\r\n1,a\r\n2,b\r\n3,c\r\n');
    });

    it('does not replace a file that is there, nor leave one when the database refuses', async () => {
      const id = await create();
      await call(API_PATHS.explorer, { id });
      const path = join(root, 'there.csv');
      writeFileSync(path, 'mine');
      expect((await exportTo(id, { path })).status).toBe(409);
      expect(readFileSync(path, 'utf8')).toBe('mine');
      const bad = join(root, 'bad.csv');
      const refused = await exportTo(id, { path: bad, source: { schema: 'main', table: 'orders', where: 'nope' } });
      expect(refused.status).toBe(422);
      expect(refused.body.message).toMatch(/nope/);
      expect(existsSync(bad)).toBe(false);
    });

    it('needs an absolute path, a connected Connection, and a statement that only reads', async () => {
      const id = await create();
      expect((await exportTo(id, { path: 'relative.csv' })).status).toBe(409);
      await call(API_PATHS.explorer, { id });
      expect((await exportTo(id, { path: 'relative.csv' })).status).toBe(400);
      const write = await exportTo(id, { path: join(root, 'w.csv'), source: { sql: 'DELETE FROM orders' } });
      expect(write.status).toBe(422);
      expect(existsSync(join(root, 'w.csv'))).toBe(false);
    });
  });
});
