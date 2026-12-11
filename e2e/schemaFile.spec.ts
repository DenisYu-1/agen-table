import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { button, connectionTo, expect, item, test } from './fixtures.ts';

const reset = ({ server }: { server: { dataDir: string } }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json', 'sql-files.json']) rmSync(join(server.dataDir, file), { force: true });
};
test.beforeEach(reset);
// The worker's server is shared: a left-over Project lists its Shop beside the next test's.
test.afterEach(reset);

const TABLE = 'sf_orders';
test.afterAll(async ({ databases }) => databases.query('postgresql', `DROP TABLE IF EXISTS ${TABLE}`));

test('create a plain SQL file in the Project: path shown, never overwritten, settings remembered', async ({ page, server, databases }) => {
  await databases.query('postgresql', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('postgresql', `CREATE TABLE ${TABLE} (id INTEGER NOT NULL)`);
  const project = join(server.homeDir, 'sf-project');
  rmSync(project, { recursive: true, force: true });
  mkdirSync(project, { recursive: true });
  const headers = { [TOKEN_HEADER]: server.token };
  await page.request.post(server.origin + API_PATHS.projects, { headers, data: { path: project } });
  const saved = await page.request.post(server.origin + API_PATHS.connections, {
    headers,
    data: { name: 'Shop', project, ...connectionTo('postgresql', databases) },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'Connect Shop').click();
  const dialog = page.getByRole('dialog', { name: /^Password for / });
  await dialog.getByLabel('Password').fill(databases.postgresql.password);
  await dialog.getByRole('button', { name: 'Connect' }).click();

  await item(page, TABLE).click();
  await page.getByRole('region', { name: 'Details' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('dialog', { name: `Edit columns of ${TABLE}` });
  await form.getByRole('button', { name: 'Add column' }).click();
  await form.getByRole('textbox', { name: 'Name of new column 2' }).fill('extra');
  await form.getByRole('textbox', { name: 'Type of extra' }).fill('integer');

  await form.getByRole('textbox', { name: 'Folder' }).fill('db/migrations');
  await form.getByRole('textbox', { name: 'Filename pattern' }).fill('{sequence:3}_{name}.sql');
  const path = form.getByRole('status', { name: 'File path' });
  await expect(path).toHaveText('db/migrations/001_alter_sf_orders.sql');
  expect(existsSync(join(project, 'db'))).toBe(false);

  await form.getByRole('textbox', { name: 'Folder' }).fill('../outside');
  await expect(form.getByRole('alert')).toContainText('inside the Project');
  await expect(form.getByRole('button', { name: 'Create file' })).toBeDisabled();
  await form.getByRole('textbox', { name: 'Folder' }).fill('db/migrations');

  await form.getByRole('button', { name: 'Create file' }).click();
  await expect(path).toHaveText('Created db/migrations/001_alter_sf_orders.sql');
  const file = join(project, 'db/migrations/001_alter_sf_orders.sql');
  expect(readFileSync(file, 'utf8')).toContain('ADD COLUMN "extra" integer NULL');
  expect(readdirSync(join(project, 'db/migrations'))).toHaveLength(1);

  // Closed and opened again: the choice is remembered, and the next file is the next number.
  await form.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('region', { name: 'Details' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const again = page.getByRole('dialog', { name: `Edit columns of ${TABLE}` });
  await again.getByRole('button', { name: 'Add column' }).click();
  await again.getByRole('textbox', { name: 'Name of new column 2' }).fill('more');
  await again.getByRole('textbox', { name: 'Type of more' }).fill('integer');
  await expect(again.getByRole('textbox', { name: 'Folder' })).toHaveValue('db/migrations');
  await expect(again.getByRole('textbox', { name: 'Filename pattern' })).toHaveValue('{sequence:3}_{name}.sql');
  await expect(again.getByRole('status', { name: 'File path' })).toHaveText('db/migrations/002_alter_sf_orders.sql');

  // The same change as a Laravel Migration: its own folder and pattern, an up and a down.
  await again.getByRole('combobox', { name: 'Format' }).selectOption('laravel');
  await expect(again.getByRole('textbox', { name: 'Folder' })).toHaveValue('database/migrations');
  await expect(again.getByRole('status', { name: 'File path' })).toHaveText(/^database\/migrations\/\d{14}_alter_sf_orders\.php$/);
  await again.getByRole('button', { name: 'Create file' }).click();
  await expect(again.getByRole('status', { name: 'File path' })).toContainText('Created database/migrations/');
  const [migration] = readdirSync(join(project, 'database/migrations'));
  const php = readFileSync(join(project, 'database/migrations', migration!), 'utf8');
  expect(php).toContain('ADD COLUMN "more" integer NULL');
  expect(php).toContain('DROP COLUMN "more"');
});
