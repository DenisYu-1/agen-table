import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { button, editor, expect, openTable, test } from './fixtures.ts';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg_order';

test.beforeEach(async ({ databases }) => {
  await databases.query('sqlite', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('sqlite', `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name TEXT, note TEXT)`);
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (1, 'alpha', 'x'), (2, 'beta', 'y')`);
});

const header = (grid: Locator, name: string) => grid.getByRole('columnheader', { name: new RegExp(`^${name}`) });
/** The column names as the headers show them. */
const names = (grid: Locator) => grid.locator('thead th:not(.rn) span:first-child').filter({ hasText: /./ });
const firstRow = (grid: Locator) => grid.locator('tbody tr:not([aria-hidden]):not(.new)').first().locator('td:not(.rn)');
const cell = (grid: Locator, row: number, col: number) => grid.locator(`td[data-r="${row}"][data-c="${col}"]`);
const reset = (page: Page) => button(page, 'Reset column order');
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

/** Drags the header of a column onto the left or the right half of another. */
async function move(page: Page, grid: Locator, name: string, onto: string, half: 'left' | 'right') {
  const from = (await header(grid, name).boundingBox())!;
  const to = (await header(grid, onto).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width * (half === 'left' ? 0.25 : 0.75), to.y + to.height / 2, { steps: 5 });
  await page.mouse.up();
}

const tableGrid = (page: Page, table = TABLE) => page.getByRole('table', { name: `Rows of ${table}` });

test('a column of a table is moved, with its cells and width, and nothing is sorted', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  await expect(firstRow(grid)).toHaveText(['1', 'alpha', 'x']);
  await expect(reset(page)).toHaveCount(0);

  // A wider column, to see that the width goes with it.
  const edge = (await header(grid, 'note').locator('.colsize').boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + 100, edge.y + edge.height / 2, { steps: 5 });
  await page.mouse.up();
  const width = async (name: string) => Math.round((await header(grid, name).boundingBox())!.width);
  const widths = [await width('id'), await width('name'), await width('note')];

  // While dragging, a line marks where it will land.
  const from = (await header(grid, 'note').boundingBox())!;
  const to = (await header(grid, 'id').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 5, to.y + 10, { steps: 5 });
  await expect(header(grid, 'id')).toHaveClass(/drop-before/);
  // Over the row numbers too: nothing lands before them.
  await page.mouse.move(to.x - 20, to.y + 10);
  await expect(header(grid, 'id')).toHaveClass(/drop-before/);
  await page.mouse.up();

  await expect(names(grid)).toHaveText(['note', 'id', 'name']);
  await expect(firstRow(grid)).toHaveText(['x', '1', 'alpha']);
  expect([await width('id'), await width('name'), await width('note')]).toEqual(widths);
  await expect(grid.locator('th[aria-sort]')).toHaveCount(0);
  await expect(grid.locator('thead th').first()).toHaveClass('rn');

  // A drag up and down is a drag too, also when it is let go on the header.
  const still = (await header(grid, 'id').boundingBox())!;
  await page.mouse.move(still.x + still.width / 2, still.y + 4);
  await page.mouse.down();
  await page.mouse.move(still.x + still.width / 2 + 2, still.y + still.height - 4, { steps: 5 });
  await page.mouse.up();
  await expect(grid.locator('th[aria-sort]')).toHaveCount(0);

  // A click still sorts.
  await header(grid, 'id').getByRole('button').click();
  await expect(header(grid, 'id')).toHaveAttribute('aria-sort', 'ascending');
  await move(page, grid, 'id', 'name', 'right');
  await expect(names(grid)).toHaveText(['note', 'name', 'id']);
  await expect(header(grid, 'id')).toHaveAttribute('aria-sort', 'ascending');

  // Reset brings the database's order back, leaves the widths, and goes.
  await reset(page).click();
  await expect(names(grid)).toHaveText(['id', 'name', 'note']);
  await expect(firstRow(grid)).toHaveText(['1', 'alpha', 'x']);
  expect([await width('id'), await width('name'), await width('note')]).toEqual(widths);
  await expect(reset(page)).toHaveCount(0);
});

test('keys, ranges, Copy and new rows follow the order shown', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  await move(page, grid, 'note', 'id', 'left');
  await expect(firstRow(grid)).toHaveText(['x', '1', 'alpha']);

  await cell(grid, 0, 0).click();
  await page.keyboard.press('ArrowRight');
  await expect(grid.locator('td.cur')).toHaveText('1');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('ControlOrMeta+c');
  expect(await clipboard(page)).toBe('1\talpha\n2\tbeta');
  await page.keyboard.press('Home');
  await expect(grid.locator('td.cur')).toHaveText('y');

  await button(page, 'Add row').click();
  await grid.locator('tr.new td').nth(1).dblclick();
  await page.getByRole('textbox', { name: 'Edit cell' }).fill('fresh');
  await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
  await expect(grid.locator('tr.new td:not(.rn)')).toHaveText(['fresh', 'DEFAULT', 'DEFAULT']);
  await move(page, grid, 'note', 'name', 'right');
  await expect(grid.locator('tr.new td:not(.rn)')).toHaveText(['DEFAULT', 'DEFAULT', 'fresh']);
});

test('after a move, edits and paste change the column under the cursor, and what is pending stays on its column', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  // Pending before the move, with the cursor on it.
  await cell(grid, 1, 1).dblclick();
  await page.getByRole('textbox', { name: 'Edit cell' }).fill('BETA');
  await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
  await move(page, grid, 'name', 'note', 'right');
  await expect(firstRow(grid)).toHaveText(['1', 'x', 'alpha']);
  await expect(grid.locator('td[data-changed]')).toHaveText('BETA');
  // The cursor went with its column: the toolbar acts on what is marked.
  await expect(grid.locator('td.cur')).toHaveText('BETA');

  await cell(grid, 0, 1).dblclick();
  await page.getByRole('textbox', { name: 'Edit cell' }).fill('typed');
  await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
  await cell(grid, 0, 2).click();
  await page.evaluate(() => navigator.clipboard.writeText('pasted'));
  await page.keyboard.press('ControlOrMeta+v');
  await expect(firstRow(grid)).toHaveText(['1', 'typed', 'pasted']);
  await cell(grid, 1, 1).click();
  await button(page, 'Set NULL').click();
  await expect(cell(grid, 1, 1)).toHaveText('NULL');

  await button(page, 'Value').click();
  await expect(page.getByRole('region', { name: 'Value panel' }).locator('strong')).toHaveText('note');
  await cell(grid, 0, 2).click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Cell' }).locator('.mcond')).toContainText('name');

  await page.keyboard.press('Escape');
  await button(page, 'Review changes').click();
  await page.getByRole('dialog').getByRole('button', { name: /^Apply|^Commit|^Run/ }).click();
  // Read once the page says so: a read while the changes are written is refused by SQLite.
  await expect(page.getByRole('status', { name: 'Pending changes' })).toHaveText('No pending changes');
  expect(await databases.query('sqlite', `SELECT id, name, note FROM ${TABLE} ORDER BY id`)).toEqual([
    { id: 1, name: 'pasted', note: 'typed' },
    { id: 2, name: 'BETA', note: null },
  ]);
});

test('after a move, Follow foreign key follows the column under the cursor', async ({ page, server, databases }) => {
  // The other number would lead to another row, were the places mixed up.
  await databases.query('sqlite', 'DROP TABLE IF EXISTS dg_order_child');
  await databases.query('sqlite', `CREATE TABLE dg_order_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES ${TABLE} (id))`);
  await databases.query('sqlite', 'INSERT INTO dg_order_child VALUES (1, 2)');
  await openTable(page, server, 'sqlite', databases, 'dg_order_child');
  const grid = tableGrid(page, 'dg_order_child');
  await move(page, grid, 'parent_id', 'id', 'left');
  await expect(firstRow(grid)).toHaveText(['2', '1']);

  const followed = tableGrid(page).locator('tbody td:not(.rn):visible');
  const back = () => page.getByRole('tab', { name: /dg_order_child/ }).click();
  await cell(grid, 0, 0).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(followed).toHaveText(['2', 'beta', 'y']);
  await back();
  await button(page, 'Value').click();
  await page.getByRole('region', { name: 'Value panel' }).getByRole('button', { name: 'Follow foreign key' }).click();
  await expect(followed).toHaveText(['2', 'beta', 'y']);
  await back();
  await cell(grid, 0, 0).click({ modifiers: ['ControlOrMeta'] });
  await expect(followed).toHaveText(['2', 'beta', 'y']);
  await databases.query('sqlite', 'DROP TABLE dg_order_child');
});

test('two columns with one name move on their own, in a Console until the next run', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  await button(page, 'New console').click();
  await editor(page).fill(`SELECT id AS a, name AS a, note FROM ${TABLE}; SELECT id, name FROM ${TABLE}`);
  await editor(page).press('ControlOrMeta+a');
  await editor(page).press('ControlOrMeta+Enter');
  const grid = page.getByRole('table', { name: 'Result' });
  const statement = (n: number) => button(page, `Statement ${n}`);
  await statement(1).click();
  await expect(firstRow(grid)).toHaveText(['1', 'alpha', 'x']);
  // The second of the two `a`s.
  const second = (await grid.locator('thead th').nth(2).boundingBox())!;
  const first = (await grid.locator('thead th').nth(1).boundingBox())!;
  await page.mouse.move(second.x + second.width / 2, second.y + 10);
  await page.mouse.down();
  await page.mouse.move(first.x + 3, first.y + 10, { steps: 5 });
  await page.mouse.up();
  await expect(firstRow(grid)).toHaveText(['alpha', '1', 'x']);

  await statement(2).click();
  await expect(firstRow(grid)).toHaveText(['1', 'alpha']);
  await move(page, grid, 'name', 'id', 'left');
  await expect(firstRow(grid)).toHaveText(['alpha', '1']);
  await statement(1).click();
  await expect(firstRow(grid)).toHaveText(['alpha', '1', 'x']);

  await editor(page).press('ControlOrMeta+a');
  await editor(page).press('ControlOrMeta+Enter');
  await statement(1).click();
  await expect(firstRow(grid)).toHaveText(['1', 'alpha', 'x']);
});

test('a table keeps its order over a filter, an order and Reload, and loses it when its tab is closed', async ({ page, server, databases }) => {
  // Not SQLite: there the first read after another session's ALTER TABLE still names the old columns.
  await databases.query('postgresql', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('postgresql', `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name TEXT, note TEXT)`);
  await databases.query('postgresql', `INSERT INTO ${TABLE} VALUES (1, 'alpha', 'x'), (2, 'beta', 'y')`);
  await openTable(page, server, 'postgresql', databases, TABLE);
  const grid = tableGrid(page);
  await move(page, grid, 'note', 'id', 'left');
  const where = page.getByRole('textbox', { name: 'WHERE' });
  await where.fill('id = 2');
  await where.press('Enter');
  await expect(firstRow(grid)).toHaveText(['y', '2', 'beta']);
  await where.fill('');
  const order = page.getByRole('textbox', { name: 'ORDER BY' });
  await order.fill('id DESC');
  await order.press('Enter');
  await expect(firstRow(grid)).toHaveText(['y', '2', 'beta']);
  await button(page, 'Reload').click();
  await expect(firstRow(grid)).toHaveText(['y', '2', 'beta']);

  // A column that came after the arranging is at the end; one that is gone is not missed.
  await databases.query('postgresql', `ALTER TABLE ${TABLE} DROP COLUMN name`);
  await databases.query('postgresql', `ALTER TABLE ${TABLE} ADD COLUMN extra TEXT DEFAULT 'e'`);
  await button(page, 'Reload').click();
  await expect(names(grid)).toHaveText(['note', 'id', 'extra']);

  await button(page, `Close ${TABLE}`).click();
  await page.getByRole('treeitem', { name: TABLE, exact: true }).dblclick();
  await expect(names(grid)).toHaveText(['id', 'note', 'extra']);
  await databases.query('postgresql', `DROP TABLE ${TABLE}`);
});

test('a header held at the side of a wide table scrolls it', async ({ page, server, databases }) => {
  const names = Array.from({ length: 30 }, (_, at) => `column_number_${at}`);
  await databases.query('sqlite', 'DROP TABLE IF EXISTS dg_wide');
  await databases.query('sqlite', `CREATE TABLE dg_wide (${names.join(', ')})`);
  await databases.query('sqlite', `INSERT INTO dg_wide (column_number_0) VALUES (1)`);
  await openTable(page, server, 'sqlite', databases, 'dg_wide');
  const grid = tableGrid(page, 'dg_wide');
  const cells = page.getByLabel('Rows of dg_wide, cells');
  const scrolled = () => cells.evaluate((element) => [element.scrollLeft, element.scrollWidth - element.clientWidth]);

  const from = (await header(grid, 'column_number_0').boundingBox())!;
  const view = (await cells.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(view.x + view.width - 4, from.y + from.height / 2, { steps: 5 });
  // Held still there, it goes on to the end.
  const long = { timeout: 20_000 };
  await expect.poll(async () => (([at, end]) => end! - at!)(await scrolled()), long).toBeLessThan(1);
  await page.mouse.up();
  await expect(grid.locator('thead th:not(.rn)').last()).toContainText('column_number_0');

  // And back at the other side.
  const back = (await header(grid, 'column_number_0').boundingBox())!;
  await page.mouse.move(back.x + back.width / 2, back.y + back.height / 2);
  await page.mouse.down();
  await page.mouse.move(view.x + 4, back.y + back.height / 2, { steps: 5 });
  await expect.poll(async () => (await scrolled())[0], long).toBe(0);
  await page.mouse.up();
  await expect(grid.locator('thead th:not(.rn)').first()).toContainText('column_number_0');
});

test('a ghost of the dragged header follows the pointer and the source column dims', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  const ghost = page.locator('.drag-ghost');
  await expect(ghost).toHaveCount(0);

  const from = (await header(grid, 'note').boundingBox())!;
  const to = (await header(grid, 'id').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 40, to.y + 30, { steps: 5 });
  await expect(ghost).toHaveCount(1);
  await expect(ghost).toHaveText(/^note/);
  await expect(header(grid, 'note')).toHaveClass(/dragging/);
  await expect(header(grid, 'id')).toHaveClass(/drop-before/);
  const at = (await ghost.boundingBox())!;
  expect(at.x).toBeGreaterThan(to.x - 5);
  expect(at.x).toBeLessThan(to.x + 80);
  await page.mouse.up();

  await expect(ghost).toHaveCount(0);
  await expect(grid.locator('th.dragging')).toHaveCount(0);
  await expect(names(grid)).toHaveText(['note', 'id', 'name']);
});
