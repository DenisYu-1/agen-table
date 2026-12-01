import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { APIRequestContext, Page } from '@playwright/test';
import { ENGINES, SSH, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { expect, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const NAMES: Record<Engine, string> = { mysql: 'MySQL', mariadb: 'MariaDB', postgresql: 'PostgreSQL', sqlite: 'SQLite' };
const TABLE = 'wb_orders';

test.beforeAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `CREATE TABLE IF NOT EXISTS ${TABLE} (id INTEGER)`);
});

/** A saved Connection to the worker's database on an Engine. */
function connectionTo(engine: Engine, databases: WorkerDatabases) {
  if (engine === 'sqlite') return { engine, file: databases.sqlite.file };
  const { host, port, user, database } = databases[engine];
  return { engine, host, port, user, database };
}

async function save(request: APIRequestContext, server: TestServer, connection: object) {
  const res = await request.post(server.origin + API_PATHS.connections, {
    headers: { [TOKEN_HEADER]: server.token },
    data: connection,
  });
  expect(res.ok()).toBe(true);
}

async function openWorkbench(page: Page, server: TestServer) {
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
}

const tree = (page: Page) => page.getByRole('tree', { name: 'Database objects' });
const item = (page: Page, name: string) => tree(page).getByRole('treeitem', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const switcher = (page: Page) => button(page, 'Switch connection');
const statusbar = (page: Page) => page.getByRole('contentinfo');

async function answer(page: Page, title: RegExp, password: string) {
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.getByLabel(/^(Password|Passphrase)$/).fill(password);
  await dialog.getByRole('button', { name: 'Connect' }).click();
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: connect, browse to a table, disconnect`, async ({ page, request, server, databases }) => {
    await save(request, server, { name: 'Shop', ...connectionTo(engine, databases) });
    await openWorkbench(page, server);
    await expect(item(page, 'Shop')).toHaveAttribute('aria-expanded', 'false');

    await button(page, 'Connect Shop').click();
    if (engine !== 'sqlite') await answer(page, /^Password for /, databases[engine].password);

    const schema = engine === 'sqlite' ? 'main' : engine === 'postgresql' ? 'public' : databases.name;
    await expect(item(page, schema)).toHaveAttribute('aria-expanded', 'true');
    await expect(item(page, 'tables')).toHaveAttribute('aria-expanded', 'true');
    await expect(item(page, TABLE)).toBeVisible();
    await expect(statusbar(page)).toContainText(`Shop · ${NAMES[engine]} `);

    await item(page, 'tables').dblclick();
    await expect(item(page, TABLE)).toBeHidden();
    await item(page, 'tables').dblclick();
    await expect(item(page, TABLE)).toBeVisible();

    await button(page, 'Disconnect Shop').click();
    await expect(item(page, TABLE)).toBeHidden();
    await expect(item(page, schema)).toBeHidden();
    await expect(button(page, 'Connect Shop')).toBeVisible();
    await expect(statusbar(page)).toContainText('Shop · not connected');
  });
}

test('the tree is walked and connected with the keyboard', async ({ page, request, server, databases }) => {
  await save(request, server, { name: 'Shop', ...connectionTo('sqlite', databases) });
  await openWorkbench(page, server);
  await item(page, 'Shop').focus();
  await page.keyboard.press('ArrowRight');
  await expect(item(page, TABLE)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'main')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(item(page, TABLE)).toBeHidden();
  await page.keyboard.press('ArrowLeft');
  await expect(item(page, 'Shop')).toBeFocused();
});

test('says why it could not connect, and a question can be left unanswered', async ({
  page,
  request,
  server,
  databases,
}) => {
  await save(request, server, { name: 'Lost', engine: 'sqlite', file: `${databases.sqlite.file}.missing` });
  await save(request, server, { name: 'Shop', ...connectionTo('mariadb', databases) });
  await openWorkbench(page, server);

  await button(page, 'Connect Lost').click();
  await expect(page.getByRole('alert')).toHaveText('Lost: there is no such file');
  await expect(button(page, 'Connect Lost')).toBeVisible();

  await button(page, 'Connect Shop').click();
  await page.getByRole('dialog', { name: /^Password for / }).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(button(page, 'Connect Shop')).toBeVisible();

  await button(page, 'Connect Shop').click();
  await answer(page, /^Password for /, 'not it');
  await expect(page.getByRole('alert').filter({ hasText: 'Shop: ' })).toContainText('Access denied');
});

test('asks for the passwords of a tunnel and about its host key', async ({ page, request, server, databases }) => {
  await save(request, server, {
    name: 'Far',
    ...connectionTo('mariadb', databases),
    // As the SSH server reaches it.
    host: 'mariadb',
    port: 3306,
    sshHost: SSH.host,
    sshPort: SSH.port,
    sshUser: SSH.user,
    sshAuth: 'password',
  });
  await openWorkbench(page, server);
  await button(page, 'Connect Far').click();
  await answer(page, /^Password for /, databases.mariadb.password);
  await answer(page, /^SSH password for /, SSH.password);
  await page.getByRole('dialog', { name: 'Unknown SSH host key' }).getByRole('button', { name: 'Trust and connect' }).click();
  await expect(item(page, TABLE)).toBeVisible();
});

test('the top bar switches the current connection, marked with its Tier and color', async ({
  page,
  request,
  server,
  databases,
}) => {
  const lite = connectionTo('sqlite', databases);
  await save(request, server, { name: 'Shop', ...lite, color: 'green' });
  await save(request, server, { name: 'Live', ...lite, tier: 'production', color: 'red' });
  await page.goto(server.url);
  await page.getByRole('list', { name: 'Saved connections' }).getByRole('button', { name: 'Live', exact: true }).click();
  await button(page, 'Open in workbench').click();
  await expect(switcher(page)).toContainText('Live');
  await expect(switcher(page)).toContainText('Production');
  await expect(page.locator('.envbar')).toHaveAttribute('data-color', 'red');

  await switcher(page).click();
  const menu = page.getByRole('group', { name: 'Connections' });
  await expect(menu.getByRole('button', { name: /^Live/ })).toHaveAttribute('aria-current', 'true');
  await menu.getByRole('button', { name: /^Shop/ }).click();
  await expect(menu).toBeHidden();
  await expect(switcher(page)).toContainText('Shop');
  await expect(switcher(page)).toContainText('Local');
  await expect(page.locator('.envbar')).toHaveAttribute('data-color', 'green');
  await expect(item(page, 'Shop')).toHaveAttribute('aria-selected', 'true');
  await expect(statusbar(page)).toContainText('Shop · not connected');

  await switcher(page).click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await switcher(page).click();
  await button(page, 'All connections…').click();
  await expect(page.getByRole('heading', { name: 'All connections' })).toBeVisible();
});

test('the tree is as it was left, and what changed meanwhile is not connected', async ({
  page,
  request,
  server,
  databases,
}) => {
  await save(request, server, { name: 'Shop', ...connectionTo('sqlite', databases) });
  await openWorkbench(page, server);
  await button(page, 'Connect Shop').click();
  await expect(item(page, TABLE)).toBeVisible();

  await button(page, 'Settings').click();
  await button(page, 'Back to workbench').click();
  await expect(item(page, TABLE)).toBeVisible();

  // The page reloaded: the server still has the session.
  await openWorkbench(page, server);
  await expect(item(page, TABLE)).toBeVisible();

  // Renamed, it is the same database; made read only, the session is not what it asks for.
  await button(page, 'Agentable home').click();
  await button(page, 'Edit Shop').click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Store');
  await button(page, 'Save').click();
  await button(page, 'Workbench').click();
  await expect(button(page, 'Disconnect Store')).toBeVisible();
  await expect(item(page, TABLE)).toBeVisible();

  await button(page, 'Agentable home').click();
  await button(page, 'Edit Store').click();
  await page.getByRole('switch', { name: 'Read-only' }).check();
  await button(page, 'Save').click();
  await button(page, 'Workbench').click();
  await expect(button(page, 'Connect Store')).toBeVisible();
  await expect(item(page, TABLE)).toBeHidden();
});
