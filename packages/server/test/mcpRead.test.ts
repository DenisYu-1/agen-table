import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMcpServer, storeContext } from '../src/mcp/server.ts';
import { createHandler, memorySecrets, type Handler, type SecretStore } from '../src/index.ts';
import { aiActivityIn } from '../src/aiActivity.ts';
import { describeEveryEngine } from './contract.ts';

const store = { id: 'test', label: 'Test', projectFolder: '.test' };
/** Small, so that tests reach them. */
const LIMITS = { rows: 5, bytes: 4000, ms: 1500 };

describeEveryEngine((contract) => {
  const { engine } = contract;
  const sql = (statement: string) => contract.databases.query(engine, statement);
  const home = () =>
    engine === 'sqlite' ? 'main' : engine === 'postgresql' ? 'public' : contract.databases.name;

  let root: string;
  let dataDir: string;
  let secrets: SecretStore;
  let handler: Handler;
  let server: Server;
  let base: string;
  const closing: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-mcp-read-'));
    dataDir = join(root, 'data');
    secrets = memorySecrets();
    handler = createHandler({ token: 'secret', dataDir, homeDir: root, store, secrets });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await sql('DROP TABLE IF EXISTS sneaked');
    await sql('DROP TABLE IF EXISTS customers');
    await sql('CREATE TABLE customers (id INTEGER PRIMARY KEY, email VARCHAR(100) NOT NULL)');
    await sql(
      "INSERT INTO customers VALUES (1, 'ada@example.com'), (2, 'boris@example.com'), (3, 'chen@example.com'), " +
        "(4, 'dana@example.com'), (5, 'eve@example.com'), (6, 'fay@example.com'), (7, 'gus@example.com')",
    );
  });

  afterEach(async () => {
    for (const close of closing.splice(0)) await close();
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  const api = async (path: string, method: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as { id: string };
  };

  /** Saves a Connection to this Engine's database, with its password, and sets its AI access. */
  const saved = async (access?: string, change: Record<string, unknown> = {}) => {
    let body: Record<string, unknown>;
    if (engine === 'sqlite') body = { name: 'shop', engine, file: contract.databases.sqlite.file };
    else {
      const { host, port, user, database, password } = contract.databases[engine];
      body = { name: 'shop', engine, host, port, user, database, password, tlsMode: 'prefer' };
    }
    const { id } = await api(API_PATHS.connections, 'POST', { ...body, ...change });
    if (access) await api(API_PATHS.aiAccess, 'PUT', { id, access });
    return id;
  };

  /** An AI client of this install's MCP server. */
  const connect = async () => {
    const mcp = createMcpServer(storeContext({ dataDir, homeDir: root, store, secrets, limits: LIMITS }));
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverSide);
    await client.connect(clientSide);
    closing.push(async () => {
      await client.close();
      await mcp.close();
    });
    return client;
  };

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await (await connect()).callTool({ name, arguments: args });
    return result as { isError?: boolean; structuredContent?: unknown; content: { text: string }[] };
  };

  it('samples rows of a table on read-only and read-write', async () => {
    for (const access of ['read-only', 'read-write']) {
      const result = await call('sample_rows', { connection: await saved(access), table: 'customers', limit: 2 });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        schema: home(),
        table: 'customers',
        columns: ['id', 'email'],
        rows: [
          ['1', 'ada@example.com'],
          ['2', 'boris@example.com'],
        ],
        cut: 'Only the first 2 rows; there are more.',
      });
    }
  });

  it('runs a read query and says when rows were cut', async () => {
    const id = await saved('read-only');
    const some = await call('query', { connection: id, sql: 'SELECT id, email FROM customers WHERE id < 3 ORDER BY id' });
    expect(some.isError).toBeFalsy();
    expect(some.structuredContent).toEqual({
      columns: ['id', 'email'],
      rows: [
        ['1', 'ada@example.com'],
        ['2', 'boris@example.com'],
      ],
    });
    const all = await call('query', { connection: id, sql: 'SELECT id FROM customers ORDER BY id' });
    expect(all.structuredContent).toEqual({
      columns: ['id'],
      rows: [['1'], ['2'], ['3'], ['4'], ['5']],
      cut: 'Only the first 5 rows; there are more.',
    });
  });

  it('cuts a result at the size limit and says so', async () => {
    const pad = engine === 'sqlite' ? "printf('%.1500c', 'x')" : "repeat('x', 1500)";
    const result = await call('query', {
      connection: await saved('read-only'),
      sql: `SELECT id, ${pad} AS pad FROM customers ORDER BY id`,
    });
    expect(result.isError).toBeFalsy();
    const { rows, cut } = result.structuredContent as { rows: string[][]; cut: string };
    expect(rows.map(([id]) => id)).toEqual(['1', '2']);
    expect(rows[0]![1]).toHaveLength(1500);
    expect(cut).toBe('Only the first 2 rows: the result is limited to 4000 bytes.');
  });

  it('stops a statement at the time limit and says so', async () => {
    const slow = {
      mysql: 'SELECT SLEEP(10)',
      mariadb: 'SELECT SLEEP(10)',
      postgresql: 'SELECT pg_sleep(10)',
      sqlite: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c',
    }[engine];
    const started = Date.now();
    const result = await call('query', { connection: await saved('read-only'), sql: slow });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/took longer than 1.5 seconds and was stopped/);
    expect(Date.now() - started).toBeLessThan(9000);
  });

  it('explains a read query without running it', async () => {
    const result = await call('explain', {
      connection: await saved('read-only'),
      sql: 'SELECT email FROM customers WHERE id = 2',
    });
    expect(result.isError).toBeFalsy();
    const { plan } = result.structuredContent as { plan: { type: string; children: unknown[] }[] };
    expect(plan.length).toBeGreaterThan(0);
    expect(plan[0]).toMatchObject({ type: expect.any(String), children: expect.any(Array) });
  });

  it('refuses rows and queries on None, as if not there, and on Schema only', async () => {
    const calls = [
      ['sample_rows', { table: 'customers' }],
      ['query', { sql: 'SELECT 1' }],
      ['explain', { sql: 'SELECT 1' }],
    ] as const;
    const none = await saved('none');
    const schemaOnly = await saved('schema-only');
    for (const [name, args] of calls) {
      const refused = await call(name, { ...args, connection: none });
      expect(refused.isError, name).toBe(true);
      expect(refused.content[0]!.text).toBe(`There is no connection ${none}; list_connections lists those you may use`);
      const short = await call(name, { ...args, connection: schemaOnly });
      expect(short.isError, name).toBe(true);
      expect(short.content[0]!.text).toMatch(/has AI access schema-only, and this takes read-only or more/);
    }
  });

  it('refuses several statements and statements that are not reads, before they run', async () => {
    const id = await saved('read-write');
    for (const sql of [
      'SELECT 1; DELETE FROM customers',
      'DELETE FROM customers',
      'UPDATE customers SET email = id',
      'CREATE TABLE sneaked (id INTEGER)',
      'DROP TABLE customers',
      'WITH x AS (SELECT 1) DELETE FROM customers',
    ]) {
      for (const name of ['query', 'explain']) {
        const result = await call(name, { connection: id, sql });
        expect(result.isError, `${name}: ${sql}`).toBe(true);
        expect(result.content[0]!.text).toMatch(/Only a single statement that reads/);
      }
    }
    expect(Number((await sql('SELECT count(*) AS n FROM customers'))[0]!.n)).toBe(7);
  }, 30_000);

  it('runs reads in a read-only session, also on a read-write connection', async () => {
    const id = await saved('read-write');
    const context = storeContext({ dataDir, homeDir: root, store, secrets, limits: LIMITS });
    // Past the check, as if it had let it through: the Engine refuses it.
    await expect(context.session({ id }, (session) => session.run('CREATE TABLE sneaked (id INTEGER)'))).rejects.toThrow(
      /read.?only/i,
    );
    if (engine !== 'sqlite') {
      await sql(
        engine === 'postgresql'
          ? "CREATE OR REPLACE FUNCTION sneak() RETURNS int LANGUAGE sql AS 'DELETE FROM customers; SELECT 1'"
          : 'CREATE FUNCTION sneak() RETURNS INT DETERMINISTIC BEGIN DELETE FROM customers; RETURN 1; END',
      ).catch(() => {});
      const result = await call('query', { connection: id, sql: 'SELECT sneak()' });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/read.?only/i);
    }
    expect(Number((await sql('SELECT count(*) AS n FROM customers'))[0]!.n)).toBe(7);
  });

  it('records refusals for too little access and for statements that are not single reads as blocked', async () => {
    await call('query', { connection: await saved('schema-only'), sql: 'SELECT 1' });
    const id = await saved('read-only');
    await call('query', { connection: id, sql: 'SELECT 1; SELECT 2' });
    await call('explain', { connection: id, sql: 'DELETE FROM customers' });
    await call('query', { connection: id, sql: 'SELECT * FROM nowhere' });
    const activity = aiActivityIn(dataDir);
    closing.push(async () => activity.close());
    expect(activity.list().entries.map(({ tool, status }) => [tool, status])).toEqual([
      ['query', 'failed'],
      ['explain', 'blocked'],
      ['query', 'blocked'],
      ['query', 'blocked'],
    ]);
  });
});
