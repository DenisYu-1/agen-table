import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS } from '@agentable/shared';
import { button, expect, post, test } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'ai-settings.json']) rmSync(join(server.dataDir, file), { force: true });
});

test('Settings show the AI access of each Connection, from its Tier until the user sets one', async ({
  page,
  request,
  server,
}) => {
  const mysql = { engine: 'mysql', host: '127.0.0.1', port: 3306 };
  await post(request, server, API_PATHS.connections, { ...mysql, name: 'shop_dev' });
  await post(request, server, API_PATHS.connections, { ...mysql, name: 'shop_staging', tier: 'staging' });
  await post(request, server, API_PATHS.connections, { ...mysql, name: 'shop_prod', tier: 'production' });

  await page.goto(server.url);
  await button(page, 'Settings').click();
  await page.getByRole('button', { name: 'MCP server' }).click();
  await expect(page.getByRole('heading', { name: 'MCP server', level: 1 })).toBeVisible();
  const access = (name: string) => page.getByRole('combobox', { name: `AI access for ${name}` });
  await expect(access('shop_dev')).toHaveValue('read-write');
  await expect(access('shop_staging')).toHaveValue('read-only');
  await expect(access('shop_prod')).toHaveValue('none');
  const table = page.getByRole('table', { name: 'Access per connection' });
  await expect(table.getByRole('row', { name: /shop_prod/ })).toContainText('Production');
  await expect(page.getByRole('note', { name: 'Read-only grants' })).toContainText(
    'Use a database user with read-only grants',
  );

  const saved = page.waitForResponse((res) => res.request().method() === 'PUT');
  await access('shop_dev').selectOption('Schema only');
  expect((await saved).status()).toBe(200);
  expect(readFileSync(join(server.dataDir, 'ai-settings.json'), 'utf8')).toContain('schema-only');

  await page.reload();
  await button(page, 'Settings').click();
  await page.getByRole('button', { name: 'MCP server' }).click();
  await expect(access('shop_dev')).toHaveValue('schema-only');
});

test('Settings turn each MCP tool on or off for every Connection; all start on', async ({ page, server }) => {
  const open = async () => {
    await button(page, 'Settings').click();
    await page.getByRole('button', { name: 'MCP server' }).click();
  };
  const tools = page.getByRole('table', { name: 'Tools' });
  const tool = tools.getByRole('switch', { name: 'list_connections' });

  await page.goto(server.url);
  await open();
  await expect(tools.getByRole('row', { name: /list_connections/ })).toContainText('read');
  await expect(tool).toBeChecked();

  const saved = page.waitForResponse((res) => res.request().method() === 'PUT');
  await tool.click();
  expect((await saved).status()).toBe(200);
  await expect(tool).not.toBeChecked();
  expect(JSON.parse(readFileSync(join(server.dataDir, 'ai-settings.json'), 'utf8'))).toMatchObject({
    toolsOff: ['list_connections'],
  });

  await page.reload();
  await open();
  await expect(tool).not.toBeChecked();
});

test('Settings mask columns per Connection, with patterns, and state the limit of masking', async ({
  page,
  request,
  server,
}) => {
  await post(request, server, API_PATHS.connections, { engine: 'mysql', host: '127.0.0.1', port: 3306, name: 'shop_dev' });
  const open = async () => {
    await button(page, 'Settings').click();
    await page.getByRole('button', { name: 'MCP server' }).click();
  };
  const mask = page.getByRole('switch', { name: 'Mask columns on shop_dev' });
  const patterns = page.getByRole('textbox', { name: 'Masked column patterns for shop_dev' });

  await page.goto(server.url);
  await open();
  await expect(mask).not.toBeChecked();
  await expect(patterns).toHaveValue('*password*, *secret*, *token*');
  await expect(page.getByRole('note', { name: 'Masking limit' })).toContainText(
    'protects against accidents, not against an AI client set on getting round it',
  );

  let saved = page.waitForResponse((res) => res.request().method() === 'PUT');
  await mask.click();
  expect((await saved).status()).toBe(200);
  await expect(mask).toBeChecked();

  saved = page.waitForResponse((res) => res.request().method() === 'PUT');
  await patterns.fill('*password*, ssn');
  await patterns.press('Enter');
  expect((await saved).status()).toBe(200);
  expect(JSON.parse(readFileSync(join(server.dataDir, 'ai-settings.json'), 'utf8'))).toEqual({
    version: 1,
    connections: [{ id: expect.any(String), masking: { on: true, patterns: ['*password*', 'ssn'] } }],
  });

  await page.reload();
  await open();
  await expect(mask).toBeChecked();
  await expect(patterns).toHaveValue('*password*, ssn');
});

test('Settings ask before writes for each Connection until turned off, and always on production', async ({
  page,
  request,
  server,
}) => {
  const mysql = { engine: 'mysql', host: '127.0.0.1', port: 3306 };
  await post(request, server, API_PATHS.connections, { ...mysql, name: 'shop_dev' });
  await post(request, server, API_PATHS.connections, { ...mysql, name: 'shop_prod', tier: 'production' });
  const open = async () => {
    await button(page, 'Settings').click();
    await page.getByRole('button', { name: 'MCP server' }).click();
  };
  const table = page.getByRole('table', { name: 'Access per connection' });
  const ask = (name: string) => table.getByRole('switch', { name: `Ask before writes on ${name}` });

  await page.goto(server.url);
  await open();
  await expect(ask('shop_dev')).toBeChecked();
  await expect(ask('shop_prod')).toBeChecked();
  await expect(ask('shop_prod')).toBeDisabled();

  const saved = page.waitForResponse((res) => res.request().method() === 'PUT');
  await ask('shop_dev').click();
  expect((await saved).status()).toBe(200);
  await expect(ask('shop_dev')).not.toBeChecked();

  await page.reload();
  await open();
  await expect(ask('shop_dev')).not.toBeChecked();
});
