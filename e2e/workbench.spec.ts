import { randomBytes } from 'node:crypto';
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

/** A table with one of everything it can have, a view of it, and what else the Engine holds. */
async function furnish(engine: Engine, databases: WorkerDatabases) {
  const sql = (statement: string) => databases.query(engine, statement);
  const mysqlLike = engine === 'mysql' || engine === 'mariadb';
  await sql('CREATE TABLE IF NOT EXISTS wbo_parents (id INTEGER NOT NULL PRIMARY KEY)');
  await sql(`CREATE TABLE IF NOT EXISTS wbo_items (id INTEGER NOT NULL PRIMARY KEY, parent_id INTEGER,
    code VARCHAR(20), CONSTRAINT wbo_code UNIQUE (code),
    CONSTRAINT wbo_parent FOREIGN KEY (parent_id) REFERENCES wbo_parents (id),
    CONSTRAINT wbo_positive CHECK (id > 0))`);
  const views = await sql(
    engine === 'sqlite'
      ? `SELECT name FROM sqlite_schema WHERE name = 'wbo_view'`
      : `SELECT table_name FROM information_schema.views WHERE table_name = 'wbo_view'
          AND table_schema = '${engine === 'postgresql' ? 'public' : databases.name}'`,
  );
  if (views.length) return;
  await sql('CREATE INDEX wbo_by_parent ON wbo_items (parent_id, code)');
  if (engine === 'postgresql') {
    await sql(`CREATE FUNCTION wbo_keep() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'`);
    await sql('CREATE TRIGGER wbo_audit AFTER UPDATE ON wbo_items FOR EACH ROW EXECUTE FUNCTION wbo_keep()');
  } else {
    const body = mysqlLike ? 'SET @seen = 1' : 'BEGIN SELECT 1; END';
    await sql(`CREATE TRIGGER wbo_audit AFTER UPDATE ON wbo_items FOR EACH ROW ${body}`);
  }
  if (mysqlLike) {
    await sql('CREATE FUNCTION wbo_total(p INT) RETURNS INT DETERMINISTIC RETURN p');
    await sql('CREATE EVENT wbo_tidy ON SCHEDULE EVERY 1 DAY DISABLE DO DELETE FROM wbo_items');
  }
  // Last: it says that the rest is there.
  await sql('CREATE VIEW wbo_view AS SELECT id FROM wbo_items');
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: a table's structure, and what else the schema holds`, async ({
    page,
    request,
    server,
    databases,
  }) => {
    await furnish(engine, databases);
    await save(request, server, { name: 'Shop', ...connectionTo(engine, databases) });
    await openWorkbench(page, server);
    await button(page, 'Connect Shop').click();
    if (engine !== 'sqlite') await answer(page, /^Password for /, databases[engine].password);

    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const described = (name: string, meta: string | RegExp) =>
      expect(item(page, name)).toHaveAccessibleDescription(meta);

    await item(page, 'wbo_items').dblclick();
    await expect(item(page, 'columns')).toHaveAttribute('aria-expanded', 'true');
    await described('code', /varchar\(20\) · null|character varying\(20\) · null/i);
    for (const folder of ['keys', 'foreign keys', 'indexes', 'checks', 'triggers']) {
      await expect(item(page, folder)).toHaveAttribute('aria-expanded', 'false');
      await item(page, folder).dblclick();
    }
    await described(engine === 'postgresql' ? 'wbo_items_pkey' : 'PRIMARY', 'PRIMARY (id)');
    await expect(
      tree(page).getByRole('treeitem').filter({ hasText: '(parent_id) → wbo_parents.id' }),
    ).toBeVisible();
    await described('wbo_by_parent', /\(parent_id, code\)$/);
    await described('wbo_positive', /id.*> ?0/);
    await described('wbo_audit', 'AFTER UPDATE');
    await item(page, 'wbo_items').dblclick();
    await expect(item(page, 'columns')).toBeHidden();

    await item(page, 'views').dblclick();
    await expect(item(page, 'wbo_view')).toBeVisible();

    // Only what the Engine has.
    const has = {
      routines: engine !== 'sqlite',
      events: mysqlLike,
      'users & grants': engine !== 'sqlite',
    };
    for (const [folder, there] of Object.entries(has)) {
      await expect(item(page, folder)).toHaveCount(there ? 1 : 0);
    }
    if (engine === 'postgresql') {
      await item(page, 'routines').dblclick();
      await described('wbo_keep', 'function () → trigger');
    }
    if (mysqlLike) {
      await item(page, 'routines').dblclick();
      await described('wbo_total', /^function \(p int(\(11\))?\) → int(\(11\))?$/);
      await item(page, 'events').dblclick();
      await described('wbo_tidy', 'EVERY 1 DAY');
    }
    if (engine !== 'sqlite') {
      await item(page, 'users & grants').dblclick();
      await expect(item(page, mysqlLike ? 'root@%' : 'postgres')).toBeVisible();
    }
  });
}

