import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, editor, expect, item, NAMES, test, type TestServer } from './fixtures.ts';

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
const currentRow = (page: Page, table = TABLE) => grid(page, table).locator('tr[aria-current="true"]');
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
    // The row landed on is not made current.
    await expect(currentRow(page, PARENTS)).toHaveCount(0);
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
    // Back in the first table, the row it was followed from is still the Current row.
    await page.getByRole('tab', { name: new RegExp(TABLE) }).click();
    await expect(currentRow(page)).toContainText('gamma');
  });

  test(`${NAMES[engine]}: a selected foreign key cell has a shortcut to the row it points at`, async ({ page, server, databases }) => {
    await openTable(page, server, engine, databases);
    // A NULL points at nothing.
    await cell(page, 1, 3).click();
    await expect(cell(page, 1, 3).getByRole('button', { name: 'Follow foreign key' })).toHaveCount(0);
    // Every non-NULL one shows it, selected or not.
    await expect(cell(page, 2, 3).getByRole('button', { name: 'Follow foreign key' })).toBeVisible();
    await cell(page, 0, 3).getByRole('button', { name: 'Follow foreign key' }).click();
    const followed = page.getByRole('region', { name: `Table ${PARENTS}` });
    await expect(followed.getByLabel('WHERE')).toHaveValue(/id.* = '2'/);
    await expect(grid(page, PARENTS).locator('tbody td:not(.rn)')).toHaveText(['2', 'two']);

    // Ctrl/Cmd+click does the same.
    await page.getByRole('tab', { name: new RegExp(TABLE) }).click();
    await expect(currentRow(page)).toContainText('alpha');
    // The click leaves the cell selected.
    await expect(cell(page, 0, 3)).toHaveClass(/\bcur\b/);
    await cell(page, 2, 3).click({ modifiers: ['ControlOrMeta'] });
    await expect(grid(page, PARENTS).locator('tbody td:not(.rn):visible')).toHaveText(['1', 'one']);
    await expect(currentRow(page, PARENTS)).toHaveCount(0);
    await page.getByRole('tab', { name: new RegExp(TABLE) }).click();
    await expect(currentRow(page)).toContainText('gamma');
    await expect(cell(page, 2, 3)).toHaveClass(/\bcur\b/);
  });
}

test('the Current row follows the cursor, also onto a new row', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases);
  await expect(currentRow(page)).toHaveCount(0);
  await cell(page, 0, 1).click();
  await expect(currentRow(page)).toContainText('alpha');
  await expect(currentRow(page).locator('td.cur')).toHaveText('alpha');
  // Only a look: one cell is copied.
  await page.keyboard.press('ControlOrMeta+c');
  expect(await clipboard(page)).toBe('alpha');

  await page.keyboard.press('ArrowDown');
  await expect(currentRow(page)).toContainText('beta');
  // A range over rows has one Current row, the cursor's.
  await page.keyboard.press('Shift+ArrowDown');
  await expect(grid(page).locator('td[data-selected]')).toHaveCount(2);
  await expect(currentRow(page)).toHaveCount(1);
  await expect(currentRow(page)).toContainText('gamma');

  await button(page, 'Add row').click();
  await grid(page).locator('tr.new td').nth(1).click();
  await expect(currentRow(page)).toHaveCount(1);
  await expect(currentRow(page)).toContainText('DEFAULT');
  // Back on the cell the cursor was on before: the highlight and the toolbar follow.
  await cell(page, 2, 1).click();
  await expect(currentRow(page)).toHaveCount(1);
  await expect(currentRow(page)).toContainText('gamma');
  await button(page, 'Delete row').click();
  await expect(page.getByRole('status', { name: 'Pending changes' })).toHaveText('2 pending changes');
});

test('a Console result highlights the Current row', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases);
  await button(page, 'New console tab').click();
  await editor(page).fill(`SELECT id, name FROM ${TABLE} ORDER BY id`);
  await editor(page).press('ControlOrMeta+Enter');
  const result = page.getByRole('table', { name: 'Result' });
  await result.getByText('beta').click();
  await expect(result.locator('tr[aria-current="true"]')).toHaveText('22beta');
  await page.keyboard.press('ArrowDown');
  await expect(result.locator('tr[aria-current="true"]')).toHaveText('33gamma');
});

const menu = (page: Page) => page.getByRole('menu', { name: 'Cell' });
const menuItem = (page: Page, name: string) => menu(page).getByRole('menuitem', { name, exact: true });

test('a right-click on a cell opens a menu that copies the cell or the range', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases);
  await cell(page, 1, 1).click({ button: 'right' });
  await expect(cell(page, 1, 1)).toHaveClass(/\bcur\b/);
  await menuItem(page, 'Copy').click();
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(() => clipboard(page)).toBe('beta');

  // Inside a range the range stays; outside, the cell pointed at is taken alone.
  await cell(page, 0, 0).click();
  await cell(page, 1, 1).click({ modifiers: ['Shift'] });
  await cell(page, 0, 1).click({ button: 'right' });
  await expect(grid(page).locator('td[data-selected]')).toHaveCount(4);
  await menuItem(page, 'Copy').click();
  await expect.poll(() => clipboard(page)).toBe('1\talpha\n2\tbeta');
  await cell(page, 2, 1).click({ button: 'right' });
  await expect(grid(page).locator('td[data-selected]')).toHaveText(['gamma']);
  await page.keyboard.press('Escape');
});

