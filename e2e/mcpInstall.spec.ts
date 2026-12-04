import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// The worker's server, and so its home folder, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const path of ['.cursor', '.codex']) rmSync(join(server.homeDir, path), { recursive: true, force: true });
});

async function openMcpSettings(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'MCP server' }).click();
}

const pick = (page: Page, client: string) =>
  page.getByRole('group', { name: 'AI client' }).getByRole('button', { name: client, exact: true }).click();

const result = (page: Page) => page.getByRole('status', { name: 'Install result' });

test('adds the MCP server to an AI client with one click, keeping what its config had', async ({ page, server }) => {
  const cursorConfig = join(server.homeDir, '.cursor/mcp.json');
  mkdirSync(dirname(cursorConfig), { recursive: true });
  writeFileSync(cursorConfig, JSON.stringify({ mcpServers: { other: { command: 'other-mcp' } } }));
  await openMcpSettings(page, server.url);

  await pick(page, 'Cursor');
  await expect(page.getByText(cursorConfig)).toBeVisible();
  await page.getByRole('button', { name: 'Add to Cursor' }).click();
  await expect(result(page)).toHaveText('Added to Cursor. Restart Cursor to use it.');
  const { mcpServers } = JSON.parse(readFileSync(cursorConfig, 'utf8')) as { mcpServers: Record<string, unknown> };
  expect(Object.keys(mcpServers)).toEqual(['other', 'agentable']);
  expect(mcpServers.agentable).toMatchObject({ command: join(server.homeDir, '../Agentable'), args: ['--mcp'] });

  // Added already: Settings say so, and adding again keeps one entry.
  await openMcpSettings(page, server.url);
  await pick(page, 'Cursor');
  await expect(page.getByText('Added', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add to Cursor' }).click();
  await expect(result(page)).toHaveText('Added to Cursor. Restart Cursor to use it.');
  const again = JSON.parse(readFileSync(cursorConfig, 'utf8')) as { mcpServers: Record<string, unknown> };
  expect(Object.keys(again.mcpServers)).toEqual(['other', 'agentable']);
});

test('says why an AI client config could not be changed', async ({ page, server }) => {
  const codexConfig = join(server.homeDir, '.codex/config.toml');
  // A folder where the file should be.
  mkdirSync(codexConfig, { recursive: true });
  await openMcpSettings(page, server.url);
  await pick(page, 'Codex');
  await page.getByRole('button', { name: 'Add to Codex' }).click();
  await expect(result(page)).toContainText(`${codexConfig} is not a file`);
});

test('shows the setup to copy into any other AI client', async ({ page, server }) => {
  await openMcpSettings(page, server.url);
  await pick(page, 'Other');
  await expect(page.getByRole('button', { name: /^Add to/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Copy setup' }).click();
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText())) as unknown;
  expect(copied).toEqual({
    mcpServers: { agentable: { command: join(server.homeDir, '../Agentable'), args: ['--mcp'] } },
  });
});
