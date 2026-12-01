import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type ConsoleRunResult, type SavedConnection } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('Consoles', () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    await databases.query('sqlite', 'CREATE TABLE orders (id INTEGER)');
    await databases.query('sqlite', 'INSERT INTO orders VALUES (1), (2)');
  });
  afterAll(() => databases.drop());

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-consoles-'));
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
  const lite = (more: object = {}) => create({ engine: 'sqlite', file: databases.sqlite.file, ...more });
  const run = (id: string, console: string, sql: string, answers: object = {}) =>
    call<ConsoleRunResult & { message?: string }>(API_PATHS.consoleRun, 'POST', { id, console, sql, ...answers });
  const close = (console: string) => call(`${API_PATHS.consoles}?console=${console}`, 'DELETE');
  /** A temporary table is seen by the session that made it, and by no other. */
  const mark = (id: string, console: string) => run(id, console, 'CREATE TEMP TABLE mine (id INTEGER)');
  const marked = async (id: string, console: string) =>
    !('error' in (await run(id, console, 'SELECT * FROM mine')).body.outcome!);

  it('runs SQL on the Connection, with the time it took and the version of the server', async () => {
    const id = await lite();
    const { status, body } = await run(id, 'one', 'SELECT id FROM orders ORDER BY id');
    expect(status).toBe(200);
    expect(body.outcome).toEqual({
      columns: [{ name: 'id', numeric: true }],
      rows: [['1'], ['2']],
      ms: expect.any(Number),
    });
    expect(body.serverVersion).toMatch(/^3\.\d+/);
  });

  it("answers the database's message for a statement it refuses", async () => {
    const id = await lite();
    const { status, body } = await run(id, 'one', 'SELECT * FROM nowhere');
    expect(status).toBe(200);
    expect(body.outcome).toEqual({ error: 'no such table: nowhere', ms: expect.any(Number) });
  });

  it('rejects writes on a Read-only connection', async () => {
    const id = await lite({ readOnly: true });
    const { body } = await run(id, 'one', 'DELETE FROM orders');
    expect(body.outcome).toMatchObject({ error: expect.stringMatching(/read only/i) });
    expect(await databases.query('sqlite', 'SELECT id FROM orders')).toHaveLength(2);
  });

  it('gives each Console a session of its own, kept from run to run', async () => {
    const id = await lite();
    await mark(id, 'one');
    expect(await marked(id, 'one')).toBe(true);
    expect(await marked(id, 'two')).toBe(false);
  });

  it('closes the session with its Console', async () => {
    const id = await lite();
    await mark(id, 'one');
    await mark(id, 'two');
    expect((await close('one')).status).toBe(200);
    expect(await marked(id, 'one')).toBe(false);
    expect(await marked(id, 'two')).toBe(true);
    expect((await close('never')).status).toBe(200);
  });

  it('opens one session for runs that arrive together', async () => {
    const id = await lite();
    await Promise.all([mark(id, 'one'), run(id, 'one', 'SELECT 1')]);
    expect(await marked(id, 'one')).toBe(true);
  });

  it('opens a new session once the Connection leads elsewhere, but not for a new name', async () => {
    const id = await lite();
    await mark(id, 'one');
    const change = (more: object) =>
      call(`${API_PATHS.connections}/${id}`, 'PUT', {
        name: 'Shop',
        engine: 'sqlite',
        file: databases.sqlite.file,
        ...more,
      });
    await change({ name: 'Store' });
    expect(await marked(id, 'one')).toBe(true);
    await change({ readOnly: true });
    expect(await marked(id, 'one')).toBe(false);
    expect((await run(id, 'one', 'DELETE FROM orders')).body.outcome).toHaveProperty('error');
  });

  it('answers 404 for a Connection that was deleted', async () => {
    const id = await lite();
    await mark(id, 'one');
    await call(`${API_PATHS.connections}/${id}`, 'DELETE');
    const { status, body } = await run(id, 'one', 'SELECT 1');
    expect(status).toBe(404);
    expect(body.message).toMatch(/no such connection/);
  });

  it('asks for what it takes to connect, and says why it could not', async () => {
    const { host, port, user, database, password } = databases.mariadb;
    const id = await create({ engine: 'mariadb', host, port, user, database });
    const asked = (await run(id, 'one', 'SELECT 1')).body;
    expect(asked.passwordNeeded).toBeTruthy();
    expect(asked.outcome).toBeUndefined();
    const wrong = await run(id, 'one', 'SELECT 1', { password: 'not it' });
    expect(wrong.status).toBe(500);
    expect(wrong.body.message).toMatch(/Access denied/);
    expect((await run(id, 'one', 'SELECT 1 AS one', { password })).body.outcome).toMatchObject({ rows: [['1']] });
    // The session is there: nothing is asked again.
    expect((await run(id, 'one', 'SELECT 2 AS two')).body.outcome).toMatchObject({ rows: [['2']] });
  });

  it('opens a new session for one that the server ended', async () => {
    const { host, port, user, database, password } = databases.postgresql;
    const id = await create({ engine: 'postgresql', host, port, user, database, tlsMode: 'prefer' });
    const first = (await run(id, 'one', 'SELECT pg_backend_pid()', { password })).body.outcome as { rows: string[][] };
    await databases.query('postgresql', `SELECT pg_terminate_backend(${first.rows[0]![0]})`);
    await expect
      .poll(async () => (await run(id, 'one', 'SELECT 1 AS one', { password })).body.outcome)
      .toMatchObject({ rows: [['1']] });
  });

  it('refuses a request without a Console, a Connection or SQL', async () => {
    const id = await lite();
    for (const body of [{ id, sql: 'SELECT 1' }, { id, console: 'one' }, { console: 'one', sql: 'SELECT 1' }]) {
      expect((await call(API_PATHS.consoleRun, 'POST', body)).status).toBe(400);
    }
    expect((await call(API_PATHS.consoles, 'DELETE')).status).toBe(400);
  });

  it('takes more SQL than a megabyte', async () => {
    const id = await lite();
    const { status, body } = await run(id, 'one', `SELECT 1 AS one -- ${'x'.repeat(2_000_000)}`);
    expect(status).toBe(200);
    expect(body.outcome).toHaveProperty('rows');
  });
});
