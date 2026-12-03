import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import { type Engine, type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, expect, item, NAMES, test, type TestServer } from './fixtures.ts';

test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'sa_apply';
// SQLite changes are made by table rebuild: a later ticket.
const ENGINES = ['mysql', 'mariadb', 'postgresql'] as const;
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
});

async function connect(page: Page, server: TestServer, engine: Engine, databases: WorkerDatabases, change: object = {}) {
  const saved = await page.request.post(server.origin + API_PATHS.connections, {
    headers: { [TOKEN_HEADER]: server.token },
    data: { name: 'Shop', ...connectionTo(engine, databases), ...change },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'Connect Shop').click();
  const dialog = page.getByRole('dialog', { name: /^Password for / });
  await dialog.getByLabel('Password').fill(databases[engine as (typeof ENGINES)[number]].password);
  await dialog.getByRole('button', { name: 'Connect' }).click();
}

async function addColumn(page: Page) {
  await item(page, TABLE).click();
  await page.getByRole('region', { name: 'Details' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('dialog', { name: `Edit columns of ${TABLE}` });
  await form.getByRole('button', { name: 'Add column' }).click();
  await form.getByRole('textbox', { name: 'Name of new column 2' }).fill('extra');
  await form.getByRole('textbox', { name: 'Type of extra' }).fill('integer');
  return form;
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: apply a new column, and see it in the table and the details`, async ({ page, server, databases }) => {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `CREATE TABLE ${TABLE} (id INTEGER NOT NULL)`);
    await connect(page, server, engine, databases);
    await item(page, TABLE).dblclick();
    await expect(page.getByRole('table', { name: `Rows of ${TABLE}` })).toBeVisible();
    const form = await addColumn(page);
    await form.getByRole('button', { name: 'Apply' }).click();
    await expect(form).toBeHidden();
    await expect(page.getByRole('region', { name: 'Details' })).toContainText('Columns2');
    await expect(page.getByRole('table', { name: `Rows of ${TABLE}` }).getByRole('columnheader', { name: /extra/ })).toBeVisible();
  });

  test(`${NAMES[engine]}: an error leaves the form as it was, and Confirm writes asks first`, async ({ page, server, databases }) => {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `CREATE TABLE ${TABLE} (id INTEGER NOT NULL)`);
    await connect(page, server, engine, databases, { confirmWrites: 'always' });
    const form = await addColumn(page);
    await form.getByRole('textbox', { name: 'Type of extra' }).fill('nonsense_type');
    await form.getByRole('button', { name: 'Apply' }).click();
    const confirm = page.getByRole('dialog', { name: /^Run (this write|these writes)\?$/ });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(form.getByRole('alert')).toContainText('Your changes are kept');
    await expect(form.getByRole('textbox', { name: 'Name of extra' })).toHaveValue('extra');
    await expect(form.getByRole('listitem', { name: 'extra' })).toHaveAttribute('data-mark', 'added');
  });

  test(`${NAMES[engine]}: dropping a column shows its impact and asks again before the data is lost`, async ({ page, server, databases }) => {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `CREATE TABLE ${TABLE} (id INTEGER NOT NULL, note VARCHAR(20) NULL)`);
    await connect(page, server, engine, databases);
    await item(page, TABLE).click();
    await page.getByRole('region', { name: 'Details' }).getByRole('button', { name: 'Edit', exact: true }).click();
    const form = page.getByRole('dialog', { name: `Edit columns of ${TABLE}` });
    await form.getByRole('button', { name: 'Remove note' }).click();
    await expect(form.getByRole('list', { name: 'Impact' })).toContainText('Dropping note deletes its values');
    await form.getByRole('button', { name: 'Apply' }).click();
    const loss = page.getByRole('dialog', { name: 'Apply changes that lose data?' });
    await loss.getByRole('button', { name: 'Keep editing' }).click();
    await expect(form).toBeVisible();
    await form.getByRole('button', { name: 'Apply' }).click();
    await loss.getByRole('button', { name: 'Apply and lose data' }).click();
    await expect(form).toBeHidden();
    await expect(page.getByRole('region', { name: 'Details' })).toContainText('Columns1');
  });
}
