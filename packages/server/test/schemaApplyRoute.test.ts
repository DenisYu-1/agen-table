import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type SavedConnection, type SchemaApplyResult } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

/** The route, on SQLite (it can run these statements as they are): Confirm writes and what is introspected. */
describe('the schema apply route', () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    await databases.query('sqlite', 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)');
  });
  afterAll(() => databases.drop());
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-schema-apply-'));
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
  const connect = async (extra: object = {}) => {
    const { body } = await call<SavedConnection>(API_PATHS.connections, {
      name: 'Shop',
      engine: 'sqlite',
      file: databases.sqlite.file,
      ...extra,
    });
    await call(API_PATHS.explorer, { id: body.id });
    return body.id;
  };
  const where = { schema: 'main', table: 'items' };

  it('answers 409 for a Connection that is not connected', async () => {
    const { body } = await call<SavedConnection>(API_PATHS.connections, { name: 'Shop', engine: 'sqlite', file: databases.sqlite.file });
    const statements = ['ALTER TABLE "main"."items" ADD COLUMN "a" TEXT;'];
    expect((await call(API_PATHS.schemaApply, { id: body.id, ...where, statements })).status).toBe(409);
  });

  it('asks to confirm, runs what was agreed to, and shows the new structure at once', async () => {
    const id = await connect({ confirmWrites: 'always' });
    const columns = async () => {
      const res = await fetch(`${origin}${API_PATHS.explorerTable}?id=${id}&schema=main&table=items`, {
        headers: { [TOKEN_HEADER]: 'secret' },
      });
      return ((await res.json()) as { columns: { name: string }[] }).columns.map(({ name }) => name);
    };
    const statements = ['ALTER TABLE "main"."items" ADD COLUMN "tag" TEXT;'];
    expect(await columns()).toEqual(['id', 'name']);
    const asked = await call<SchemaApplyResult>(API_PATHS.schemaApply, { id, ...where, statements });
    expect(asked.body.applied).toBeUndefined();
    expect(asked.body.confirm).toMatchObject({ connection: 'Shop', statements: [{ from: 0, to: statements[0]!.length }] });
    // Not what was asked about: asked again.
    const other = await call<SchemaApplyResult>(API_PATHS.schemaApply, {
      id,
      ...where,
      statements: ['ALTER TABLE "main"."items" ADD COLUMN "z" TEXT;'],
      confirmed: asked.body.confirm!.approval,
    });
    expect(other.body.confirm).toBeDefined();
    const done = await call<SchemaApplyResult>(API_PATHS.schemaApply, {
      id,
      ...where,
      statements,
      confirmed: asked.body.confirm!.approval,
    });
    expect(done.body).toEqual({ applied: true });
    expect(await columns()).toEqual(['id', 'name', 'tag']);
  });

  it('applies without asking where the Connection does not confirm writes', async () => {
    const id = await connect({ confirmWrites: 'never' });
    const done = await call<SchemaApplyResult>(API_PATHS.schemaApply, {
      id,
      ...where,
      statements: ['ALTER TABLE "main"."items" ADD COLUMN "free" TEXT;'],
    });
    expect(done.body).toEqual({ applied: true });
  });

  it('refuses statements that lose data until the request says the user agreed', async () => {
    const id = await connect({ confirmWrites: 'never' });
    const drop = ['ALTER TABLE "main"."items" ADD COLUMN "gone" TEXT;', 'ALTER TABLE "main"."items" DROP COLUMN "gone";'];
    const refused = await call<SchemaApplyResult>(API_PATHS.schemaApply, { id, ...where, statements: drop });
    expect(refused.body.applied).toBeUndefined();
    expect(refused.body.failure?.message).toMatch(/lose data/);
    // The client says it knows of a loss the SQL does not show (a narrower type).
    const add = ['ALTER TABLE "main"."items" ADD COLUMN "narrow" TEXT;'];
    const flagged = await call<SchemaApplyResult>(API_PATHS.schemaApply, { id, ...where, statements: add, losesData: true });
    expect(flagged.body.failure?.message).toMatch(/lose data/);
    const agreed = await call<SchemaApplyResult>(API_PATHS.schemaApply, { id, ...where, statements: add, losesData: true, confirmedLoss: true });
    expect(agreed.body).toEqual({ applied: true });
    const dropped = await call<SchemaApplyResult>(API_PATHS.schemaApply, { id, ...where, statements: drop, confirmedLoss: true });
    expect(dropped.body).toEqual({ applied: true });
  });

  it('refuses a body that is not statements', async () => {
    const id = await connect();
    expect((await call(API_PATHS.schemaApply, { id, ...where, statements: { not: 'a list' } })).status).toBe(400);
  });
});
