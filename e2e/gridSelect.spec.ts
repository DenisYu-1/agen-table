import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, expect, item, NAMES, test, type TestServer } from './fixtures.ts';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg2_items';
const PARENTS = 'dg2_parents';
const DOC = '{"a":[1,2],"b":null}';

test.beforeAll(async ({ databases }) => {
  for (const engine of ENGINES) {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `DROP TABLE IF EXISTS ${PARENTS}`);
    await databases.query(engine, `CREATE TABLE ${PARENTS} (id INTEGER PRIMARY KEY, label VARCHAR(20))`);
    await databases.query(engine, `INSERT INTO ${PARENTS} VALUES (1, 'one'), (2, 'two')`);
    await databases.query(
      engine,
      `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name VARCHAR(20) NOT NULL, doc TEXT, parent_id INTEGER, FOREIGN KEY (parent_id) REFERENCES ${PARENTS} (id))`,
    );
    await databases.query(
      engine,
      `INSERT INTO ${TABLE} VALUES (1, 'alpha', '${DOC}', 2), (2, 'beta', NULL, NULL), (3, 'gamma', 'plain', 1)`,
    );
  }
});
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `DROP TABLE IF EXISTS ${PARENTS}`);
  }
});

const grid = (page: Page, table = TABLE) => page.getByRole('table', { name: `Rows of ${table}` });
const cell = (page: Page, row: number, col: number) => grid(page).locator(`td[data-r="${row}"][data-c="${col}"]`);
const cursor = (page: Page) => grid(page).locator('td.cur');
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

