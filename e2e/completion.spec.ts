import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { APIRequestContext, Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { expect, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
});

const NAMES: Record<Engine, string> = { mysql: 'MySQL', mariadb: 'MariaDB', postgresql: 'PostgreSQL', sqlite: 'SQLite' };
const TABLE = 'completion_items';
const LATER = 'completion_later';

async function drop(databases: WorkerDatabases) {
  for (const engine of ENGINES) {
    for (const table of [TABLE, LATER]) await databases.query(engine, `DROP TABLE IF EXISTS ${table}`);
  }
}
test.beforeAll(async ({ databases }) => {
  await drop(databases);
  for (const engine of ENGINES) {
    await databases.query(engine, `CREATE TABLE ${TABLE} (id INTEGER, placed_at VARCHAR(20))`);
  }
});
test.afterAll(({ databases }) => drop(databases));

/** A saved Connection to the worker's database on an Engine. */
function connectionTo(engine: Engine, databases: WorkerDatabases) {
  if (engine === 'sqlite') return { engine, file: databases.sqlite.file };
  const { host, port, user, database } = databases[engine];
  return { engine, host, port, user, database };
}

async function openWorkbench(page: Page, request: APIRequestContext, server: TestServer, connection: object) {
  const res = await request.post(server.origin + API_PATHS.connections, {
    headers: { [TOKEN_HEADER]: server.token },
    data: { name: 'Shop', ...connection },
  });
  expect(res.ok()).toBe(true);
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL' });
const option = (page: Page, name: string) => page.getByRole('listbox').getByRole('option', { name, exact: true });

/** Empties the Console and types, key by key. */
async function type(page: Page, text: string) {
  await editor(page).press('ControlOrMeta+a');
  await editor(page).press('Backspace');
  await editor(page).pressSequentially(text);
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: completes tables and columns, and anew after Refresh`, async ({
    page,
    request,
    server,
    databases,
  }) => {
    await openWorkbench(page, request, server, connectionTo(engine, databases));
    await button(page, 'Connect Shop').click();
    if (engine !== 'sqlite') {
      const dialog = page.getByRole('dialog', { name: /^Password for / });
      await dialog.getByLabel('Password').fill(databases[engine].password);
      await dialog.getByRole('button', { name: 'Connect' }).click();
    }
    await expect(page.getByRole('treeitem', { name: TABLE, exact: true })).toBeVisible();
    await button(page, 'New console').click();

    await type(page, 'SELECT * FROM completion_');
    await option(page, TABLE).click();
    await expect(editor(page)).toHaveText(`SELECT * FROM ${TABLE}`);

    await editor(page).pressSequentially(' i WHERE i.');
    await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['id', 'placed_at']);
    await editor(page).press('Escape');

    await databases.query(engine, `CREATE TABLE ${LATER} (id INTEGER)`);
    // Kept from before, until the explorer is refreshed.
    await type(page, 'SELECT * FROM completion_');
    await expect(option(page, TABLE)).toBeVisible();
    await expect(option(page, LATER)).toHaveCount(0);
    await editor(page).press('Escape');

    await button(page, 'Refresh').click();
    await expect(page.getByRole('treeitem', { name: LATER, exact: true })).toBeVisible();
    await type(page, 'SELECT * FROM completion_');
    await expect(option(page, LATER)).toBeVisible();
    await databases.query(engine, `DROP TABLE ${LATER}`);
  });
}

test('without a connection in the explorer, completes keywords', async ({ page, request, server, databases }) => {
  await openWorkbench(page, request, server, connectionTo('sqlite', databases));
  await button(page, 'New console').click();
  await type(page, 'SELE');
  await option(page, 'SELECT').click();
  await expect(editor(page)).toHaveText('SELECT');
});

test('Format lays the statements out, and undo takes it back', async ({ page, request, server, databases }) => {
  await openWorkbench(page, request, server, connectionTo('sqlite', databases));
  await button(page, 'New console').click();
  const written = "select id from completion_items where placed_at='a  b'";
  await editor(page).fill(written);
  await button(page, 'Format').click();
  const lines = editor(page).locator('.cm-line');
  await expect(lines).toHaveText(['select', '  id', 'from', '  completion_items', 'where', "  placed_at = 'a  b'"]);
  await editor(page).press('ControlOrMeta+z');
  await expect(lines).toHaveText([written]);
  await editor(page).press('ControlOrMeta+Alt+l');
  await expect(lines).toHaveCount(6);
});
