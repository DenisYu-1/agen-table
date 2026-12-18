import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { button, editor, expect, openTable, test } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg_widths';
const LONG = 'a long value '.repeat(40).trim();

test.beforeAll(async ({ databases }) => {
  await databases.query('sqlite', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('sqlite', `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, note TEXT, last TEXT)`);
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (1, '${LONG}', 'x')`);
});

const header = (grid: Locator, name: string) => grid.getByRole('columnheader', { name: new RegExp(`^${name}`) });
const width = async (grid: Locator, name: string) => Math.round((await header(grid, name).boundingBox())?.width ?? 0);

/** Drags the right edge of a column by `by` pixels. */
async function drag(page: Page, grid: Locator, name: string, by: number) {
  const box = (await header(grid, name).locator('.colsize').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: 5 });
  await page.mouse.up();
}

test('a column of a table is dragged and fitted, and keeps its width', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const grid = page.getByRole('table', { name: `Rows of ${TABLE}` });
  await expect(grid.locator('tbody td:not(.rn)').first()).toHaveText('1');
  const [id, note, last] = [await width(grid, 'id'), await width(grid, 'note'), await width(grid, 'last')];

  // Only the dragged one changes, past the cap of a column that nobody sized; no sort comes of it.
  await drag(page, grid, 'note', 200);
  expect(await width(grid, 'note')).toBe(note + 200);
  expect(await width(grid, 'id')).toBe(id);
  expect(await width(grid, 'last')).toBe(last);
  await expect(header(grid, 'note')).not.toHaveAttribute('aria-sort');

  await drag(page, grid, 'note', -2000);
  expect(await width(grid, 'note')).toBe(40);

  // Fitted: the whole value shows.
  await header(grid, 'note').locator('.colsize').dblclick();
  const cell = grid.locator('tbody td[data-c="1"]');
  expect(await cell.evaluate((td) => td.scrollWidth <= td.clientWidth)).toBe(true);
  const fitted = await width(grid, 'note');
  expect(fitted).toBeGreaterThan(note);
  await expect(header(grid, 'note')).not.toHaveAttribute('aria-sort');

  // Kept by a sort.
  await header(grid, 'id').getByRole('button').click();
  await expect(header(grid, 'id')).toHaveAttribute('aria-sort', 'ascending');
  expect(await width(grid, 'note')).toBe(fitted);
});

test('a column of a Console result is dragged until the next run', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  await button(page, 'New console').click();
  await editor(page).fill(`SELECT id, note FROM ${TABLE}`);
  await editor(page).press('ControlOrMeta+Enter');
  const grid = page.getByRole('table', { name: 'Result' });
  await expect(grid.locator('tbody td:not(.rn)').first()).toHaveText('1');
  const before = await width(grid, 'id');
  await drag(page, grid, 'id', 100);
  expect(await width(grid, 'id')).toBe(before + 100);

  await editor(page).press('ControlOrMeta+Enter');
  await expect.poll(() => width(grid, 'id')).toBe(before);
});
