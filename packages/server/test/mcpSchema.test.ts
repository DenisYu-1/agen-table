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
import { describeEveryEngine } from './contract.ts';

const store = { id: 'test', label: 'Test', projectFolder: '.test' };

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
    root = mkdtempSync(join(tmpdir(), 'agentable-mcp-schema-'));
    dataDir = join(root, 'data');
    secrets = memorySecrets();
    handler = createHandler({ token: 'secret', dataDir, homeDir: root, store, secrets });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await sql('DROP TABLE IF EXISTS order_items');
    await sql('DROP TABLE IF EXISTS orders');
    await sql('DROP TABLE IF EXISTS customers');
    await sql('CREATE TABLE customers (id INTEGER PRIMARY KEY, email VARCHAR(100) NOT NULL, UNIQUE (email))');
    await sql(
      'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, note VARCHAR(50), ' +
        'CONSTRAINT orders_customer FOREIGN KEY (customer_id) REFERENCES customers (id))',
    );
    await sql('CREATE INDEX orders_note ON orders (note)');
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
    const mcp = createMcpServer(storeContext({ dataDir, homeDir: root, store, secrets }));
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

  for (const access of ['schema-only', 'read-only', 'read-write']) {
    it(`lists the tables of the default schema on ${access}`, async () => {
      const id = await saved(access);
      const result = await call('list_tables', { connection: id });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({ schema: home(), tables: ['customers', 'orders'] });
    });
  }

  it('describes a table: its columns and their types, its keys, indexes and foreign keys', async () => {
    const result = await call('describe_table', { connection: await saved('schema-only'), table: 'orders' });
    expect(result.isError).toBeFalsy();
    const { columns, ...rest } = result.structuredContent as { columns: { name: string; type: string }[] };
    expect(columns.map(({ name, type, ...column }) => ({ name, type: type.toLowerCase(), ...column }))).toEqual([
      { name: 'id', type: expect.stringMatching(/^int/), nullable: false },
      { name: 'customer_id', type: expect.stringMatching(/^int/), nullable: false },
      { name: 'note', type: expect.stringMatching(/^(varchar|character varying)\(50\)$/), nullable: true },
    ]);
    expect(rest).toMatchObject({
      schema: home(),
      table: 'orders',
      keys: [{ primary: true, columns: ['id'] }],
      foreignKeys: [
        {
          columns: ['customer_id'],
          references: { schema: home(), table: 'customers', columns: ['id'] },
        },
      ],
    });
    // MySQL and MariaDB add one of their own for the foreign key.
    expect((rest as { indexes: unknown[] }).indexes).toContainEqual(
      expect.objectContaining({ name: 'orders_note', columns: ['note'] }),
    );
  });

  it('refuses a Connection with AI access None as if it were not there', async () => {
    const id = await saved('none');
    for (const [name, args] of [
      ['list_tables', {}],
      ['describe_table', { table: 'orders' }],
    ] as const) {
      const refused = await call(name, { ...args, connection: id });
      const unknown = await call(name, { ...args, connection: 'gone' });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toBe(unknown.content[0]!.text.replace('gone', id));
    }
  });

  it('says when a table is not there', async () => {
    const result = await call('describe_table', { connection: await saved(), table: 'nope' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/no table nope/);
  });

  if (engine !== 'sqlite') {
    it('says the user has to connect first when no password is saved', async () => {
      const id = await saved(undefined, { password: undefined });
      const result = await call('list_tables', { connection: id });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/needs the user first.*Connect to it once in Agentable/s);
    });
  }
});
