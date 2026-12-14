import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, expect, field, item, NAMES, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg_edit';

/** A table with three rows, as every test finds it. */
async function reset(databases: WorkerDatabases, engine: Engine) {
  await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query(engine, `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name VARCHAR(20), note VARCHAR(20))`);
  await databases.query(engine, `INSERT INTO ${TABLE} VALUES (1, 'a', 'x'), (2, 'b', 'y'), (3, 'c', 'z')`);
}
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
});

const grid = (page: Page) => page.getByRole('table', { name: `Rows of ${TABLE}` });
const dataRows = (page: Page) => grid(page).locator('tbody tr:not([aria-hidden]):not(.new)');
const cell = (page: Page, row: number, column: number) => dataRows(page).nth(row).locator('td:not(.rn)').nth(column);
const pending = (page: Page) => page.getByRole('status', { name: 'Pending changes' });
const review = (page: Page) => page.getByRole('dialog', { name: /^Review changes/ });

async function openTable(page: Page, server: TestServer, engine: Engine, databases: WorkerDatabases, change: object = {}, table = TABLE) {
  const saved = await page.request.post(server.origin + API_PATHS.connections, {
    headers: { [TOKEN_HEADER]: server.token },
    data: { name: 'Shop', ...connectionTo(engine, databases), ...change },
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
  await expect(page.getByRole('table', { name: `Rows of ${table}` })).toBeVisible();
  // Said once the server has answered whether the rows can be changed; until then a double-click does nothing.
  await expect(page.getByRole('toolbar', { name: 'Edit rows' }).or(page.getByRole('status', { name: 'Read only' }))).toBeVisible();
}

async function type(page: Page, row: number, column: number, text: string) {
  await cell(page, row, column).dblclick();
  await page.getByRole('textbox', { name: 'Edit cell' }).fill(text);
  await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: filter, edit, review and apply`, async ({ page, server, databases }) => {
    await reset(databases, engine);
    await openTable(page, server, engine, databases);
    await field(page, 'WHERE').fill('id <= 2');
    await field(page, 'WHERE').press('Enter');
    await expect(dataRows(page)).toHaveCount(2);
    await expect(pending(page)).toHaveText('No pending changes');

    // Edit a cell, set NULL, add a row, mark a row for deletion.
    await type(page, 0, 1, 'edited');
    await expect(cell(page, 0, 1)).toHaveText('edited');
    await expect(cell(page, 0, 1)).toHaveAttribute('data-changed', 'true');
    await cell(page, 0, 2).click();
    await button(page, 'Set NULL').click();
    await expect(cell(page, 0, 2)).toHaveText('NULL');
    await button(page, 'Add row').click();
    const added = grid(page).locator('tr.new');
    await added.locator('td:not(.rn)').nth(0).dblclick();
    await page.getByRole('textbox', { name: 'Edit cell' }).fill('10');
    await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
    await added.locator('td:not(.rn)').nth(1).dblclick();
    await page.getByRole('textbox', { name: 'Edit cell' }).fill('fresh');
    await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
    await expect(added.locator('td:not(.rn)').nth(2)).toHaveText('DEFAULT');
    await dataRows(page).nth(1).locator('td:not(.rn)').first().click();
    await button(page, 'Delete row').click();
    await expect(grid(page).locator('tr.del')).toHaveCount(1);
    await expect(pending(page)).toHaveText('4 pending changes');

    // A revert takes back one cell, one row, and all.
    await cell(page, 0, 2).click();
    await button(page, 'Revert cell').click();
    await expect(cell(page, 0, 2)).toHaveText('x');
    await expect(pending(page)).toHaveText('3 pending changes');
    await dataRows(page).nth(1).locator('td:not(.rn)').first().click();
    await button(page, 'Revert row').click();
    await expect(grid(page).locator('tr.del')).toHaveCount(0);
    await expect(pending(page)).toHaveText('2 pending changes');
    await button(page, 'Revert all').click();
    await expect(pending(page)).toHaveText('No pending changes');
    await expect(cell(page, 0, 1)).toHaveText('a');
    await expect(grid(page).locator('tr.new')).toHaveCount(0);

    // The SQL is shown before anything runs.
    await type(page, 0, 1, 'edited');
    await cell(page, 1, 2).click();
    await button(page, 'Set NULL').click();
    await button(page, 'Add row').click();
    await added.locator('td:not(.rn)').nth(0).dblclick();
    await page.getByRole('textbox', { name: 'Edit cell' }).fill('10');
    await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
    await button(page, 'Review changes').click();
    const sql = review(page).getByLabel('SQL to apply');
    await expect(sql).toContainText('UPDATE');
    await expect(sql).toContainText("'edited'");
    await expect(sql).toContainText('INSERT INTO');
    await expect(sql).toContainText('NULL');
    expect(await databases.query(engine, `SELECT name FROM ${TABLE} WHERE id = 1`)).toEqual([{ name: 'a' }]);

    await review(page).getByRole('button', { name: 'Apply' }).click();
    await expect(review(page)).toHaveCount(0);
    await expect(pending(page)).toHaveText('No pending changes');
    await expect(cell(page, 0, 1)).toHaveText('edited');
    const rows = await databases.query(engine, `SELECT id, name, note FROM ${TABLE} ORDER BY id`);
    expect(rows.map((row) => [String(row.id), row.name, row.note])).toEqual([
      ['1', 'edited', 'x'],
      ['2', 'b', null],
      ['3', 'c', 'z'],
      ['10', null, null],
    ]);
  });

  test(`${NAMES[engine]}: a failing apply shows the database's error and keeps the edits`, async ({ page, server, databases }) => {
    await reset(databases, engine);
    await openTable(page, server, engine, databases);
    await type(page, 0, 1, 'edited');
    await button(page, 'Add row').click();
    // Its key is taken.
    await grid(page).locator('tr.new td:not(.rn)').nth(0).dblclick();
    await page.getByRole('textbox', { name: 'Edit cell' }).fill('2');
    await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
    await button(page, 'Review changes').click();
    await review(page).getByRole('button', { name: 'Apply' }).click();
    await expect(review(page).getByRole('alert')).toContainText(/unique|duplicate|constraint|primary/i);
    await expect(review(page).getByRole('alert')).toContainText('your changes are kept');
    await review(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(pending(page)).toHaveText('2 pending changes');
    await expect(cell(page, 0, 1)).toHaveText('edited');
    // All or nothing: the first change was not applied either.
    expect(await databases.query(engine, `SELECT name FROM ${TABLE} WHERE id = 1`)).toEqual([{ name: 'a' }]);
  });

  test(`${NAMES[engine]}: a row changed or gone is reported, not overwritten`, async ({ page, server, databases }) => {
    await reset(databases, engine);
    await openTable(page, server, engine, databases);
    await type(page, 0, 1, 'mine');
    await databases.query(engine, `UPDATE ${TABLE} SET name = 'theirs' WHERE id = 1`);
    await button(page, 'Review changes').click();
    await review(page).getByRole('button', { name: 'Apply' }).click();
    await expect(review(page).getByRole('alert')).toContainText('has been changed by someone else');
    expect(await databases.query(engine, `SELECT name FROM ${TABLE} WHERE id = 1`)).toEqual([{ name: 'theirs' }]);
    await review(page).getByRole('button', { name: 'Cancel' }).click();

    await databases.query(engine, `DELETE FROM ${TABLE} WHERE id = 1`);
    await button(page, 'Review changes').click();
    await review(page).getByRole('button', { name: 'Apply' }).click();
    await expect(review(page).getByRole('alert')).toContainText('is gone');
    await review(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(pending(page)).toHaveText('1 pending change');
  });

  test(`${NAMES[engine]}: deleting a row that someone else changed is reported, not done`, async ({ page, server, databases }) => {
    await reset(databases, engine);
    await openTable(page, server, engine, databases);
    await cell(page, 1, 1).click();
    await button(page, 'Delete row').click();
    await databases.query(engine, `UPDATE ${TABLE} SET note = 'theirs' WHERE id = 2`);
    await button(page, 'Review changes').click();
    await review(page).getByRole('button', { name: 'Apply' }).click();
    await expect(review(page).getByRole('alert')).toContainText('has been changed by someone else');
    expect(await databases.query(engine, `SELECT note FROM ${TABLE} WHERE id = 2`)).toEqual([{ note: 'theirs' }]);
  });

  test(`${NAMES[engine]}: binary is typed as hex`, async ({ page, server, databases }) => {
    const blob = engine === 'postgresql' ? 'bytea' : 'BLOB';
    await databases.query(engine, `DROP TABLE IF EXISTS dg_bin`);
    await databases.query(engine, `CREATE TABLE dg_bin (id INTEGER PRIMARY KEY, b ${blob})`);
    await databases.query(engine, `INSERT INTO dg_bin VALUES (1, NULL)`);
    try {
      await openTable(page, server, engine, databases, {}, 'dg_bin');
      const bin = page.getByRole('table', { name: 'Rows of dg_bin' }).locator('tbody tr:not([aria-hidden]):not(.new)').first().locator('td:not(.rn)').nth(1);
      const input = page.getByRole('textbox', { name: 'Edit cell' });
      await bin.dblclick();
      await input.fill('0xabc');
      await input.press('Enter');
      await expect(input).toHaveAttribute('aria-invalid', 'true');
      await input.fill('0x00ff10');
      await input.press('Enter');
      await expect(bin).toHaveText('0x00ff10');
      await button(page, 'Review changes').click();
      await review(page).getByRole('button', { name: 'Apply' }).click();
      await expect(review(page)).toHaveCount(0);
      await expect(bin).toHaveText('0x00ff10');
    } finally {
      await databases.query(engine, `DROP TABLE IF EXISTS dg_bin`);
    }
  });
}

test('a Read-only connection and a table without a key cannot be edited, and say why', async ({ page, server, databases }) => {
  await reset(databases, 'sqlite');
  await openTable(page, server, 'sqlite', databases, { readOnly: true });
  await expect(page.getByRole('status', { name: 'Read only' })).toContainText('Read-only');
  await expect(button(page, 'Add row')).toHaveCount(0);
  await cell(page, 0, 1).dblclick();
  await expect(page.getByRole('textbox', { name: 'Edit cell' })).toHaveCount(0);
});

test('a table without a key is read only, and says why', async ({ page, server, databases }) => {
  await databases.query('sqlite', 'DROP TABLE IF EXISTS dg_nokey');
  await databases.query('sqlite', 'CREATE TABLE dg_nokey (name TEXT)');
  await databases.query('sqlite', "INSERT INTO dg_nokey VALUES ('a')");
  await openTable(page, server, 'sqlite', databases, {}, 'dg_nokey');
  await expect(page.getByRole('status', { name: 'Read only' })).toContainText('no primary key');
  await expect(button(page, 'Add row')).toHaveCount(0);
  await databases.query('sqlite', 'DROP TABLE dg_nokey');
});

test('Confirm writes is honoured when the changes are applied', async ({ page, server, databases }) => {
  await reset(databases, 'sqlite');
  await openTable(page, server, 'sqlite', databases, { confirmWrites: 'always' });
  await type(page, 0, 1, 'edited');
  await button(page, 'Review changes').click();
  await review(page).getByRole('button', { name: 'Apply' }).click();
  const confirm = page.getByRole('dialog', { name: 'Run this write?' });
  await expect(confirm).toContainText('UPDATE');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(await databases.query('sqlite', `SELECT name FROM ${TABLE} WHERE id = 1`)).toEqual([{ name: 'a' }]);
  await review(page).getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('dialog', { name: 'Run this write?' }).getByRole('button', { name: 'Run', exact: true }).click();
  await expect(review(page)).toHaveCount(0);
  expect(await databases.query('sqlite', `SELECT name FROM ${TABLE} WHERE id = 1`)).toEqual([{ name: 'edited' }]);
});
