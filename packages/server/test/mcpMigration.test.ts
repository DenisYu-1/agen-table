import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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
  // A SQLite file named by a Project is allowed by the user first; the generators are the same for every Engine.
  const test = it.skipIf(engine === 'sqlite');
  const sql = (statement: string) => contract.databases.query(engine, statement);
  const columns = async () =>
    (await sql("SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'customers'")).map(
      (row) => String(row.name ?? row.NAME),
    );

  let root: string;
  let project: string;
  let dataDir: string;
  let secrets: SecretStore;
  let handler: Handler;
  let server: Server;
  let base: string;
  const closing: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-mcp-migration-'));
    project = join(root, 'shop');
    mkdirSync(project);
    dataDir = join(root, 'data');
    secrets = memorySecrets();
    handler = createHandler({ token: 'secret', dataDir, homeDir: root, store, secrets });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await api(API_PATHS.projects, 'POST', { path: project });
    await sql('DROP TABLE IF EXISTS customers');
    await sql('CREATE TABLE customers (id INTEGER PRIMARY KEY, email VARCHAR(100) NOT NULL)');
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

  /** Saves a Connection of the Project to this Engine's database, with its password, and sets its AI settings. */
  const saved = async (ai: Record<string, unknown> = {}, where: { project?: string } = { project }) => {
    if (engine === 'sqlite') throw new Error('Not on SQLite');
    const { host, port, user, database, password } = contract.databases[engine];
    const body = { name: 'shop', engine, host, port, user, database, password, tlsMode: 'prefer', ...where };
    const { id } = await api(API_PATHS.connections, 'POST', body);
    if (Object.keys(ai).length > 0) await api(API_PATHS.aiAccess, 'PUT', { id, ...where, ...ai });
    return id;
  };

  /** The user, as the approval dialog asks them: each answer in turn. */
  const user = (...answers: Approval[]) => {
    const asked: ApprovalRequest[] = [];
    const approve = (request: ApprovalRequest) => {
      asked.push(request);
      return Promise.resolve(answers.shift() ?? 'deny');
    };
    return { asked, approve };
  };

  const mcpProcess = async (approve: ReturnType<typeof user>['approve']) => {
    const mcp = createMcpServer(storeContext({ dataDir, homeDir: root, store, secrets, limits: LIMITS, approve }));
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverSide);
    await client.connect(clientSide);
    closing.push(async () => {
      await client.close();
      await mcp.close();
    });
    return async (args: Record<string, unknown>) =>
      (await client.callTool({ name: 'propose_migration', arguments: args })) as {
        isError?: boolean;
        structuredContent?: { file: string; format: string; statements: string[] };
        content: { text: string }[];
      };
  };

  const activity = () => {
    const log = aiActivityIn(dataDir);
    closing.push(async () => log.close());
    return log.list().entries.map(({ tool, status, result, arguments: args }) => ({ tool, status, result, args: JSON.parse(args) as unknown }));
  };

  const addTag = { kind: 'add', column: { name: 'tag', type: 'VARCHAR(20)', nullable: true } };
  const filesIn = (folder: string) => (existsSync(join(project, folder)) ? readdirSync(join(project, folder)) : []);

  test('writes the Migration in the Project once the user allows it, after showing it to them, and never runs it', async () => {
    const id = await saved();
    const { asked, approve } = user('once');
    const propose = await mcpProcess(approve);
    const result = await propose({ connection: id, project, table: 'customers', columns: [addTag] });
    expect(result.isError).toBeFalsy();
    const { file, format, statements } = result.structuredContent!;
    expect(format).toBe('sql');
    expect(file).toMatch(/^migrations\/\d{14}_alter_customers\.sql$/);
    expect(statements).toEqual([expect.stringMatching(/ADD COLUMN .tag. VARCHAR\(20\) NULL;$/)]);
    expect(readFileSync(join(project, file), 'utf8')).toBe(`${statements[0]}\n`);
    expect(asked).toEqual([
      {
        client: 'test-client',
        connection: expect.objectContaining({ id, project, engine }),
        action: 'Write this Migration',
        details: `${file}\n\n${statements[0]}\n`,
        onlyOnce: true,
      },
    ]);
    expect(await columns()).not.toContain('tag');
    expect(activity()).toEqual([
      {
        tool: 'propose_migration',
        status: 'ok',
        result: `Wrote ${file}`,
        args: expect.objectContaining({ table: 'customers', columns: [addTag] }),
      },
    ]);
  });

  test('writes nothing when the user denies it, and records it as denied', async () => {
    const id = await saved();
    const propose = await mcpProcess(user('deny').approve);
    const result = await propose({ connection: id, project, table: 'customers', columns: [addTag] });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/The user denied it/);
    expect(filesIn('migrations')).toEqual([]);
    expect(activity().map(({ status }) => status)).toEqual(['denied']);
  });

  test("asks even on a Connection that no longer asks before writes: a Migration is the Project's", async () => {
    const id = await saved({ askBeforeWrites: false });
    const { asked, approve } = user('deny');
    const propose = await mcpProcess(approve);
    expect((await propose({ connection: id, project, table: 'customers', columns: [addTag] })).isError).toBe(true);
    expect(asked).toHaveLength(1);
    expect(filesIn('migrations')).toEqual([]);
  });

  test('shows every Migration before it is written: it can be allowed once only, never for the session', async () => {
    const id = await saved();
    // An answer of `session` all the same counts once.
    const { asked, approve } = user('session', 'deny');
    const propose = await mcpProcess(approve);
    expect((await propose({ connection: id, project, table: 'customers', columns: [addTag] })).isError).toBeFalsy();
    const drop = await propose({ connection: id, project, table: 'customers', columns: [{ kind: 'drop', name: 'email' }] });
    expect(drop.isError).toBe(true);
    expect(drop.content[0]!.text).toMatch(/The user denied it/);
    expect(asked.map(({ onlyOnce }) => onlyOnce)).toEqual([true, true]);
    expect(filesIn('migrations')).toHaveLength(1);
  });

  test('is refused below Read-write AI access, without asking', async () => {
    const { asked, approve } = user('once', 'once');
    const propose = await mcpProcess(approve);
    for (const access of ['schema-only', 'read-only']) {
      const result = await propose({ connection: await saved({ access }), project, table: 'customers', columns: [addTag] });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(`has AI access ${access}, and this takes read-write`);
    }
    expect(asked).toEqual([]);
    expect(filesIn('migrations')).toEqual([]);
    expect(activity().map(({ status }) => status)).toEqual(['blocked', 'blocked']);
  });

  test("uses the generator the Project's last Migration was made with, its folder and pattern", async () => {
    const id = await saved();
    const made = await api(API_PATHS.schemaFile, 'POST', {
      project,
      table: 'orders',
      statements: ['SELECT 1;'],
      format: 'laravel',
      folder: 'database/migrations',
      pattern: '{sequence:3}_{name}.php',
      change: { engine, schema: 's', table: 'orders', columns: [], indexes: [], before: { columns: [], indexes: [] } },
      create: true,
    });
    expect(made).toMatchObject({ created: true });
    const propose = await mcpProcess(user('once').approve);
    const result = await propose({
      connection: id,
      project,
      table: 'customers',
      columns: [{ kind: 'drop', name: 'email' }],
    });
    expect(result.structuredContent).toMatchObject({ format: 'laravel', file: 'database/migrations/002_alter_customers.php' });
    const text = readFileSync(join(project, 'database/migrations/002_alter_customers.php'), 'utf8');
    expect(text).toMatch(/DB::unprepared\('ALTER TABLE .* DROP COLUMN .email.;'\);/);
    // The down step adds the column back from the table as it was read.
    expect(text).toMatch(/LOSSY: Column "email" is added again empty/);
    expect(text).toMatch(/ADD COLUMN .email. (varchar|character varying)\(100\) NOT NULL/i);
  });

  test('needs a Connection of a Project, and a column that is there', async () => {
    const propose = await mcpProcess(user('once', 'once').approve);
    const personal = await saved({}, {});
    const result = await propose({ connection: personal, table: 'customers', columns: [addTag] });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/belongs to no Project/);
    const id = await saved();
    const missing = await propose({ connection: id, project, table: 'customers', columns: [{ kind: 'drop', name: 'nope' }] });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toMatch(/There is no column nope in customers/);
  });
});