test('the cell menu works by keyboard, stays inside the window and gives the focus back', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases);
  const cells = page.getByLabel(`Rows of ${TABLE}, cells`);
  await cell(page, 0, 1).click();
  await page.keyboard.press('Shift+F10');
  await expect(menuItem(page, 'Copy')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await expect(menuItem(page, 'Copy')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(() => clipboard(page)).toBe('alpha');
  await expect(cells).toBeFocused();

  await page.keyboard.press('ContextMenu');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  // The keys are the Grid's again.
  await page.keyboard.press('ArrowDown');
  await expect(currentRow(page)).toContainText('beta');

  // A click elsewhere, and scrolling.
  await cell(page, 0, 1).click({ button: 'right' });
  await cell(page, 2, 1).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(currentRow(page)).toContainText('gamma');
  await cells.evaluate((box) => (box.style.maxHeight = '60px'));
  await cell(page, 0, 1).click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await cells.evaluate((box) => box.scrollBy(0, 20));
  await expect(menu(page)).toHaveCount(0);
  await expect(cells).toBeFocused();

  // At the edge of the window.
  const { width, height } = page.viewportSize()!;
  await cell(page, 0, 1).dispatchEvent('contextmenu', { clientX: width - 5, clientY: height - 5 });
  const box = (await menu(page).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
});

test('the cell menu copies from a new row, and leaves a cell being typed into to the browser', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases);
  await cell(page, 0, 1).click();
  await button(page, 'Add row').click();
  const added = grid(page).locator('tr.new td');
  await added.nth(2).dblclick();
  const input = page.getByRole('textbox', { name: 'Edit cell' });
  await input.fill('fresh');
  const prevented = input.evaluate(
    (box) => new Promise((resolve) => document.addEventListener('contextmenu', (event) => resolve([event.target === box, event.defaultPrevented]), { once: true })),
  );
  await input.click({ button: 'right' });
  expect(await prevented).toEqual([true, false]);
  await expect(menu(page)).toHaveCount(0);
  await input.press('Enter');

  await cell(page, 0, 1).click();
  await added.nth(2).click({ button: 'right' });
  await expect(currentRow(page)).toContainText('fresh');
  await menuItem(page, 'Copy').click();
  await expect.poll(() => clipboard(page)).toBe('fresh');
  // The keys agree.
  await cell(page, 0, 1).click();
  await page.keyboard.press('ControlOrMeta+c');
  expect(await clipboard(page)).toBe('alpha');
  await added.nth(2).click();
  await page.keyboard.press('ControlOrMeta+c');
  expect(await clipboard(page)).toBe('fresh');
  // What is left to the database is copied as nothing.
  await added.nth(1).click();
  await page.keyboard.press('Shift+F10');
  await menuItem(page, 'Copy').click();
  await expect.poll(() => clipboard(page)).toBe('');
  // Back on the cell the cursor was on before.
  await cell(page, 0, 1).click({ button: 'right' });
  await expect(currentRow(page)).toContainText('alpha');
  await menuItem(page, 'Copy').click();
  await expect.poll(() => clipboard(page)).toBe('alpha');
});

test('on a Mac, a click with Ctrl held is a right-click, also on a foreign key', async ({ page, server, databases }) => {
  test.skip(process.platform !== 'darwin', 'elsewhere it follows the foreign key');
  await openTable(page, server, 'sqlite', databases);
  await cell(page, 0, 2).click();
  await cell(page, 0, 3).click({ modifiers: ['Shift'] });
  await cell(page, 0, 3).click({ modifiers: ['Control'] });
  await expect(menu(page)).toBeVisible();
  await expect(grid(page).locator('td[data-selected]')).toHaveCount(2);
  await expect(page.getByRole('tab', { name: new RegExp(PARENTS) })).toHaveCount(0);
});

test('a Console result has the cell menu, which says when the clipboard is refused', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases);
  await button(page, 'New console tab').click();
  await editor(page).fill(`SELECT id, name FROM ${TABLE} ORDER BY id`);
  await editor(page).press('ControlOrMeta+Enter');
  const result = page.getByRole('table', { name: 'Result' });
  await result.getByText('beta').click({ button: 'right' });
  await menuItem(page, 'Copy').click();
  await expect.poll(() => clipboard(page)).toBe('beta');
  await result.getByText('alpha').click();
  await result.getByText('gamma').click({ modifiers: ['Shift'] });
  await result.getByText('beta').click({ button: 'right' });
  await menuItem(page, 'Copy').click();
  await expect.poll(() => clipboard(page)).toBe('alpha\nbeta\ngamma');
  await result.getByText('beta').click({ button: 'right' });
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);

  await page.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error('refused'))));
  await result.getByText('beta').click({ button: 'right' });
  await menuItem(page, 'Copy').click();
  await expect(page.getByRole('alert')).toHaveText('Not copied: the clipboard is refused here.');
  await result.getByText('beta').click({ button: 'right' });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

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
