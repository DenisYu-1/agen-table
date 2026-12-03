import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type GridChangesResult, type GridEditable, type SavedConnection } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('the grid changes routes', () => {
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
    root = mkdtempSync(join(tmpdir(), 'agentable-grid-changes-'));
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
  const connect = async (extra: object = {}) => {
    const id = await create(extra);
    await call(API_PATHS.explorer, { id });
    return id;
  };
  const where = { schema: 'main', table: 'orders' };

  it('answers 409 for a Connection that is not connected', async () => {
    const id = await create();
    expect((await call(API_PATHS.gridEdit, { id, ...where })).status).toBe(409);
    expect((await call(API_PATHS.gridChanges, { id, ...where, changes: [] })).status).toBe(409);
  });

  it('says by which key rows are identified, and applies changes only when asked to', async () => {
    const id = await connect();
    expect((await call<GridEditable>(API_PATHS.gridEdit, { id, ...where })).body).toEqual({ editable: true, key: ['id'] });
    const changes = [{ kind: 'update', key: { id: '1' }, original: { item: 'a' }, set: { item: 'z' } }];
    const preview = await call<GridChangesResult>(API_PATHS.gridChanges, { id, ...where, changes });
    expect(preview.body.applied).toBeUndefined();
    expect(preview.body.statements).toEqual([`UPDATE "main"."orders" SET "item" = 'z' WHERE "id" = '1' AND "item" = 'a';`]);
    const applied = await call<GridChangesResult>(API_PATHS.gridChanges, { id, ...where, changes, apply: true });
    expect(applied.body.applied).toBe(true);
    const again = await call<GridChangesResult>(API_PATHS.gridChanges, { id, ...where, changes, apply: true });
    expect(again.body.failure).toMatchObject({ kind: 'changed', change: 0 });
  });

  it('refuses to change rows on a Read-only connection, and says why', async () => {
    const id = await connect({ readOnly: true });
    expect((await call<GridEditable>(API_PATHS.gridEdit, { id, ...where })).body).toMatchObject({ editable: false });
    const result = await call<GridChangesResult>(API_PATHS.gridChanges, {
      id, ...where, apply: true, changes: [{ kind: 'delete', key: { id: '2' } }],
    });
    expect(result.body.failure?.kind).toBe('notEditable');
  });

  it('asks to confirm the writes of a Connection that confirms them, and applies what was agreed to', async () => {
    const id = await connect({ confirmWrites: 'always' });
    const changes = [{ kind: 'update', key: { id: '3' }, original: { item: 'c' }, set: { item: 'y' } }];
    const asked = await call<GridChangesResult>(API_PATHS.gridChanges, { id, ...where, changes, apply: true });
    expect(asked.body.applied).toBeUndefined();
    const { confirm } = asked.body;
    expect(confirm).toMatchObject({ connection: 'Shop', statements: [{ from: 0, to: asked.body.statements[0]!.length }] });
    // Not what was asked about: asked again.
    const other = [{ kind: 'update', key: { id: '3' }, original: { item: 'c' }, set: { item: 'q' } }];
    const again = await call<GridChangesResult>(API_PATHS.gridChanges, {
      id, ...where, changes: other, apply: true, confirmed: confirm!.approval,
    });
    expect(again.body.confirm).toBeDefined();
    const applied = await call<GridChangesResult>(API_PATHS.gridChanges, {
      id, ...where, changes, apply: true, confirmed: confirm!.approval,
    });
    expect(applied.body.applied).toBe(true);
  });

  it('applies without asking where the Connection does not confirm writes', async () => {
    const id = await connect({ confirmWrites: 'never' });
    const result = await call<GridChangesResult>(API_PATHS.gridChanges, {
      id, ...where, apply: true, changes: [{ kind: 'update', key: { id: '2' }, original: { item: 'b' }, set: { item: 'w' } }],
    });
    expect(result.body.applied).toBe(true);
  });

  it('refuses a body that is not changes', async () => {
    const id = await connect();
    expect((await call(API_PATHS.gridChanges, { id, ...where, changes: [{ kind: 'drop' }] })).status).toBe(400);
  });
});
