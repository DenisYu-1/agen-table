import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMcpServer, storeContext, type Approval, type ApprovalRequest } from '../src/mcp/server.ts';
import { createHandler, memorySecrets, type Handler, type SecretStore } from '../src/index.ts';
import { aiActivityIn } from '../src/aiActivity.ts';
import { describeEveryEngine } from './contract.ts';

const store = { id: 'test', label: 'Test', projectFolder: '.test' };
const LIMITS = { rows: 5, bytes: 4000, ms: 1500 };

describeEveryEngine((contract) => {
  const { engine } = contract;
  const sql = (statement: string) => contract.databases.query(engine, statement);
  const count = async () => Number((await sql('SELECT count(*) AS n FROM customers'))[0]!.n);

  let root: string;
  let dataDir: string;
  let secrets: SecretStore;
  let handler: Handler;
  let server: Server;
  let base: string;
  const closing: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-mcp-write-'));
    dataDir = join(root, 'data');
    secrets = memorySecrets();
    handler = createHandler({ token: 'secret', dataDir, homeDir: root, store, secrets });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await sql('DROP TABLE IF EXISTS customers');
    await sql('CREATE TABLE customers (id INTEGER PRIMARY KEY, email VARCHAR(100) NOT NULL)');
    await sql("INSERT INTO customers VALUES (1, 'ada@example.com'), (2, 'boris@example.com')");
  });

  afterEach(async () => {
    for (const close of closing.splice(0)) await close();
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  const api = async (path: string, method: string, body: unknown, status = 200) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(status);
    return (await res.json()) as { id: string };
  };

  /** Saves a Connection to this Engine's database, with its password, and sets its AI settings. */
  const saved = async (ai: Record<string, unknown> = {}, change: Record<string, unknown> = {}) => {
    let body: Record<string, unknown>;
    if (engine === 'sqlite') body = { name: 'shop', engine, file: contract.databases.sqlite.file };
    else {
      const { host, port, user, database, password } = contract.databases[engine];
      body = { name: 'shop', engine, host, port, user, database, password, tlsMode: 'prefer' };
    }
    const { id } = await api(API_PATHS.connections, 'POST', { ...body, ...change });
    if (Object.keys(ai).length > 0) await api(API_PATHS.aiAccess, 'PUT', { id, ...ai });
    return id;
  };

  /** The user, as the approval dialog asks them: each answer in turn, or none at all. */
  const user = (...answers: (Approval | 'silent')[]) => {
    const asked: ApprovalRequest[] = [];
    const signals: AbortSignal[] = [];
    const approve = (request: ApprovalRequest, signal: AbortSignal) => {
      asked.push(request);
      signals.push(signal);
      const answer = answers.shift() ?? 'deny';
      return answer === 'silent' ? new Promise<Approval>(() => {}) : Promise.resolve(answer);
    };
    return { asked, signals, approve };
  };

  /** One MCP process of this install: what is allowed for its session ends with it. */
  const mcpProcess = async (approve: ReturnType<typeof user>['approve'], approvalMs = 5000) => {
    const mcp = createMcpServer(
      storeContext({ dataDir, homeDir: root, store, secrets, limits: LIMITS, approve, approvalMs }),
    );
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverSide);
    await client.connect(clientSide);
    closing.push(async () => {
      await client.close();
      await mcp.close();
    });
    return async (args: Record<string, unknown>) =>
      (await client.callTool({ name: 'execute', arguments: args })) as {
        isError?: boolean;
        structuredContent?: unknown;
        content: { text: string }[];
      };
  };

  const statuses = () => {
    const activity = aiActivityIn(dataDir);
    closing.push(async () => activity.close());
    return activity.list().entries.map(({ tool, status }) => [tool, status]);
  };

  const insert = (id: number) => `INSERT INTO customers VALUES (${id}, 'new${id}@example.com')`;

  it('runs a write the user allows once, after showing them the AI client, Connection and SQL', async () => {
    const id = await saved();
    const { asked, approve } = user('once');
    const execute = await mcpProcess(approve);
    const result = await execute({ connection: id, sql: insert(3) });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ affected: 1 });
    expect(await count()).toBe(3);
    expect(asked).toEqual([
      {
        client: 'test-client',
        connection: expect.objectContaining({ id, name: 'shop', engine, tier: 'local' }),
        action: 'Run this SQL',
        details: insert(3),
      },
    ]);
  });

  it('writes nothing when the user denies, or does not answer in time, and records both as denied', async () => {
    const id = await saved();
    const { signals, approve } = user('deny', 'silent');
    const execute = await mcpProcess(approve, 300);
    const denied = await execute({ connection: id, sql: insert(3) });
    expect(denied.isError).toBe(true);
    expect(denied.content[0]!.text).toMatch(/The user denied it/);
    const late = await execute({ connection: id, sql: insert(4) });
    expect(late.isError).toBe(true);
    expect(late.content[0]!.text).toMatch(/did not answer within 0.3 seconds/);
    // The dialog is closed.
    expect(signals[1]!.aborted).toBe(true);
    expect(await count()).toBe(2);
    expect(statuses()).toEqual([
      ['execute', 'denied'],
      ['execute', 'denied'],
    ]);
  });

  it('asks no more for a Connection allowed for this session, until the MCP process ends', async () => {
    const id = await saved();
    const other = await saved();
    const first = user('session', 'once');
    const execute = await mcpProcess(first.approve);
    expect((await execute({ connection: id, sql: insert(3) })).isError).toBeFalsy();
    expect((await execute({ connection: id, sql: insert(4) })).isError).toBeFalsy();
    expect((await execute({ connection: other, sql: insert(5) })).isError).toBeFalsy();
    expect(first.asked.map((request) => request.connection.id)).toEqual([id, other]);

    const next = user('deny');
    const again = await mcpProcess(next.approve);
    expect((await again({ connection: id, sql: insert(6) })).isError).toBe(true);
    expect(next.asked).toHaveLength(1);
    expect(await count()).toBe(5);
  });

  it('runs a write without asking when the Connection asks before writes no more', async () => {
    const id = await saved({ askBeforeWrites: false });
    const { asked, approve } = user();
    const execute = await mcpProcess(approve);
    const result = await execute({ connection: id, sql: 'UPDATE customers SET email = id' });
    expect(result.structuredContent).toEqual({ affected: 2 });
    expect(asked).toEqual([]);
  });

  it('refuses writes below Read-write and on a Read-only connection, without asking', async () => {
    const { asked, approve } = user('once', 'once', 'once');
    const execute = await mcpProcess(approve);
    const none = await saved({ access: 'none' });
    expect((await execute({ connection: none, sql: insert(3) })).content[0]!.text).toBe(
      `There is no connection ${none}; list_connections lists those you may use`,
    );
    for (const access of ['schema-only', 'read-only']) {
      const result = await execute({ connection: await saved({ access }), sql: insert(3) });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(`has AI access ${access}, and this takes read-write`);
    }
    const readOnly = await saved({ access: 'read-write' }, { readOnly: true });
    const result = await execute({ connection: readOnly, sql: insert(3) });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/is a Read-only connection/);
    expect(asked).toEqual([]);
    expect(await count()).toBe(2);
    expect(statuses()).toEqual([
      ['execute', 'blocked'],
      ['execute', 'blocked'],
      ['execute', 'blocked'],
      ['execute', 'failed'],
    ]);
  });

  it('refuses several statements at once, before asking', async () => {
    const { asked, approve } = user('once');
    const execute = await mcpProcess(approve);
    const result = await execute({ connection: await saved(), sql: `${insert(3)}; ${insert(4)}` });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/One statement at a time/);
    expect(asked).toEqual([]);
    expect(await count()).toBe(2);
  });

  it('writes in a session the Read-only connection still guards, past every check', async () => {
    const id = await saved({ access: 'read-write' }, { readOnly: true });
    const context = storeContext({ dataDir, homeDir: root, store, secrets, limits: LIMITS });
    await expect(
      context.session({ id }, (session) => session.run(insert(3)), { writable: true }),
    ).rejects.toThrow(/read.?only/i);
    expect(await count()).toBe(2);
  });

  it('asks before writes on production, whatever was asked of Settings', async () => {
    const id = await saved({ access: 'read-write' }, { tier: 'production', readOnly: false });
    await api(API_PATHS.aiAccess, 'PUT', { id, askBeforeWrites: false }, 400);
    const { asked, approve } = user('once');
    const execute = await mcpProcess(approve);
    expect((await execute({ connection: id, sql: insert(3) })).isError).toBeFalsy();
    expect(asked).toHaveLength(1);
  });
});
