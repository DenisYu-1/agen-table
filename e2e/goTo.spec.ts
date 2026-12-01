import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { APIRequestContext, Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { expect, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const path of ['connections.json', 'projects.json', 'queries']) {
    rmSync(join(server.dataDir, path), { recursive: true, force: true });
  }
});

const NAMES: Record<Engine, string> = { mysql: 'MySQL', mariadb: 'MariaDB', postgresql: 'PostgreSQL', sqlite: 'SQLite' };
const TABLE = 'goto_orders';

test.beforeAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `CREATE TABLE IF NOT EXISTS ${TABLE} (id INTEGER)`);
  // A schema that does not start open.
  await databases.query('postgresql', 'CREATE SCHEMA IF NOT EXISTS goto_far');
  await databases.query('postgresql', 'CREATE TABLE IF NOT EXISTS goto_far.goto_hidden (id INTEGER)');
});

/** A saved Connection to the worker's database on an Engine. */
function connectionTo(engine: Engine, databases: WorkerDatabases) {
  if (engine === 'sqlite') return { engine, file: databases.sqlite.file };
  const { host, port, user, database } = databases[engine];
  return { engine, host, port, user, database };
}

async function post(request: APIRequestContext, server: TestServer, path: string, data: object) {
  const res = await request.post(server.origin + path, { headers: { [TOKEN_HEADER]: server.token }, data });
  expect(res.ok()).toBe(true);
}

