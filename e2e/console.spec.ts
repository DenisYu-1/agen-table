import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { ENGINES } from '../test/engines.ts';
import { button, connectionTo, editor, expect, NAMES, status, tabs, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'console_orders';

test.beforeAll(async ({ databases }) => {
  for (const engine of ENGINES) {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `CREATE TABLE ${TABLE} (id BIGINT, note VARCHAR(20))`);
    await databases.query(engine, `INSERT INTO ${TABLE} VALUES (9223372036854775807, NULL), (2, 'two')`);
  }
});
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
});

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

const grid = (page: Page) => page.getByRole('table', { name: 'Result' });
const cells = (page: Page) => grid(page).locator('tbody td:not(.rn)');

/** Replaces the text of the Console and runs it with the keyboard. */
async function run(page: Page, sql: string) {
  await editor(page).fill(sql);
  await editor(page).press('ControlOrMeta+Enter');
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: run a query and a write in a Console`, async ({ page, request, server, databases }) => {
    await save(request, server, { name: 'Shop', ...connectionTo(engine, databases) });
    await openWorkbench(page, server);
    await button(page, 'New console').click();
    await expect(editor(page)).toBeFocused();

    await run(page, `SELECT id, note, id FROM ${TABLE} ORDER BY id`);
    if (engine !== 'sqlite') {
      const dialog = page.getByRole('dialog', { name: /^Password for / });
      await dialog.getByLabel('Password').fill(databases[engine].password);
      await dialog.getByRole('button', { name: 'Connect' }).click();
    }
    await expect(status(page)).toHaveText(/^2 rows · \d+ ms$/);
    await expect(grid(page).locator('thead th:not(.rn)')).toHaveText(['id', 'note', 'id']);
    await expect(cells(page)).toHaveText(['2', 'two', '2', '9223372036854775807', 'NULL', '9223372036854775807']);
    await expect(page.getByRole('contentinfo')).toContainText(`Shop · ${NAMES[engine]} `);

    await editor(page).fill(`UPDATE ${TABLE} SET note = 'two' WHERE id = 2`);
    await button(page, 'Run').click();
    await expect(status(page)).toHaveText(/^1 row affected · \d+ ms$/);
    await expect(grid(page)).toBeHidden();

    await run(page, 'SELECT * FROM nowhere_at_all');
    await expect(page.getByRole('alert')).toContainText('nowhere_at_all');
    await expect(status(page)).toHaveText(/^Failed · \d+ ms$/);
  });
}

test('runs the statement under the cursor, or the selection', async ({ page, request, server, databases }) => {
  await save(request, server, { name: 'Shop', ...connectionTo('sqlite', databases) });
  await openWorkbench(page, server);
  await button(page, 'New console').click();

  // The cursor is at the end, on the last statement's line.
  await run(page, "SELECT 'first';\nSELECT 'second';");
  await expect(cells(page)).toHaveText(['second']);
  await editor(page).press('ArrowUp');
  await editor(page).press('ControlOrMeta+Enter');
  await expect(cells(page)).toHaveText(['first']);

  await editor(page).press('ControlOrMeta+a');
  await editor(page).press('ControlOrMeta+Enter');
  const statements = page.getByRole('group', { name: 'Statements' });
  await expect(statements.getByRole('button')).toHaveText(['1', '2']);
  await expect(cells(page)).toHaveText(['second']);
  await statements.getByRole('button', { name: 'Statement 1' }).click();
  await expect(cells(page)).toHaveText(['first']);
});

test('stops at the first error, points at it and lists what ran', async ({ page, request, server, databases }) => {
  await save(request, server, { name: 'Shop', ...connectionTo('postgresql', databases) });
  await openWorkbench(page, server);
  await button(page, 'New console').click();

  await editor(page).fill("SELECT 'one';\nSELECT\n  'two' FROM FROM;\nSELECT 'three';");
  await editor(page).press('ControlOrMeta+a');
  await editor(page).press('ControlOrMeta+Enter');
  const dialog = page.getByRole('dialog', { name: /^Password for / });
  await dialog.getByLabel('Password').fill(databases.postgresql.password);
  await dialog.getByRole('button', { name: 'Connect' }).click();

  await expect(page.getByRole('alert')).toContainText(/^Line 3, column 14: syntax error at or near "FROM"/);
  await expect(status(page)).toHaveText(/^Failed · \d+ ms$/);
  const statements = page.getByRole('group', { name: 'Statements' });
  await expect(statements.getByRole('button')).toHaveText(['1', '2']);
  await statements.getByRole('button', { name: 'Statement 1' }).click();
  await expect(cells(page)).toHaveText(['one']);

  await page.getByRole('tab', { name: 'Messages' }).click();
  const messages = page.getByRole('log', { name: 'Messages' }).locator('p');
  await expect(messages).toHaveText([
    /^\[\d\d:\d\d:\d\d\] \S+> SELECT 'one'$/,
    /\] 1 row · \d+ ms$/,
    /> SELECT\n {2}'two' FROM FROM$/,
    /\] Line 3, column 14: syntax error/,
    /\] 1 statement not run$/,
  ]);

  // The cursor is where the fault is.
  await editor(page).focus();
  await page.keyboard.type('*');
  await expect(editor(page)).toContainText("'two' FROM *FROM;");
});

test('keeps several Consoles, each with its Connection, text, result and session', async ({
  page,
  request,
  server,
  databases,
}) => {
  const lite = connectionTo('sqlite', databases);
  await save(request, server, { name: 'Shop', ...lite, color: 'green' });
  await save(request, server, { name: 'Live', ...lite, color: 'red', tier: 'production', readOnly: true });
  await openWorkbench(page, server);

  await button(page, 'New console').click();
  await run(page, "SELECT 'in shop'");
  await expect(cells(page)).toHaveText(['in shop']);

  await button(page, 'Switch connection').click();
  await page.getByRole('group', { name: 'Connections' }).getByRole('button', { name: /^Live/ }).click();
  await page.keyboard.press('ControlOrMeta+Shift+L');
  await expect(tabs(page)).toHaveText(['console Shop', 'console 2 Live']);
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs(page).nth(1).locator('..')).toHaveAttribute('data-color', 'red');
  // Each tab's background is washed with its own Connection's color, whichever is selected.
  const backgrounds = () =>
    tabs(page).evaluateAll((all) => all.map((tab) => getComputedStyle(tab.parentElement!).backgroundColor));
  const [shop, live] = await backgrounds();
  expect(shop).not.toBe('rgba(0, 0, 0, 0)');
  expect(live).not.toBe(shop);
  await expect(editor(page)).toHaveText('');
  await run(page, `DELETE FROM ${TABLE}`);
  await expect(page.getByRole('alert')).toContainText(/read only/i);

  await tabs(page).nth(0).click();
  await expect(editor(page)).toHaveText("SELECT 'in shop'");
  await expect(cells(page)).toHaveText(['in shop']);
  await expect(page.locator('.envbar')).toHaveAttribute('data-color', 'green');
  await expect(button(page, 'Switch connection')).toContainText('Shop');

  // A trip to another page loses nothing.
  await button(page, 'Settings').click();
  await expect(tabs(page)).toHaveCount(0);
  await expect(editor(page)).toBeHidden();
  await button(page, 'Back to workbench').click();
  await expect(cells(page)).toHaveText(['in shop']);

  const closed = page.waitForRequest((sent) => sent.method() === 'DELETE' && sent.url().includes(API_PATHS.consoles));
  await button(page, 'Close console').click();
  await closed;
  await expect(tabs(page)).toHaveText(['console 2 Live']);
  await button(page, 'Close console 2').click();
  await expect(page.getByRole('heading', { name: 'Nothing open' })).toBeVisible();
});

test('highlights SQL in the dialect of the Engine', async ({ page, request, server, databases }) => {
  await save(request, server, { name: 'Shop', ...connectionTo('mysql', databases) });
  await openWorkbench(page, server);
  await button(page, 'New console').click();
  await editor(page).fill('SELECT 1 # note');
  const weight = (text: string) =>
    editor(page)
      .getByText(text, { exact: true })
      .evaluate((element) => getComputedStyle(element).fontWeight);
  await expect.poll(() => weight('SELECT')).toBe('600');
  // `#` begins a comment in MySQL: one token, to the end of the line.
  await expect(editor(page).getByText('# note', { exact: true })).toBeVisible();
});