test('what may not be listed is said in place, and the rest of the tree works', async ({
  page,
  request,
  server,
  databases,
}) => {
  // Users belong to the server, which every run shares.
  const user = `wb_${randomBytes(6).toString('hex')}`;
  const password = 'Agentable-1';
  await databases.query('mariadb', `CREATE USER '${user}'@'%' IDENTIFIED BY '${password}'`);
  try {
    await databases.query('mariadb', `GRANT SELECT ON ${databases.name}.* TO '${user}'@'%'`);
    await save(request, server, { name: 'Shop', ...connectionTo('mariadb', databases), user });
    await openWorkbench(page, server);
    await button(page, 'Connect Shop').click();
    await answer(page, /^Password for /, password);

    await expect(item(page, 'users & grants')).toHaveAccessibleDescription('not listed');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await item(page, 'users & grants').dblclick();
    await expect(page.getByRole('alert').filter({ hasText: 'SELECT command denied' })).toBeVisible();
    await item(page, TABLE).dblclick();
    await expect(item(page, 'columns')).toBeVisible();
    await expect(item(page, 'id')).toBeVisible();
  } finally {
    await databases.query('mariadb', `DROP USER IF EXISTS '${user}'@'%'`);
  }
});

const details = (page: Page) => page.getByRole('region', { name: 'Details' });
const ddl = (page: Page) => details(page).getByRole('region', { name: 'DDL' });

async function connectShop(
  page: Page,
  request: APIRequestContext,
  server: TestServer,
  engine: Engine,
  databases: WorkerDatabases,
) {
  await save(request, server, { name: 'Shop', ...connectionTo(engine, databases) });
  await openWorkbench(page, server);
  await button(page, 'Connect Shop').click();
  if (engine !== 'sqlite') await answer(page, /^Password for /, databases[engine].password);
  await expect(item(page, TABLE)).toBeVisible();
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: the selected object is detailed, with its DDL`, async ({
    page,
    request,
    server,
    databases,
  }) => {
    await furnish(engine, databases);
    await connectShop(page, request, server, engine, databases);

    await item(page, 'wbo_items').click();
    await expect(details(page).getByRole('heading', { name: 'wbo_items' })).toBeVisible();
    // The first of what is counted: its columns.
    await expect(details(page).getByRole('definition').first()).toHaveText('3');
    await expect(ddl(page)).toContainText(/CREATE TABLE .*wbo_items/);
    await expect(ddl(page)).toContainText('wbo_parent');

    await item(page, 'wbo_items').dblclick();
    await item(page, 'code').click();
    await expect(details(page).getByRole('heading', { name: 'wbo_items.code' })).toBeVisible();
    await expect(details(page)).toContainText('UNIQUE');
    await expect(details(page)).toContainText('DDL of wbo_items');
    await item(page, 'triggers').dblclick();
    await item(page, 'wbo_audit').click();
    await expect(ddl(page)).toContainText(/CREATE .*TRIGGER .?wbo_audit/);

    await item(page, 'views').dblclick();
    await item(page, 'wbo_view').click();
    await expect(ddl(page)).toContainText(/CREATE .*VIEW .*wbo_view/);
  });
}

test('the filter narrows the tree to the tables that match', async ({ page, request, server, databases }) => {
  await furnish('sqlite', databases);
  await connectShop(page, request, server, 'sqlite', databases);
  const filter = page.getByRole('searchbox', { name: 'Filter' });
  // What is closed opens for the filter.
  await item(page, 'main').click();
  await page.keyboard.press('ArrowLeft');
  await expect(item(page, TABLE)).toBeHidden();

  await filter.fill('WBO_P');
  await expect(item(page, 'wbo_parents')).toBeVisible();
  await expect(item(page, TABLE)).toBeHidden();
  await expect(item(page, 'wbo_items')).toBeHidden();
  await expect(item(page, 'views')).toBeHidden();
  await expect(item(page, 'tables')).toHaveAccessibleDescription('1');

  // Views and the other objects match too.
  await filter.fill('WBO_VIEW');
  await expect(item(page, 'wbo_view')).toBeVisible();
  await expect(item(page, 'wbo_parents')).toBeHidden();

  await filter.fill('no such table');
  await expect(item(page, 'main')).toBeHidden();
  await expect(tree(page)).toContainText('Nothing matches');

  await filter.fill('');
  await expect(item(page, 'main')).toHaveAttribute('aria-expanded', 'false');
});

test('refresh reads again, and collapse closes the tree', async ({ page, request, server, databases }) => {
  await connectShop(page, request, server, 'sqlite', databases);
  await item(page, TABLE).click();
  await expect(ddl(page)).toContainText('id INTEGER');

  await databases.query('sqlite', `ALTER TABLE ${TABLE} ADD COLUMN wbr_note TEXT`);
  await databases.query('sqlite', 'CREATE TABLE wbr_later (id INTEGER)');
  try {
    await button(page, 'Refresh').click();
    await expect(item(page, 'wbr_later')).toBeVisible();
    await expect(ddl(page)).toContainText('wbr_note');
  } finally {
    await databases.query('sqlite', 'DROP TABLE wbr_later');
    await databases.query('sqlite', `ALTER TABLE ${TABLE} DROP COLUMN wbr_note`);
  }

  await button(page, 'Collapse all').click();
  await expect(item(page, 'Shop')).toHaveAttribute('aria-expanded', 'false');
  await expect(item(page, 'main')).toBeHidden();
  await expect(details(page)).toBeHidden();
  await item(page, 'Shop').click();
  await expect(details(page)).toContainText('Writes');
  await item(page, 'Shop').press('ArrowRight');
  await expect(item(page, TABLE)).toBeVisible();
});