async function openWorkbench(page: Page, server: TestServer) {
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const tree = (page: Page) => page.getByRole('tree', { name: 'Database objects' });
const item = (page: Page, name: string) => tree(page).getByRole('treeitem', { name, exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL' });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Go to' });
const search = (page: Page) => dialog(page).getByRole('combobox');
const options = (page: Page) => dialog(page).getByRole('option');

async function goTo(page: Page, text: string) {
  await page.keyboard.press('ControlOrMeta+k');
  await search(page).fill(text);
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: go to a table of a connected connection`, async ({ page, request, server, databases }) => {
    // The SQLite file is made by the first thing done with it.
    await post(request, server, API_PATHS.connections, { name: 'Shop', ...connectionTo(engine, databases) });
    await openWorkbench(page, server);
    await expect(button(page, 'Connect Shop')).toBeVisible();

    await goTo(page, TABLE);
    await expect(dialog(page)).toContainText('Nothing matches');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();

    await button(page, 'Connect Shop').click();
    if (engine !== 'sqlite') {
      const asked = page.getByRole('dialog', { name: /^Password for / });
      await asked.getByLabel('Password').fill(databases[engine].password);
      await asked.getByRole('button', { name: 'Connect' }).click();
    }
    await expect(item(page, TABLE)).toBeVisible();
    // Nothing of the tree is open, and the explorer is put away.
    await button(page, 'Collapse all').click();
    await expect(item(page, TABLE)).toBeHidden();
    await button(page, 'Explorer').click();

    const schema = engine === 'sqlite' ? 'main' : engine === 'postgresql' ? 'public' : databases.name;
    // MySQL and MariaDB list every database of the server, the other workers' too.
    await goTo(page, engine === 'mysql' || engine === 'mariadb' ? `${schema}.goto_ord` : 'oto_ord');
    await expect(options(page)).toHaveText([`${TABLE}Shop · ${schema}`]);
    await page.keyboard.press('Enter');

    await expect(dialog(page)).toBeHidden();
    await expect(item(page, TABLE)).toHaveAttribute('aria-selected', 'true');
    await expect(item(page, TABLE)).toBeFocused();

    if (engine !== 'postgresql') return;
    // In a schema nobody has opened, and under a filter that would not show it.
    await page.getByRole('searchbox', { name: 'Filter tables' }).fill('nothing such');
    await goTo(page, 'goto_far.goto_h');
    await expect(options(page)).toHaveText(['goto_hiddenShop · goto_far']);
    await page.keyboard.press('Enter');
    await expect(item(page, 'goto_hidden')).toHaveAttribute('aria-selected', 'true');
    await expect(item(page, 'goto_hidden')).toBeFocused();
    await expect(page.getByRole('searchbox', { name: 'Filter tables' })).toHaveValue('');
  });
}

test('a saved query opens in a console', async ({ page, request, server, databases }) => {
  await post(request, server, API_PATHS.connections, { name: 'Shop', ...connectionTo('sqlite', databases) });
  await post(request, server, API_PATHS.savedQueries, { name: 'daily check', text: 'SELECT 1' });
  await openWorkbench(page, server);
  await expect(button(page, 'New console')).toBeEnabled();

  await goTo(page, 'daily');
  await expect(options(page)).toHaveText(['daily checkmine']);
  await page.keyboard.press('Enter');

  await expect(dialog(page)).toBeHidden();
  await expect(tabs(page)).toHaveText(['daily check Shop']);
  await expect(editor(page)).toHaveText('SELECT 1');
  await expect(editor(page)).toBeFocused();
});

test('a connection becomes current, all with the keyboard', async ({ page, request, server, databases }) => {
  for (const name of ['Alpha', 'Beta shop', 'Gamma shop']) {
    await post(request, server, API_PATHS.connections, { name, ...connectionTo('sqlite', databases) });
  }
  await openWorkbench(page, server);
  await expect(button(page, 'Switch connection')).toContainText('Alpha');
  await button(page, 'New console').click();
  await expect(editor(page)).toBeFocused();

  // From inside the editor.
  await goTo(page, 'shop');
  await expect(search(page)).toBeFocused();
  const chosen = dialog(page).getByRole('option', { selected: true });
  await expect(chosen).toContainText('Beta shop');
  await page.keyboard.press('ArrowDown');
  await expect(chosen).toContainText('Gamma shop');
  // Round to the first again, and back to the last.
  await page.keyboard.press('ArrowDown');
  await expect(chosen).toContainText('Beta shop');
  await page.keyboard.press('ArrowUp');
  await expect(chosen).toContainText('Gamma shop');
  await page.keyboard.press('Enter');

  await expect(dialog(page)).toBeHidden();
  await expect(button(page, 'Switch connection')).toContainText('Gamma shop');
  await expect(item(page, 'Gamma shop')).toHaveAttribute('aria-selected', 'true');
  // Back where the keys were.
  await expect(editor(page)).toBeFocused();

  // Esc leaves everything as it was, and the next time starts empty.
  await goTo(page, 'alpha');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(editor(page)).toBeFocused();
  await expect(button(page, 'Switch connection')).toContainText('Gamma shop');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(search(page)).toHaveValue('');
});

test('what was read is read again after a refresh, and the keys are only the workbench’s', async ({
  page,
  request,
  server,
  databases,
}) => {
  await databases.query('sqlite', 'DROP TABLE IF EXISTS goto_later');
  await post(request, server, API_PATHS.connections, { name: 'Shop', ...connectionTo('sqlite', databases) });
  await page.goto(server.url);
  await expect(button(page, 'Workbench')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(dialog(page)).toBeHidden();

  await button(page, 'Workbench').click();
  await button(page, 'Connect Shop').click();
  await expect(item(page, TABLE)).toBeVisible();
  // The field in the top bar opens it too.
  await button(page, 'Go to').click();
  await search(page).fill('goto_');
  await expect(options(page)).toHaveText([`${TABLE}Shop · main`]);
  await page.keyboard.press('Escape');

  await databases.query('sqlite', 'CREATE TABLE goto_later (id INTEGER)');
  const forgotten = page.waitForResponse((res) => res.url().endsWith(API_PATHS.explorerCache));
  await button(page, 'Refresh').click();
  await forgotten;
  await goTo(page, 'goto_');
  await expect(options(page)).toHaveText(['goto_laterShop · main', `${TABLE}Shop · main`]);
  await databases.query('sqlite', 'DROP TABLE goto_later');
});
