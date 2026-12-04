import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
import { MASKED } from '../src/mcp/masking.ts';
import { describeEveryEngine } from './contract.ts';

const store = { id: 'test', label: 'Test', projectFolder: '.test' };
const LIMITS = { rows: 5, bytes: 4000, ms: 1500 };

type Result = { isError?: boolean; structuredContent?: unknown; content: { text: string }[] };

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
    root = mkdtempSync(join(tmpdir(), 'agentable-mcp-saved-'));
    dataDir = join(root, 'data');
    secrets = memorySecrets();
    handler = createHandler({ token: 'secret', dataDir, homeDir: root, store, secrets });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await sql('DROP TABLE IF EXISTS customers');
    await sql('CREATE TABLE customers (id INTEGER PRIMARY KEY, email VARCHAR(100) NOT NULL, password VARCHAR(100))');
    await sql("INSERT INTO customers VALUES (1, 'ada@example.com', 'x1'), (2, 'boris@example.com', 'x2')");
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
    return (await res.json()) as { id: string; path: string };
  };

  /** Saves a Connection to this Engine's database, with its password, and sets its AI settings. */
  const saved = async (ai: Record<string, unknown> = {}) => {
    let body: Record<string, unknown>;
    if (engine === 'sqlite') body = { name: 'shop', engine, file: contract.databases.sqlite.file };
    else {
      const { host, port, user, database, password } = contract.databases[engine];
      body = { name: 'shop', engine, host, port, user, database, password, tlsMode: 'prefer' };
    }
    const { id } = await api(API_PATHS.connections, 'POST', body);
    if (Object.keys(ai).length > 0) await api(API_PATHS.aiAccess, 'PUT', { id, ...ai });
    return id;
  };

  const saveQuery = (name: string, text: string, project?: string) =>
    api(API_PATHS.savedQueries, 'POST', { name, text, ...(project !== undefined && { project }) });

  /** The user, as the approval dialog asks them: each answer in turn. */
  const user = (...answers: Approval[]) => {
    const asked: ApprovalRequest[] = [];
    const approve = (request: ApprovalRequest) => {
      asked.push(request);
      return Promise.resolve(answers.shift() ?? 'deny');
    };
    return { asked, approve };
  };

  /** One MCP process of this install, answering `tool(name, args)`. */
  const mcpProcess = async (approve = user().approve) => {
    const mcp = createMcpServer(storeContext({ dataDir, homeDir: root, store, secrets, limits: LIMITS, approve }));
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverSide);
    await client.connect(clientSide);
    closing.push(async () => {
      await client.close();
      await mcp.close();
    });
    return async (name: string, args: Record<string, unknown> = {}) =>
      (await client.callTool({ name, arguments: args })) as Result;
  };

  const statuses = () => {
    const activity = aiActivityIn(dataDir);
    closing.push(async () => activity.close());
    return activity.list().entries.map(({ tool, status }) => [tool, status]);
  };

  it("lists the user's own Saved queries and each opened Project's", async () => {
    const project = join(root, 'shop');
    mkdirSync(project);
    await api(API_PATHS.projects, 'POST', { path: project });
    await saveQuery('emails', 'SELECT email\nFROM customers');
    await saveQuery('shared', 'SELECT 1', project);
    const tool = await mcpProcess();
    const result = await tool('list_saved_queries');
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      queries: [
        { name: 'emails', sql: 'SELECT email FROM customers' },
        { name: 'shared', project, sql: 'SELECT 1' },
      ],
    });
  });

  it('runs a Saved query that reads as query does: masked, within the limits, and never asking', async () => {
    const id = await saved({ access: 'read-only' });
    await api(API_PATHS.aiMasking, 'PUT', { id, on: true, patterns: ['*password*'] });
    await saveQuery('logins', 'SELECT id, password FROM customers ORDER BY id');
    const { asked, approve } = user('once');
    const tool = await mcpProcess(approve);
    const result = await tool('run_saved_query', { name: 'logins', connection: id, limit: 1 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      columns: ['id', 'password'],
      rows: [['1', MASKED]],
      cut: 'Only the first 1 rows; there are more.',
    });
    expect(asked).toEqual([]);
  });

  it("runs a Project's Saved query that writes as execute does, once the user allows it", async () => {
    const project = join(root, 'shop');
    mkdirSync(project);
    await api(API_PATHS.projects, 'POST', { path: project });
    const insert = "INSERT INTO customers VALUES (3, 'cleo@example.com', 'x3')";
    await saveQuery('add cleo', insert, project);
    const id = await saved();
    const { asked, approve } = user('once', 'deny');
    const tool = await mcpProcess(approve);
    const args = { name: 'add cleo', queryProject: project, connection: id };
    const result = await tool('run_saved_query', args);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ affected: 1 });
    expect(asked).toEqual([
      {
        client: 'test-client',
        connection: expect.objectContaining({ id, name: 'shop', engine }),
        action: 'Run the saved query add cleo',
        details: insert,
      },
    ]);
    const denied = await tool('run_saved_query', args);
    expect(denied.content[0]!.text).toMatch(/The user denied it/);
    expect(await count()).toBe(3);
  });

  it('refuses what query and execute refuse, and a Saved query that is not there', async () => {
    await saveQuery('emails', 'SELECT email FROM customers');
    await saveQuery('passwords', "SELECT id FROM customers WHERE password = 'x1'");
    await saveQuery('wipe', 'DELETE FROM customers');
    await saveQuery('two', 'DELETE FROM customers; DELETE FROM customers');
    const schemaOnly = await saved({ access: 'schema-only' });
    const readOnly = await saved({ access: 'read-only' });
    const readWrite = await saved({ access: 'read-write' });
    await api(API_PATHS.aiMasking, 'PUT', { id: readOnly, on: true, patterns: ['*password*'] });
    const { asked, approve } = user('once', 'once');
    const tool = await mcpProcess(approve);
    const text = async (name: string, connection: string) => {
      const result = await tool('run_saved_query', { name, connection });
      expect(result.isError).toBe(true);
      return result.content[0]!.text;
    };
    expect(await text('emails', schemaOnly)).toMatch('has AI access schema-only, and this takes read-only');
    expect(await text('passwords', readOnly)).toMatch('The masked column password');
    expect(await text('wipe', readOnly)).toMatch('has AI access read-only, and this takes read-write');
    expect(await text('two', readWrite)).toMatch('One statement at a time');
    expect(await text('nothing', readWrite)).toBe('There is no saved query nothing; list_saved_queries lists them');
    expect(asked).toEqual([]);
    expect(await count()).toBe(2);
    expect(statuses().filter(([tool]) => tool === 'run_saved_query')).toEqual([
      ['run_saved_query', 'failed'],
      ['run_saved_query', 'blocked'],
      ['run_saved_query', 'blocked'],
      ['run_saved_query', 'blocked'],
      ['run_saved_query', 'blocked'],
    ]);
  });
});
