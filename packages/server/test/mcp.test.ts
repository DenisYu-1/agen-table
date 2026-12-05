import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  API_PATHS,
  TOKEN_HEADER,
  type AiActivityList,
  type AiConnectionList,
  type AiToolList,
} from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';
import { TOOLS } from '../src/mcp/tools.ts';

const repo = join(import.meta.dirname, '../../..');
const store = { id: 'test', label: 'Test', projectFolder: '.test' };

describe('agentable --mcp', () => {
  let root: string;
  let dataDir: string;
  let project: string;
  let api: (path: string, init?: { method: string; body: unknown }) => Promise<Response>;
  let handler: Handler;
  let server: Server;
  let client: Client | undefined;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-mcp-'));
    dataDir = join(root, 'data');
    project = join(root, 'shop');
    mkdirSync(project);
    handler = createHandler({ token: 'secret', dataDir, homeDir: root, store, secrets: memorySecrets() });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    api = (path, init) =>
      fetch(`${base}${path}`, {
        method: init?.method ?? 'GET',
        headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
        ...(init && { body: JSON.stringify(init.body) }),
      });
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  const create = async (body: Record<string, unknown>) => {
    const res = await api(API_PATHS.connections, { method: 'POST', body });
    expect(res.status).toBe(200);
    return ((await res.json()) as { id: string }).id;
  };
  const mysqlServer = { engine: 'mysql', host: '127.0.0.1', port: 3306, user: 'app' };

  /** An AI client: starts the MCP server on stdio, as Claude Code would start `agentable --mcp`. */
  async function connect() {
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', join(import.meta.dirname, 'fixtures/mcpStdio.ts'), dataDir, root],
        cwd: repo,
        stderr: 'pipe',
      }),
    );
    return client;
  }

  const listed = async (mcp: Client) => {
    const result = await mcp.callTool({ name: 'list_connections', arguments: {} });
    expect(result.isError).toBeFalsy();
    return result.structuredContent;
  };

  it('lists the Connections AI clients may see, with the default of their Tier', async () => {
    await create({ ...mysqlServer, name: 'shop_dev', password: 'dev-password' });
    await create({ name: 'shop_test', engine: 'sqlite', file: join(root, 'test.db'), tier: 'test' });
    await create({ ...mysqlServer, name: 'shop_staging', tier: 'staging', password: 'staging-password' });
    await create({ ...mysqlServer, name: 'shop_prod', tier: 'production', password: 'prod-password' });

    const mcp = await connect();
    const { tools } = await mcp.listTools();
    expect(tools.map((tool) => tool.name)).toContain('list_connections');
    const output = await listed(mcp);
    expect(output).toEqual({
      connections: [
        { id: expect.any(String), name: 'shop_dev', engine: 'mysql', tier: 'local', access: 'read-write' },
        { id: expect.any(String), name: 'shop_test', engine: 'sqlite', tier: 'test', access: 'read-write' },
        { id: expect.any(String), name: 'shop_staging', engine: 'mysql', tier: 'staging', access: 'read-only' },
      ],
    });
    expect(JSON.stringify(output)).not.toMatch(/password/);
  });

  it('leaves out a Connection whose AI access was set to None, and lists one set above its default', async () => {
    const dev = await create({ ...mysqlServer, name: 'shop_dev' });
    const opened = await api(API_PATHS.projects, { method: 'POST', body: { path: project } });
    expect(opened.status).toBe(200);
    const prod = await create({ ...mysqlServer, name: 'shop_prod', tier: 'production', project });

    for (const change of [
      { id: dev, access: 'none' },
      { id: prod, project, access: 'schema-only' },
    ]) {
      expect((await api(API_PATHS.aiAccess, { method: 'PUT', body: change })).status).toBe(200);
    }

    expect(await listed(await connect())).toEqual({
      connections: [
        { id: prod, project, name: 'shop_prod', engine: 'mysql', tier: 'production', access: 'schema-only' },
      ],
    });
  });

  it('records each call in AI activity, with the AI client named in the handshake, the newest first', async () => {
    await create({ ...mysqlServer, name: 'shop_dev', password: 'dev-password' });
    const mcp = await connect();
    await listed(mcp);
    expect((await mcp.callTool({ name: 'no_such_tool', arguments: {} })).isError).toBe(true);

    const { entries } = (await (await api(API_PATHS.aiActivity)).json()) as AiActivityList;
    const call = { id: expect.any(Number), at: expect.any(String), client: 'test-client', ms: expect.any(Number) };
    expect(entries).toEqual([
      { ...call, tool: 'no_such_tool', arguments: '{}', status: 'failed', result: expect.stringMatching(/not found/) },
      { ...call, tool: 'list_connections', arguments: '{}', status: 'ok', result: '1 connection' },
    ]);
    expect(Date.parse(entries[1]!.at)).toBeGreaterThan(Date.now() - 60_000);
  });

  describe('tool switches in Settings', () => {
    const toolsOf = async () => ((await (await api(API_PATHS.aiTools)).json()) as AiToolList).tools;
    const turn = (name: string, on: unknown) => api(API_PATHS.aiTools, { method: 'PUT', body: { name, on } });

    it('has one switch per tool of the registry, all on until the user turns one off', async () => {
      const tools = await toolsOf();
      expect(tools.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name));
      expect(tools.every((tool) => tool.on)).toBe(true);
      expect(tools.find((tool) => tool.name === 'list_connections')).toEqual({
        name: 'list_connections',
        title: 'List connections',
        description: expect.any(String),
        kind: 'read',
        on: true,
      });
    });

    it('a tool turned off is not listed to AI clients and is refused when called; turned on, it is back', async () => {
      await create({ ...mysqlServer, name: 'shop_dev' });
      const off = await turn('list_connections', false);
      expect(off.status).toBe(200);
      expect(await off.json()).toMatchObject({ name: 'list_connections', on: false });
      expect(JSON.parse(readFileSync(join(dataDir, 'ai-settings.json'), 'utf8'))).toMatchObject({
        toolsOff: ['list_connections'],
      });

      const mcp = await connect();
      expect((await mcp.listTools()).tools.map((tool) => tool.name)).not.toContain('list_connections');
      const refused = await mcp.callTool({ name: 'list_connections', arguments: {} });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toMatch(/list_connections is turned off/);
      expect(JSON.stringify(refused.content)).not.toMatch(/shop_dev/);

      // Settings count at once, without restarting the AI client.
      expect((await turn('list_connections', true)).status).toBe(200);
      expect((await mcp.listTools()).tools.map((tool) => tool.name)).toContain('list_connections');
      expect(((await listed(mcp)) as unknown as AiConnectionList).connections).toHaveLength(1);
    });

    it('refuses a tool that is not there, and a switch that is not on or off', async () => {
      expect((await turn('drop_everything', false)).status).toBe(404);
      expect((await turn('list_connections', 'no')).status).toBe(400);
      expect((await toolsOf()).every((tool) => tool.on)).toBe(true);
    });
  });

  describe('AI access in Settings', () => {
    const accessOf = async () => ((await (await api(API_PATHS.aiAccess)).json()) as AiConnectionList).connections;

    it('is kept by this install, apart from the Connections file, and follows a Connection moved into a Project', async () => {
      const id = await create({ ...mysqlServer, name: 'shop_dev' });
      expect((await api(API_PATHS.aiAccess, { method: 'PUT', body: { id, access: 'schema-only' } })).status).toBe(200);
      expect(readFileSync(join(dataDir, 'connections.json'), 'utf8')).not.toMatch(/schema-only|access/);
      expect(JSON.parse(readFileSync(join(dataDir, 'ai-settings.json'), 'utf8'))).toEqual({
        version: 1,
        connections: [{ id, access: 'schema-only' }],
      });

      await api(API_PATHS.projects, { method: 'POST', body: { path: project } });
      const moved = await api(`${API_PATHS.connections}/${id}`, {
        method: 'PUT',
        body: { ...mysqlServer, name: 'shop_dev', project },
      });
      expect(moved.status).toBe(200);
      expect(await accessOf()).toEqual([
        {
          id,
          project,
          name: 'shop_dev',
          engine: 'mysql',
          tier: 'local',
          access: 'schema-only',
          readOnly: false,
          askBeforeWrites: true,
        },
      ]);
    });

    it('refuses an access it does not know, and a Connection that is not there', async () => {
      const id = await create({ ...mysqlServer, name: 'shop_dev' });
      expect((await api(API_PATHS.aiAccess, { method: 'PUT', body: { id, access: 'everything' } })).status).toBe(400);
      expect((await api(API_PATHS.aiAccess, { method: 'PUT', body: { id: 'gone', access: 'none' } })).status).toBe(404);
      expect(await accessOf()).toEqual([
        { id, name: 'shop_dev', engine: 'mysql', tier: 'local', access: 'read-write', readOnly: false, askBeforeWrites: true },
      ]);
    });

    it('asks before writes until turned off, and always on production', async () => {
      const dev = await create({ ...mysqlServer, name: 'shop_dev' });
      const prod = await create({ ...mysqlServer, name: 'shop_prod', tier: 'production' });
      expect((await accessOf()).map(({ askBeforeWrites, readOnly }) => [askBeforeWrites, readOnly])).toEqual([
        [true, false],
        [true, true],
      ]);
      const off = await api(API_PATHS.aiAccess, { method: 'PUT', body: { id: dev, askBeforeWrites: false } });
      expect(off.status).toBe(200);
      expect(await off.json()).toMatchObject({ id: dev, access: 'read-write', askBeforeWrites: false });
      expect((await api(API_PATHS.aiAccess, { method: 'PUT', body: { id: dev, askBeforeWrites: 'no' } })).status).toBe(400);
      const refused = await api(API_PATHS.aiAccess, { method: 'PUT', body: { id: prod, askBeforeWrites: false } });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toMatch(/always asks before writes/);
      expect((await accessOf()).map(({ askBeforeWrites }) => askBeforeWrites)).toEqual([false, true]);
    });
  });
});
