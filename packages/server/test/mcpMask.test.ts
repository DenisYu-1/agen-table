import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { API_PATHS, TOKEN_HEADER, type AiConnectionList } from '@agentable/shared';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMcpServer, storeContext } from '../src/mcp/server.ts';
import { createHandler, memorySecrets, type Handler, type SecretStore } from '../src/index.ts';
import { aiActivityIn } from '../src/aiActivity.ts';
import { MASKED } from '../src/mcp/masking.ts';
import { describeEveryEngine } from './contract.ts';

const store = { id: 'test', label: 'Test', projectFolder: '.test' };
/** Small, so that tests reach them. */
const LIMITS = { rows: 5, bytes: 4000, ms: 1500 };

describeEveryEngine((contract) => {
  const { engine } = contract;
  const sql = (statement: string) => contract.databases.query(engine, statement);

  let root: string;
  let dataDir: string;
  let secrets: SecretStore;
  let handler: Handler;
  let server: Server;
  let base: string;
  const closing: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-mcp-mask-'));
    dataDir = join(root, 'data');
    secrets = memorySecrets();
    handler = createHandler({ token: 'secret', dataDir, homeDir: root, store, secrets });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await sql('DROP TABLE IF EXISTS members');
    await sql(
      'CREATE TABLE members (id INTEGER PRIMARY KEY, email VARCHAR(100) NOT NULL, ' +
        'password_hash VARCHAR(100), api_token VARCHAR(100))',
    );
    await sql("INSERT INTO members VALUES (1, 'ada@example.com', 'h1', 't1'), (2, 'boris@example.com', 'h2', NULL)");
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
    expect(res.status, await res.clone().text()).toBe(200);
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

  const masking = { on: true, patterns: ['*password*', '*TOKEN*'] };

  /** A read-only Connection with masking on. */
  const masked = async () => {
    const id = await saved('read-only');
    await api(API_PATHS.aiMasking, 'PUT', { id, ...masking });
    return id;
  };

  it('keeps the switch and the patterns per Connection, off by default', async () => {
    const id = await saved('read-only');
    const other = await saved('read-only');
    const list = async () =>
      ((await (await fetch(`${base}${API_PATHS.aiAccess}`, { headers: { [TOKEN_HEADER]: 'secret' } })).json()) as AiConnectionList)
        .connections;
    expect((await list()).find((each) => each.id === id)?.masking).toBeUndefined();
    expect(await api(API_PATHS.aiMasking, 'PUT', { id, ...masking })).toMatchObject({ id, masking });
    expect((await list()).find((each) => each.id === id)?.masking).toEqual(masking);
    expect((await list()).find((each) => each.id === other)?.masking).toBeUndefined();
    for (const bad of [{ id, on: 'yes', patterns: [] }, { id, on: true, patterns: 'x' }, { id, on: true, patterns: [1] }]) {
      const res = await fetch(`${base}${API_PATHS.aiMasking}`, {
        method: 'PUT',
        headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
        body: JSON.stringify(bad),
      });
      expect(res.status).toBe(400);
    }
  });

  it('replaces masked values in sample_rows and query results, SELECT * included', async () => {
    const id = await masked();
    const rows = [
      ['1', 'ada@example.com', MASKED, MASKED],
      ['2', 'boris@example.com', MASKED, MASKED],
    ];
    const sample = await call('sample_rows', { connection: id, table: 'members' });
    expect(sample.structuredContent).toMatchObject({ columns: ['id', 'email', 'password_hash', 'api_token'], rows });
    const all = await call('query', { connection: id, sql: 'SELECT * FROM members ORDER BY id' });
    expect(all.structuredContent).toEqual({ columns: ['id', 'email', 'password_hash', 'api_token'], rows });
    const renamed = await call('query', { connection: id, sql: 'SELECT m.id, m.password_hash AS p FROM members m WHERE id = 1' });
    expect(renamed.structuredContent).toEqual({ columns: ['id', 'p'], rows: [['1', MASKED]] });
    expect(JSON.stringify([sample, all, renamed])).not.toMatch(/"h1"|"t1"/);
  });

  it('gives values as they are with masking off', async () => {
    const id = await saved('read-only');
    await api(API_PATHS.aiMasking, 'PUT', { id, ...masking, on: false });
    const all = await call('query', { connection: id, sql: 'SELECT password_hash FROM members WHERE id = 1' });
    expect(all.structuredContent).toEqual({ columns: ['password_hash'], rows: [['h1']] });
  });

  it('refuses other uses of a masked column, and records them as blocked', async () => {
    const id = await masked();
    const uses = [
      ['query', 'SELECT substr(password_hash, 1) FROM members'],
      ['query', "SELECT id FROM members WHERE password_hash = 'h1'"],
      ['query', 'SELECT id FROM members ORDER BY api_token'],
      ['query', 'SELECT a.id FROM members a JOIN members b ON b.password_hash = a.password_hash'],
      ['explain', "SELECT id FROM members WHERE password_hash = 'h1'"],
    ] as const;
    for (const [name, sql] of uses) {
      const result = await call(name, { connection: id, sql });
      expect(result.isError, sql).toBe(true);
      expect(result.content[0]!.text).toMatch(/masked column (password_hash|api_token)/);
    }
    const activity = aiActivityIn(dataDir);
    closing.push(async () => activity.close());
    expect(activity.list().entries.map(({ status }) => status)).toEqual(uses.map(() => 'blocked'));
  });

  it.runIf(engine === 'postgresql')('refuses a whole row of a table with masked columns', async () => {
    const id = await masked();
    await sql('DROP TABLE IF EXISTS plain_notes');
    await sql('CREATE TABLE plain_notes (id INTEGER PRIMARY KEY, body VARCHAR(100))');
    await sql("INSERT INTO plain_notes VALUES (1, 'hi')");
    for (const whole of [
      'SELECT row_to_json(m) FROM members m',
      'SELECT to_jsonb(m) FROM members AS m',
      'SELECT json_agg(m.*) FROM members m',
      'SELECT m FROM members m',
      'SELECT members::text FROM members',
      'SELECT row_to_json(t) FROM (SELECT * FROM members) t',
      'WITH t AS (SELECT * FROM members) SELECT row_to_json(t) FROM t',
    ]) {
      const result = await call('query', { connection: id, sql: whole });
      expect(result.isError, whole).toBe(true);
      expect(result.content[0]!.text).toMatch(/used as a whole row/);
      expect(JSON.stringify(result)).not.toMatch(/h1|t1/);
    }
    expect((await call('explain', { connection: id, sql: 'SELECT row_to_json(m) FROM members m' })).isError).toBe(true);
    // A table with no masked column: as it is.
    const plain = await call('query', { connection: id, sql: 'SELECT row_to_json(n)::text AS j FROM plain_notes n' });
    expect(plain.structuredContent).toEqual({ columns: ['j'], rows: [['{"id":1,"body":"hi"}']] });
    const all = await call('query', { connection: id, sql: 'SELECT m.* FROM members m WHERE id = 1' });
    expect(all.structuredContent).toEqual({ columns: ['id', 'email', 'password_hash', 'api_token'], rows: [['1', 'ada@example.com', MASKED, MASKED]] });
    await sql('DROP TABLE plain_notes');
  });

  it('lets a write name a masked column only as what it assigns to', async () => {
    const id = await saved('read-write');
    await api(API_PATHS.aiAccess, 'PUT', { id, askBeforeWrites: false });
    await api(API_PATHS.aiMasking, 'PUT', { id, ...masking });
    const execute = (statement: string) => call('execute', { connection: id, sql: statement });
    const returning = engine === 'mysql' ? [] : ["DELETE FROM members WHERE id = 2 RETURNING password_hash || ''"];
    const refused = [
      'UPDATE members SET email = password_hash WHERE id = 1',
      "UPDATE members SET email = 'x' WHERE password_hash = 'h1'",
      'INSERT INTO members (id, email) SELECT id + 10, password_hash FROM members',
      ...returning,
    ];
    for (const statement of refused) {
      const result = await execute(statement);
      expect(result.isError, statement).toBe(true);
      expect(result.content[0]!.text).toMatch(/masked column password_hash may only be assigned to/);
    }
    const star = await execute('INSERT INTO members SELECT id + 10, email, password_hash, api_token FROM members');
    expect(star.content[0]!.text).toMatch(/masked column password_hash/);
    const copied = await execute('INSERT INTO members SELECT * FROM members');
    expect(copied.content[0]!.text).toMatch(/members is used as a whole row/);
    expect(Number((await sql('SELECT count(*) AS n FROM members'))[0]!.n)).toBe(2);
    expect(await sql('SELECT email FROM members WHERE id = 1')).toEqual([{ email: 'ada@example.com' }]);
    for (const allowed of [
      "UPDATE members SET password_hash = 'new' WHERE id = 1",
      "INSERT INTO members (id, email, password_hash) VALUES (3, 'c@example.com', 'h3')",
    ]) {
      const result = await execute(allowed);
      expect(result.isError, allowed).toBeFalsy();
    }
    const activity = aiActivityIn(dataDir);
    closing.push(async () => activity.close());
    expect(activity.list().entries.filter(({ status }) => status === 'blocked')).toHaveLength(refused.length + 2);
  });

  it('lists masked columns in describe_table and marks them', async () => {
    const result = await call('describe_table', { connection: await masked(), table: 'members' });
    const { columns } = result.structuredContent as { columns: { name: string; masked?: true }[] };
    expect(columns.map(({ name, masked }) => [name, masked])).toEqual([
      ['id', undefined],
      ['email', undefined],
      ['password_hash', true],
      ['api_token', true],
    ]);
  });
});