const plan = (page: Page) => page.getByRole('list', { name: 'Plan' });

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: explain the statement under the cursor as a tree, without running it`, async ({
    page,
    request,
    server,
    databases,
  }) => {
    await save(request, server, { name: 'Shop', ...connectionTo(engine, databases) });
    await openWorkbench(page, server);
    await button(page, 'New console').click();

    await editor(page).fill(`SELECT 1;\nDELETE FROM ${TABLE} WHERE id = 2`);
    await button(page, 'Explain').click();
    if (engine !== 'sqlite') {
      const dialog = page.getByRole('dialog', { name: /^Password for / });
      await dialog.getByLabel('Password').fill(databases[engine].password);
      await dialog.getByRole('button', { name: 'Connect' }).click();
    }
    await expect(page.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true');
    await expect(status(page)).toHaveText(/^Plan · \d+ ms$/);
    await expect(plan(page)).toContainText(TABLE);

    // A step's own steps are listed inside it.
    await editor(page).fill(`SELECT id FROM ${TABLE} UNION SELECT id FROM ${TABLE}`);
    await button(page, 'Explain').click();
    await expect(plan(page).locator('li li').first()).toBeVisible();

    await run(page, `SELECT id FROM ${TABLE} ORDER BY id`);
    await expect(cells(page)).toHaveText(['2', '9223372036854775807']);

    await editor(page).fill('SELECT * FROM nowhere_at_all');
    await button(page, 'Explain').click();
    await expect(page.getByRole('alert')).toContainText('nowhere_at_all');
    await expect(status(page)).toHaveText('Failed');
    await expect(plan(page)).toBeHidden();
  });
}


for (const engine of ['mysql', 'mariadb', 'postgresql'] as const) {
  test(`${NAMES[engine]}: a Console switches to another database, and keeps it`, async ({
    page,
    request,
    server,
    databases,
  }) => {
    const other = `${databases.name}_other`;
    await databases.query(engine, `CREATE DATABASE ${other}`);
    try {
      await save(request, server, { name: 'Shop', ...connectionTo(engine, databases) });
      await openWorkbench(page, server);
      await button(page, 'New console').click();

      const current = `SELECT ${engine === 'postgresql' ? 'current_database()' : 'DATABASE()'}`;
      const password = async () => {
        const dialog = page.getByRole('dialog', { name: /^Password for / });
        await dialog.getByLabel('Password').fill(databases[engine].password);
        await dialog.getByRole('button', { name: 'Connect' }).click();
      };
      /** The password was kept by then, or is asked for again, before `answered` shows. */
      const passwordIfAsked = async (answered: Locator) => {
        await expect(answered.first().or(page.getByRole('dialog', { name: /^Password for / }))).toBeVisible();
        if (!(await answered.first().isVisible())) await password();
      };
      const pick = async (name: string) => {
        await page.getByRole('button', { name: /^Database/ }).click();
        await page.getByRole('menuitemradio', { name, exact: true }).click();
      };

      // Listing connects, so it asks what connecting needs.
      await page.getByRole('button', { name: /^Database/ }).click();
      await password();
      await page.getByRole('menuitemradio', { name: other, exact: true }).click();
      await run(page, current);
      await expect(cells(page)).toHaveText([other]);

      // A transaction is not left behind without asking.
      await button(page, 'Manual').click();
      await run(page, current);
      await expect(page.getByRole('status', { name: 'Transaction' })).toBeVisible();
      await page.getByRole('button', { name: /^Database/ }).click();
      const menu = page.getByRole('menuitemradio', { name: databases.name, exact: true });
      await passwordIfAsked(menu);
      await menu.click();
      const ask = page.getByRole('dialog', { name: `Switch to ${databases.name}?` });
      await ask.getByRole('button', { name: 'Keep database' }).click();
      await expect(page.getByRole('status', { name: 'Transaction' })).toBeVisible();
      await pick(databases.name);
      await ask.getByRole('button', { name: 'Roll back and switch' }).click();
      await expect(page.getByRole('status', { name: 'Transaction' })).toBeHidden();
      await expect(page.getByRole('button', { name: `Database ${databases.name}` })).toBeVisible();

      await pick(other);
      await expect(page.getByRole('button', { name: `Database ${other}` })).toBeVisible();
      await page.reload();
      await page.getByRole('button', { name: 'Workbench', exact: true }).click();
      await expect(page.getByRole('button', { name: `Database ${other}` })).toBeVisible();
      await run(page, current);
      await passwordIfAsked(cells(page));
      await expect(cells(page)).toHaveText([other]);
    } finally {
      await databases.query(engine, `DROP DATABASE ${other}${engine === 'postgresql' ? ' WITH (FORCE)' : ''}`);
    }
  });
}

for (const engine of ['mysql', 'postgresql'] as const) {
  test(`${NAMES[engine]}: a picked database goes into the confirmation and History`, async ({
    page,
    request,
    server,
    databases,
  }) => {
    const other = `${databases.name}_other`;
    await databases.query(engine, `CREATE DATABASE ${other}`);
    try {
      // MySQL: a Connection may name no database, and a Console can go back to that.
      const connection = { ...connectionTo(engine, databases), ...(engine === 'mysql' && { database: undefined }) };
      await save(request, server, { name: 'Shop', ...connection, confirmWrites: 'always' });
      await openWorkbench(page, server);
      await button(page, 'New console').click();

      const dialog = page.getByRole('dialog', { name: /^Password for / });
      const password = async () => {
        await dialog.getByLabel('Password').fill(databases[engine].password);
        await dialog.getByRole('button', { name: 'Connect' }).click();
      };
      const picker = page.getByRole('button', { name: /^Database/ });
      const menu = page.getByRole('menu', { name: 'Databases' });
      const option = (name: string) => menu.getByRole('menuitemradio', { name, exact: true });
      await picker.click();
      await password();
      await option(other).click();

      await run(page, 'CREATE TABLE made (id INTEGER)');
      const confirm = page.getByRole('dialog', { name: 'Run this write?' });
      await expect(confirm.or(dialog)).toBeVisible();
      if (await dialog.isVisible()) await password();
      await expect(confirm).toContainText(`On Shop· ${other}`);
      await confirm.getByRole('button', { name: 'Run' }).click();
      await expect(status(page)).toHaveText(/^(Done|0 rows affected)/);

      // Back to the Connection's own, then the entry of History opens on the database it ran on.
      await picker.click();
      if (await dialog.isVisible()) await password();
      await option(engine === 'mysql' ? 'No database' : databases.name).click();
      await expect(picker).toHaveAccessibleName(engine === 'mysql' ? 'Database' : `Database ${databases.name}`);
      await button(page, 'History').click();
      await page.getByRole('list', { name: 'History' }).getByRole('button').first().click();
      await expect(page.getByRole('button', { name: `Database ${other}` })).toBeVisible();
    } finally {
      await databases.query(engine, `DROP DATABASE ${other}${engine === 'postgresql' ? ' WITH (FORCE)' : ''}`);
    }
  });
}

test('PostgreSQL: a Connection that names no database is on the one of its user', async ({
  page,
  request,
  server,
  databases,
}) => {
  await save(request, server, { name: 'Shop', ...connectionTo('postgresql', databases), database: undefined });
  await openWorkbench(page, server);
  await button(page, 'New console').click();
  const { user, password } = databases.postgresql;
  const picker = page.getByRole('button', { name: `Database ${user}` });
  await button(page, 'Manual').click();
  await run(page, 'SELECT 1');
  const dialog = page.getByRole('dialog', { name: /^Password for / });
  await dialog.getByLabel('Password').fill(password);
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('status', { name: 'Transaction' })).toBeVisible();
  await picker.click();
  const own = page.getByRole('menuitemradio', { name: user, exact: true });
  await expect(own.or(dialog)).toBeVisible();
  if (await dialog.isVisible()) {
    await dialog.getByLabel('Password').fill(password);
    await dialog.getByRole('button', { name: 'Connect' }).click();
  }
  await expect(own).toBeChecked();
  // Picking it is not a switch: the transaction stays, and nothing is asked.
  await own.click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('status', { name: 'Transaction' })).toBeVisible();
});

test('the password typed for the list of databases does not follow the Connection elsewhere', async ({
  page,
  request,
  server,
  databases,
}) => {
  const connection = { name: 'Shop', ...connectionTo('postgresql', databases) };
  const headers = { [TOKEN_HEADER]: server.token };
  const saved = await request.post(server.origin + API_PATHS.connections, { headers, data: connection });
  const { id } = (await saved.json()) as { id: string };
  await openWorkbench(page, server);
  await button(page, 'New console').click();
  await page.getByRole('button', { name: /^Database/ }).click();
  const dialog = page.getByRole('dialog', { name: /^Password for / });
  await dialog.getByLabel('Password').fill(databases.postgresql.password);
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('menu', { name: 'Databases' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The same server by another name: for Agentable, another place to send a password to.
  const moved = await request.put(`${server.origin}${API_PATHS.connections}/${id}`, {
    headers,
    data: { ...connection, host: 'localhost' },
  });
  expect(moved.ok()).toBe(true);
  await run(page, 'SELECT 1');
  await expect(dialog).toBeVisible();
});
