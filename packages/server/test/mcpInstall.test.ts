import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { API_PATHS, TOKEN_HEADER, type AiClient, type AiClientList, type McpCommand } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

const repo = join(import.meta.dirname, '../../..');
const store = { id: 'test', label: 'Test', projectFolder: '.test' };

/** Where each AI client keeps its MCP servers, as their documentation says. */
const CLAUDE_DESKTOP: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'Library/Application Support/Claude/claude_desktop_config.json',
  win32: 'AppData/Roaming/Claude/claude_desktop_config.json',
  linux: '.config/Claude/claude_desktop_config.json',
};

describe('installing the MCP server into AI clients', () => {
  let root: string;
  let home: string;
  let dataDir: string;
  let command: McpCommand;
  let handler: Handler;
  let server: Server;
  let client: Client | undefined;
  let api: (path: string, init?: { method: string; body: unknown }) => Promise<Response>;

  const start = async (mcpCommand: McpCommand | undefined) => {
    handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: home,
      store,
      secrets: memorySecrets(),
      ...(mcpCommand && { mcpCommand }),
    });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    api = (path, init) =>
      fetch(`${base}${path}`, {
        method: init?.method ?? 'GET',
        headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
        ...(init && { body: JSON.stringify(init.body) }),
      });
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-install-'));
    home = join(root, 'home');
    dataDir = join(root, 'data');
    mkdirSync(home);
    // This install's MCP server without Electron, as `agentable --mcp` would be.
    command = {
      command: process.execPath,
      args: ['--import', 'tsx', join(import.meta.dirname, 'fixtures/mcpStdio.ts'), dataDir, home],
    };
    await start(command);
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  const list = async () => {
    const res = await api(API_PATHS.aiClients);
    expect(res.status).toBe(200);
    return (await res.json()) as AiClientList;
  };
  const install = (id: string) => api(API_PATHS.aiClients, { method: 'POST', body: { client: id } });
  const json = (path: string) => JSON.parse(readFileSync(join(home, path), 'utf8')) as Record<string, unknown>;
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };

  it('lists the four AI clients with their config files, none installed yet, and the command', async () => {
    const claudeDesktop = CLAUDE_DESKTOP[process.platform] ?? CLAUDE_DESKTOP.linux!;
    const listed = await list();
    expect(listed).toEqual({
      name: 'test',
      command,
      snippet: expect.any(String),
      clients: [
        { id: 'claude-code', name: 'Claude Code', configPath: join(home, '.claude.json'), installed: false },
        { id: 'claude-desktop', name: 'Claude Desktop', configPath: join(home, claudeDesktop), installed: false },
        { id: 'codex', name: 'Codex', configPath: join(home, '.codex/config.toml'), installed: false },
        { id: 'cursor', name: 'Cursor', configPath: join(home, '.cursor/mcp.json'), installed: false },
      ].map((each) => ({ ...each, snippet: expect.any(String) })),
    });
    // What to paste by hand: the entry each client gets, and for any other client the common form.
    const entry = { command: command.command, args: command.args };
    expect(JSON.parse(listed.snippet!)).toEqual({ mcpServers: { test: entry } });
    expect(JSON.parse(listed.clients[3]!.snippet)).toEqual({ mcpServers: { test: { type: 'stdio', ...entry } } });
    expect(listed.clients[2]!.snippet).toBe(
      `[mcp_servers.test]\ncommand = ${JSON.stringify(command.command)}\nargs = ${JSON.stringify(command.args)}`,
    );
  });

  it('adds the server to each JSON config, keeping what was there, and the client can start it', async () => {
    write('.claude.json', JSON.stringify({ numStartups: 3, mcpServers: { other: { command: 'other-mcp' } } }));
    write('.cursor/mcp.json', JSON.stringify({ mcpServers: { other: { command: 'other-mcp', args: [] } } }));

    for (const id of ['claude-code', 'claude-desktop', 'cursor']) {
      const res = await install(id);
      expect(res.status).toBe(200);
      expect(((await res.json()) as AiClient).installed).toBe(true);
    }

    const entry = { command: command.command, args: command.args };
    expect(json('.claude.json')).toEqual({
      numStartups: 3,
      mcpServers: { other: { command: 'other-mcp' }, test: { type: 'stdio', ...entry, env: {} } },
    });
    expect(json('.cursor/mcp.json')).toEqual({
      mcpServers: { other: { command: 'other-mcp', args: [] }, test: { type: 'stdio', ...entry } },
    });
    const { clients } = await list();
    const desktop = clients.find((each) => each.id === 'claude-desktop')!;
    expect(JSON.parse(readFileSync(desktop.configPath, 'utf8'))).toEqual({ mcpServers: { test: entry } });
    expect(clients.map((each) => each.installed)).toEqual([true, true, false, true]);

    // What Cursor would start answers as this install's MCP server.
    const added = (json('.cursor/mcp.json').mcpServers as Record<string, McpCommand>).test!;
    client = new Client({ name: 'cursor', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({ command: added.command, args: added.args, cwd: repo, stderr: 'pipe' }),
    );
    const result = await client.callTool({ name: 'list_connections', arguments: {} });
    expect(result.structuredContent).toEqual({ connections: [] });
  });

  it('adds the server to the Codex TOML config, keeping the rest of the file as it was', async () => {
    const before = [
      '# my settings',
      'model = "gpt-5"',
      '',
      '[mcp_servers.other]',
      'command = "other-mcp"',
      '',
      '[profiles.fast]',
      'model = "gpt-5-mini"',
      '',
    ].join('\n');
    write('.codex/config.toml', before);

    expect((await install('codex')).status).toBe(200);

    const toml = (args: string[]) =>
      ['[mcp_servers.test]', `command = ${JSON.stringify(command.command)}`, `args = ${JSON.stringify(args)}`].join(
        '\n',
      );
    const text = readFileSync(join(home, '.codex/config.toml'), 'utf8');
    expect(text).toBe(`${before}\n${toml(command.args)}\n`);
  });

  it('replaces its own entry on a second install, in every client, rather than adding another', async () => {
    const oldCodex = '[mcp_servers.test]\ncommand = "old"\n\n[mcp_servers.test.env]\nA = "1"\n\n[x]\ny = 1\n';
    write('.codex/config.toml', oldCodex);
    for (const id of ['claude-code', 'claude-desktop', 'codex', 'cursor']) {
      expect((await install(id)).status).toBe(200);
    }
    const first = (await list()).clients.map((each) => readFileSync(each.configPath, 'utf8'));

    // A new place of the binary, as after the app was moved: installing again points the entry there.
    server.close();
    await handler.close();
    await start({ command: '/Applications/Agentable.app/Contents/MacOS/Agentable', args: ['--mcp'] });
    for (const id of ['claude-code', 'claude-desktop', 'codex', 'cursor']) {
      expect((await install(id)).status).toBe(200);
    }
    const second = (await list()).clients.map((each) => readFileSync(each.configPath, 'utf8'));
    for (const [index, text] of second.entries()) {
      expect(text).not.toBe(first[index]);
      expect(text.match(/Agentable\.app/g)).toHaveLength(1);
      expect(text).not.toContain(command.command);
    }
    const codex = second[2]!;
    expect(codex.match(/\[mcp_servers\.test\]/g)).toHaveLength(1);
    expect(codex).not.toContain('[mcp_servers.test.env]');
    expect(codex).toContain('[x]\ny = 1\n');
  });

  it('says why when a config cannot be changed, and leaves it as it was', async () => {
    write('.cursor/mcp.json', '{ "mcpServers": { broken');
    const res = await install('cursor');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toMatch(/mcp\.json is not valid JSON/);
    expect(readFileSync(join(home, '.cursor/mcp.json'), 'utf8')).toBe('{ "mcpServers": { broken');

    expect((await install('notepad')).status).toBe(400);
  });

  it('installs nothing when the host gave no command to start its MCP server', async () => {
    server.close();
    await handler.close();
    await start(undefined);
    const listed = await list();
    expect(listed.command).toBeUndefined();
    expect(listed.snippet).toBeUndefined();
    const res = await install('cursor');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toMatch(/cannot be started by an AI client/);
  });
});
