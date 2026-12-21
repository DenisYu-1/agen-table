import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { button, expect, openTable, test } from './fixtures.ts';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg_cols';

test.beforeEach(async ({ databases }) => {
  await databases.query('sqlite', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('sqlite', `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name TEXT, note TEXT, secret_code TEXT)`);
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (1, 'alpha', 'x', 's1'), (2, 'beta', 'y', 's2'), (3, 'gamma', 'z', 's3')`);
});

/** By its label, not its role: the page behind an open modal is out of the accessibility tree. */
const tableGrid = (page: Page) => page.locator(`table[aria-label="Rows of ${TABLE}"]`);
/** The column names as the headers show them. */
const names = (grid: Locator) => grid.locator('thead th:not(.rn) span:first-child').filter({ hasText: /./ });
const firstRow = (grid: Locator) => grid.locator('tbody tr:not([aria-hidden]):not(.new)').first().locator('td:not(.rn)');
const cell = (grid: Locator, row: number, col: number) => grid.locator(`td[data-r="${row}"][data-c="${col}"]`);
const modal = (page: Page) => page.getByRole('dialog', { name: 'Columns' });
const filter = (page: Page) => modal(page).getByRole('textbox', { name: 'Filter columns' });
const entries = (page: Page) => modal(page).getByRole('option');
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('Alt+F12 and the button open the modal; typing filters, Space hides, Esc closes, the button counts', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  await expect(button(page, 'Columns')).toBeVisible();

  await cell(grid, 0, 0).click();
  await page.keyboard.press('Alt+F12');
  await expect(modal(page)).toBeVisible();
  // In the Grid's order, with the type.
  await expect(entries(page)).toHaveText([/^id\s*INTEGER/, /^name\s*TEXT/, /^note\s*TEXT/, /^secret_code\s*TEXT/]);
  await expect(filter(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(modal(page)).toHaveCount(0);

  await button(page, 'Columns').click();
  await expect(modal(page)).toBeVisible();
  await filter(page).fill('NO');
  await expect(entries(page)).toHaveText([/^note/]);
  await filter(page).fill('e');
  await expect(entries(page)).toHaveText([/^name/, /^note/, /^secret_code/]);

  // Hides at once, and several in a row; the Grid changes behind the modal.
  await page.keyboard.press('Space');
  await expect(names(grid)).toHaveText(['id', 'note', 'secret_code']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(names(grid)).toHaveText(['id', 'secret_code']);
  await expect(filter(page)).toHaveValue('e');
  await expect(entries(page).nth(1)).toHaveClass(/hidden-column/);
  // Space shows it again.
  await page.keyboard.press('Space');
  await expect(names(grid)).toHaveText(['id', 'note', 'secret_code']);
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await expect(button(page, 'Columns · 2 hidden')).toBeVisible();
  await expect(names(grid)).toHaveText(['id', 'secret_code']);
});

test('a checkbox per row hides or shows; a row click only marks; Space still toggles', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  await button(page, 'Columns').click();
  const boxes = modal(page).getByRole('checkbox');
  await expect(boxes).toHaveCount(4);
  await expect(boxes.first()).toBeChecked();
  await expect(boxes.first()).toHaveAttribute('tabindex', '-1');

  // A row click marks the row and leaves the column shown.
  await entries(page).nth(2).click();
  await expect(entries(page).nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(names(grid)).toHaveText(['id', 'name', 'note', 'secret_code']);
  await expect(boxes.nth(2)).toBeChecked();

  // The checkbox hides and shows.
  await boxes.nth(1).click();
  await expect(boxes.nth(1)).not.toBeChecked();
  await expect(names(grid)).toHaveText(['id', 'note', 'secret_code']);
  await boxes.nth(1).click();
  await expect(names(grid)).toHaveText(['id', 'name', 'note', 'secret_code']);

  // Space still toggles the marked row, also after a mouse click.
  await entries(page).nth(2).click();
  await page.keyboard.press('Space');
  await expect(names(grid)).toHaveText(['id', 'name', 'secret_code']);
  await expect(boxes.nth(2)).not.toBeChecked();
});

test('a jump keeps the Current row and selects one cell; a jump to a Hidden column shows it', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  await cell(grid, 1, 0).click();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(grid.locator('td.sel')).toHaveCount(4);

  await page.keyboard.press('Alt+F12');
  await filter(page).fill('note');
  await page.keyboard.press('Enter');
  await expect(modal(page)).toHaveCount(0);
  await expect(grid.locator('td.sel')).toHaveCount(1);
  // The cursor was on the third row: the Current row stays.
  await expect(grid.locator('td.cur')).toHaveText('z');
  await expect(grid.locator('tr[aria-current="true"]')).toHaveCount(1);
  // The keys of the Grid are at hand again.
  await page.keyboard.press('ArrowUp');
  await expect(grid.locator('td.cur')).toHaveText('y');

  // Hide it, then jump to it from the list.
  await page.keyboard.press('Alt+F12');
  await filter(page).fill('note');
  await page.keyboard.press('Space');
  await expect(names(grid)).toHaveText(['id', 'name', 'secret_code']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+F12');
  await filter(page).fill('note');
  await page.keyboard.press('Enter');
  await expect(names(grid)).toHaveText(['id', 'name', 'note', 'secret_code']);
  await expect(grid.locator('td.cur')).toHaveText('y');
  await expect(grid.locator('td.sel')).toHaveCount(1);
  await expect(button(page, 'Columns')).toBeVisible();
});

test('Show all brings every column back', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  await button(page, 'Columns').click();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(names(grid)).toHaveText(['name', 'secret_code']);
  await modal(page).getByRole('button', { name: 'Show all' }).click();
  await expect(names(grid)).toHaveText(['id', 'name', 'note', 'secret_code']);
  await page.keyboard.press('Escape');
  await expect(button(page, 'Columns')).toBeVisible();
});

test('hiding follows the selection, Copy and Export skip Hidden columns, WHERE and Pending changes ignore hiding', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = tableGrid(page);
  await cell(grid, 0, 2).click();
  await expect(grid.locator('td.cur')).toHaveText('x');

  // The cursor's column is hidden: the cursor goes to the nearest shown one, on the same row.
  await page.keyboard.press('Alt+F12');
  await filter(page).fill('note');
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await expect(names(grid)).toHaveText(['id', 'name', 'secret_code']);
  await expect(grid.locator('td.cur')).toHaveText('s1');

  // Another column hidden: the cursor stays with its own.
  await page.keyboard.press('Alt+F12');
  await filter(page).fill('id');
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await expect(names(grid)).toHaveText(['name', 'secret_code']);
  await expect(grid.locator('td.cur')).toHaveText('s1');

  // Copy holds what is seen.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  expect(await clipboard(page)).toBe('alpha\ts1\nbeta\ts2\ngamma\ts3');

  // A Hidden column still filters and orders.
  const where = page.getByRole('textbox', { name: 'WHERE' });
  await where.fill('note = \'y\'');
  await where.press('Enter');
  await expect(firstRow(grid)).toHaveText(['beta', 's2']);
  await where.fill('');
  const order = page.getByRole('textbox', { name: 'ORDER BY' });
  await order.fill('note DESC');
  await order.press('Enter');
  await expect(firstRow(grid)).toHaveText(['gamma', 's3']);

  // Export: only the columns that are shown.
  const folder = join(server.homeDir, 'exports');
  mkdirSync(folder, { recursive: true });
  const csv = join(folder, 'shown.csv');
  await page.getByRole('button', { name: `Export ${TABLE}` }).click();
  const dialog = page.getByRole('dialog', { name: /^Export / });
  await dialog.getByLabel('File').fill(csv);
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Export done' })).toContainText('Exported 3 rows');
  expect(readFileSync(csv, 'utf8').trimEnd().split('\r\n')).toEqual(['name,secret_code', 'gamma,s3', 'beta,s2', 'alpha,s1']);

  // A new row leaves the Hidden columns to the database; Pending changes name them as ever.
  await button(page, 'Add row').click();
  await grid.locator('tr.new td').nth(1).dblclick();
  await page.getByRole('textbox', { name: 'Edit cell' }).fill('fresh');
  await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
  await expect(grid.locator('tr.new td:not(.rn)')).toHaveText(['fresh', 'DEFAULT']);
  await button(page, 'Review changes').click();
  const review = page.getByRole('dialog');
  await expect(review).toContainText('fresh');
  await review.getByRole('button', { name: /^Apply|^Commit|^Run/ }).click();
  await expect(page.getByRole('status', { name: 'Pending changes' })).toHaveText('No pending changes');
  expect(await databases.query('sqlite', `SELECT id, name, note FROM ${TABLE} WHERE name = 'fresh'`)).toEqual([{ id: 4, name: 'fresh', note: null }]);
});

test('Alt+F12 does not open the Columns modal over another dialog', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  await page.getByRole('button', { name: 'Go to' }).click();
  const goTo = page.getByRole('dialog', { name: 'Go to' });
  await expect(goTo).toBeVisible();
  await page.keyboard.press('Alt+F12');
  await expect(modal(page)).toHaveCount(0);
  await expect(goTo).toBeVisible();
});