async function openTable(page: Page, server: TestServer, engine: Engine, databases: WorkerDatabases, table = TABLE) {
  const saved = await page.request.post(server.origin + API_PATHS.connections, {
    headers: { [TOKEN_HEADER]: server.token },
    data: { name: 'Shop', ...connectionTo(engine, databases) },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'Connect Shop').click();
  if (engine !== 'sqlite') {
    const dialog = page.getByRole('dialog', { name: /^Password for / });
    await dialog.getByLabel('Password').fill(databases[engine].password);
    await dialog.getByRole('button', { name: 'Connect' }).click();
  }
  await item(page, table).dblclick();
  await expect(grid(page, table)).toBeVisible();
  await expect(grid(page, table).locator('td[data-r="0"][data-c="0"]')).toBeVisible();
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: select, copy, inspect a value and follow a foreign key`, async ({ page, server, databases }) => {
    await openTable(page, server, engine, databases);

    // Keys move the cursor.
    await cell(page, 0, 0).click();
    await expect(cursor(page)).toHaveAttribute('data-r', '0');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await expect(cursor(page)).toHaveAttribute('data-r', '1');
    await expect(cursor(page)).toHaveAttribute('data-c', '1');
    await page.keyboard.press('Tab');
    await expect(cursor(page)).toHaveAttribute('data-c', '2');
    await page.keyboard.press('End');
    await expect(cursor(page)).toHaveAttribute('data-c', '3');
    await page.keyboard.press('Home');
    await expect(cursor(page)).toHaveAttribute('data-c', '0');
    await page.keyboard.press('PageDown');
    await expect(cursor(page)).toHaveAttribute('data-r', '2');
    await page.keyboard.press('PageUp');
    await expect(cursor(page)).toHaveAttribute('data-r', '0');

    // Shift extends a range, and Copy writes it as tab-separated text.
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(grid(page).locator('td[data-selected]')).toHaveCount(4);
    await page.keyboard.press('ControlOrMeta+c');
    expect(await clipboard(page)).toBe('1\talpha\n2\tbeta');

    // A row number takes the row, with its NULLs as nothing.
    await grid(page).locator('td.rn[data-r="1"]').click();
    await page.keyboard.press('ControlOrMeta+c');
    expect(await clipboard(page)).toBe('2\tbeta\t\t');
    await grid(page).locator('td.rn[data-r="0"]').click();
    await grid(page).locator('td.rn[data-r="2"]').click({ modifiers: ['Shift'] });
    await page.keyboard.press('ControlOrMeta+c');
    // A value with quotes is quoted, as a spreadsheet reads it.
    expect(await clipboard(page)).toBe(`1\talpha\t"${DOC.replaceAll('"', '""')}"\t2\n2\tbeta\t\t\n3\tgamma\tplain\t1`);

    // The value panel formats JSON and lists the column's constraints.
    await button(page, 'Value').click();
    await cell(page, 0, 2).click();
    const panel = page.getByRole('region', { name: 'Value panel' });
    await expect(panel.getByLabel('Value', { exact: true })).toHaveText(JSON.stringify(JSON.parse(DOC), null, 2));
    await cell(page, 0, 1).click();
    await expect(panel.getByLabel('Constraints').getByText('NOT NULL')).toBeVisible();
    await cell(page, 1, 2).click();
    await expect(panel.getByLabel('Value', { exact: true })).toHaveText('NULL');

    // Following a foreign key opens the referenced table, filtered to that row.
    await cell(page, 0, 3).click();
    await expect(panel.getByLabel('Constraints').getByText(`Foreign key to`)).toContainText(PARENTS);
    await page.keyboard.press('ControlOrMeta+Enter');
    const followed = page.getByRole('region', { name: `Table ${PARENTS}` });
    await expect(grid(page, PARENTS)).toBeVisible();
    await expect(followed.getByLabel('WHERE')).toHaveValue(/id.* = '2'/);
    await expect(grid(page, PARENTS).locator('tbody td:not(.rn)')).toHaveText(['2', 'two']);
    await expect(followed.getByRole('status', { name: 'Row count' })).toHaveText('1 row');

    // A NULL points at nothing.
    await page.getByRole('tab', { name: new RegExp(TABLE) }).click();
    await cell(page, 1, 3).click();
    await expect(panel.getByRole('button', { name: 'Follow foreign key' })).toHaveCount(0);
    await cell(page, 2, 3).click();
    await panel.getByRole('button', { name: 'Follow foreign key' }).click();
    // It is a second tab, for another row.
    await expect(grid(page, PARENTS).locator('tbody td:not(.rn):visible')).toHaveText(['1', 'one']);
  });

  test(`${NAMES[engine]}: a selected foreign key cell has a shortcut to the row it points at`, async ({ page, server, databases }) => {
    await openTable(page, server, engine, databases);
    // A NULL points at nothing.
    await cell(page, 1, 3).click();
    await expect(cell(page, 1, 3).getByRole('button', { name: 'Follow foreign key' })).toHaveCount(0);
    // Only the selected cell shows it, and the one the mouse is over.
    await cell(page, 0, 3).click();
    await expect(cell(page, 2, 3).getByRole('button', { name: 'Follow foreign key' })).toBeHidden();
    await cell(page, 2, 3).hover();
    await expect(cell(page, 2, 3).getByRole('button', { name: 'Follow foreign key' })).toBeVisible();
    await cell(page, 0, 3).hover();
    await cell(page, 0, 3).getByRole('button', { name: 'Follow foreign key' }).click();
    const followed = page.getByRole('region', { name: `Table ${PARENTS}` });
    await expect(followed.getByLabel('WHERE')).toHaveValue(/id.* = '2'/);
    await expect(grid(page, PARENTS).locator('tbody td:not(.rn)')).toHaveText(['2', 'two']);

    // Ctrl/Cmd+click does the same.
    await page.getByRole('tab', { name: new RegExp(TABLE) }).click();
    await cell(page, 2, 3).click({ modifiers: ['ControlOrMeta'] });
    await expect(grid(page, PARENTS).locator('tbody td:not(.rn):visible')).toHaveText(['1', 'one']);
  });
}

test('the value panel shows binary as hex', async ({ page, server, databases }) => {
  await databases.query('sqlite', 'DROP TABLE IF EXISTS dg2_bin');
  await databases.query('sqlite', 'CREATE TABLE dg2_bin (id INTEGER PRIMARY KEY, data BLOB)');
  await databases.query('sqlite', "INSERT INTO dg2_bin VALUES (1, x'00ff10')");
  try {
    await openTable(page, server, 'sqlite', databases, 'dg2_bin');
    await button(page, 'Value').click();
    await grid(page, 'dg2_bin').locator('td[data-r="0"][data-c="1"]').click();
    await expect(page.getByRole('region', { name: 'Value panel' }).getByLabel('Value', { exact: true })).toHaveText('00 ff 10');
  } finally {
    await databases.query('sqlite', 'DROP TABLE IF EXISTS dg2_bin');
  }
});
