import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import type { WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, expect, item, test, type TestServer } from './fixtures.ts';

test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json', 'sql-files.json', 'run-commands.json']) {
    rmSync(join(server.dataDir, file), { force: true });
  }
});

const TABLE = 'mr_orders';
test.afterAll(async ({ databases }) => databases.query('postgresql', `DROP TABLE IF EXISTS ${TABLE}`));

async function modifyTable(page: Page) {
  await item(page, TABLE).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Modify table…' }).click();
}

async function openEdit(page: Page, server: TestServer, databases: WorkerDatabases, tier: string) {
  await databases.query('postgresql', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('postgresql', `CREATE TABLE ${TABLE} (id INTEGER NOT NULL)`);
  const project = join(server.homeDir, `mr-project-${tier}`);
  rmSync(project, { recursive: true, force: true });
  mkdirSync(project, { recursive: true });
  const headers = { [TOKEN_HEADER]: server.token };
  await page.request.post(server.origin + API_PATHS.projects, { headers, data: { path: project } });
  const saved = await page.request.post(server.origin + API_PATHS.connections, {
    headers,
    data: { name: 'Shop', project, tier, tlsMode: 'prefer', confirmWrites: 'never', ...connectionTo('postgresql', databases) },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'Connect Shop').click();
  const dialog = page.getByRole('dialog', { name: /^Password for / });
  await dialog.getByLabel('Password').fill(databases.postgresql.password);
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await modifyTable(page);
  const form = page.getByRole('dialog', { name: `Edit columns of ${TABLE}` });
  await form.getByRole('button', { name: 'Add column' }).click();
  await form.getByRole('textbox', { name: 'Name of new column 2' }).fill('extra');
  await form.getByRole('textbox', { name: 'Type of extra' }).fill('integer');
  await form.getByRole('combobox', { name: 'Format' }).selectOption('laravel');
  await expect(form.getByRole('status', { name: 'File path' })).toHaveText(/\.php$/);
  await form.getByRole('button', { name: 'Create file' }).click();
  await expect(form.getByRole('status', { name: 'File path' })).toContainText('Created ');
  return form;
}

test('after a Migration is created, run it with the stored command: shown, confirmed, output and failure shown', async ({ page, server, databases }) => {
  const form = await openEdit(page, server, databases, 'local');
  const command = form.getByRole('textbox', { name: 'Run command' });
  await expect(command).toHaveValue('');
  await expect(form.getByRole('button', { name: 'Run Migration' })).toBeDisabled();
  await command.fill(`node -e "console.log('migrated ok')"`);
  await form.getByRole('button', { name: 'Save command' }).click();
  await expect(form.getByRole('button', { name: 'Run Migration' })).toBeEnabled();

  // Confirmed first: cancelling runs nothing.
  await form.getByRole('button', { name: 'Run Migration' }).click();
  const ask = page.getByRole('dialog', { name: 'Run this command?' });
  await expect(ask.getByLabel('Command')).toHaveText(`node -e "console.log('migrated ok')"`);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(form.getByLabel('Migration result')).toHaveCount(0);

  await form.getByRole('button', { name: 'Run Migration' }).click();
  await page.getByRole('dialog', { name: 'Run this command?' }).getByRole('button', { name: 'Run' }).click();
  const result = form.getByLabel('Migration result');
  await expect(result).toContainText('exit code 0');
  await expect(result.getByLabel('Command output')).toHaveText(/migrated ok/);

  // A failure is clear.
  await command.fill(`node -e "console.log('half done'); process.exit(3)"`);
  await form.getByRole('button', { name: 'Save command' }).click();
  await form.getByRole('button', { name: 'Run Migration' }).click();
  await page.getByRole('dialog', { name: 'Run this command?' }).getByRole('button', { name: 'Run' }).click();
  await expect(result.getByRole('alert')).toContainText('failed: exit code 3');
  await expect(result.getByLabel('Command output')).toHaveText(/half done/);
});

test('a Connection of the staging Tier is not offered a run', async ({ page, server, databases }) => {
  const form = await openEdit(page, server, databases, 'staging');
  await expect(form.getByRole('group', { name: 'File' })).toBeVisible();
  await expect(form.getByRole('textbox', { name: 'Run command' })).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Run Migration' })).toHaveCount(0);
});
