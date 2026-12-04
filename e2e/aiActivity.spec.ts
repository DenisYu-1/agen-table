import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_PATHS } from '@agentable/shared';
import { button, expect, post, test } from './fixtures.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));

/** An AI client named `client`: starts `agentable --mcp` on the worker's folders and makes `calls` in turn. */
async function aiClient(dataDir: string, homeDir: string, client: string, calls: string[]) {
  const mcp = spawn(
    process.execPath,
    ['--import', 'tsx', join(repo, 'packages/server/test/fixtures/mcpStdio.ts'), dataDir, homeDir],
    { cwd: repo, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
  const request = async (id: number, method: string, params: unknown) => {
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    for (;;) {
      const { value } = await lines.next();
      if ((JSON.parse(value as string) as { id?: number }).id === id) return;
    }
  };
  await request(0, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: client, version: '1.0.0' },
  });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  for (const [at, name] of calls.entries()) await request(at + 1, 'tools/call', { name, arguments: {} });
  mcp.stdin.end();
  await new Promise((resolve) => mcp.once('exit', resolve));
}

test('Settings list the calls of AI clients, the newest first', async ({ page, request, server }) => {
  // The worker's AI activity, open in its server, may have calls of an earlier try: the newest come first.
  for (const file of ['connections.json', 'ai-settings.json']) rmSync(join(server.dataDir, file), { force: true });
  await post(request, server, API_PATHS.connections, {
    engine: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    name: 'shop_dev',
  });
  await aiClient(server.dataDir, server.homeDir, 'claude-code', ['list_connections']);
  await aiClient(server.dataDir, server.homeDir, 'cursor', ['drop_everything']);

  await page.goto(server.url);
  await button(page, 'Settings').click();
  await page.getByRole('button', { name: 'MCP server' }).click();
  const rows = page.getByRole('table', { name: 'Activity log' }).getByRole('row');
  await expect(rows.nth(1)).toContainText(/cursor\s*drop_everything.*failed/);
  await expect(rows.nth(2)).toContainText(/claude-code\s*list_connections.*1 connection/);
});
