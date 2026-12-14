import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Locator, Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, editor, expect, field, item, NAMES, test, type TestServer } from './fixtures.ts';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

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

const PASTE = 'dg_paste';
const pasteCell = (page: Page, row: number, column: number) =>
  page.getByRole('table', { name: `Rows of ${PASTE}` }).locator(`td[data-r="${row}"][data-c="${column}"]`);
const toClipboard = (page: Page, text: string) => page.evaluate((copied) => navigator.clipboard.writeText(copied), text);
const menu = (page: Page) => page.getByRole('menu', { name: 'Cell' });
/** What a saved row's menu ends with. */
const FILTERS = ['Add to filter', 'Filter by this'];
const choose = async (page: Page, at: Locator, name: string) => {
  await at.click({ button: 'right' });
  await menu(page).getByRole('menuitem', { name, exact: true }).click();
};

/** A table with a nullable, a NOT NULL and a binary column, and its tab. */
async function openPaste(page: Page, server: TestServer, engine: Engine, databases: WorkerDatabases, change: object = {}) {
  await databases.query(engine, `DROP TABLE IF EXISTS ${PASTE}`);
  await databases.query(
    engine,
    `CREATE TABLE ${PASTE} (id INTEGER PRIMARY KEY, name VARCHAR(40), code VARCHAR(40) NOT NULL, b ${engine === 'postgresql' ? 'bytea' : 'BLOB'})`,
  );
  await databases.query(engine, `INSERT INTO ${PASTE} VALUES (1, 'a', 'x', NULL), (2, 'b', 'y', NULL), (3, 'c', 'z', NULL)`);
  await openTable(page, server, engine, databases, change, PASTE);
}
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `DROP TABLE IF EXISTS ${PASTE}`);
});

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: Paste and Set NULL change one cell, and are applied`, async ({ page, server, databases }) => {
    await openPaste(page, server, engine, databases);
    await toClipboard(page, 'by menu');
    await choose(page, pasteCell(page, 0, 1), 'Paste');
    await expect(pasteCell(page, 0, 1)).toHaveText('by menu');
    await expect(pending(page)).toHaveText('1 pending change');

    // Of a range, the cursor's cell only.
    await toClipboard(page, "by 'key'");
    await pasteCell(page, 0, 1).click();
    await pasteCell(page, 1, 2).click({ modifiers: ['Shift'] });
    await page.keyboard.press('ControlOrMeta+v');
    await expect(pasteCell(page, 1, 2)).toHaveText("by 'key'");
    await expect(pending(page)).toHaveText('2 pending changes');
    await pasteCell(page, 1, 1).click();
    await pasteCell(page, 2, 1).click({ modifiers: ['Shift'] });
    await choose(page, pasteCell(page, 1, 1), 'Set NULL');
    await expect(pasteCell(page, 2, 1)).toHaveText('NULL');
    await expect(pasteCell(page, 1, 1)).toHaveText('b');
    await expect(pending(page)).toHaveText('3 pending changes');

    // Bad binary is shown for typing, to be put right.
    const input = page.getByRole('textbox', { name: 'Edit cell' });
    await toClipboard(page, '0xabc');
    await choose(page, pasteCell(page, 0, 3), 'Paste');
    await expect(input).toHaveValue('0xabc');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toBeFocused();
    await expect(pending(page)).toHaveText('3 pending changes');
    // There, the key is the input's own.
    await toClipboard(page, 'd1');
    await input.press('End');
    await input.press('ControlOrMeta+v');
    await expect(input).toHaveValue('0xabcd1');
    await input.press('Escape');
    await expect(pasteCell(page, 0, 3)).toHaveText('NULL');
    await toClipboard(page, '00 FF 10');
    await pasteCell(page, 0, 3).click();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(pasteCell(page, 0, 3)).toHaveText('0x00ff10');

    await button(page, 'Review changes').click();
    await review(page).getByRole('button', { name: 'Apply' }).click();
    await expect(review(page)).toHaveCount(0);
    await expect(pasteCell(page, 0, 3)).toHaveText('0x00ff10');
    const rows = await databases.query(engine, `SELECT id, name, code FROM ${PASTE} ORDER BY id`);
    expect(rows.map((row) => [String(row.id), row.name, row.code])).toEqual([
      ['1', 'by menu', 'x'],
      ['2', 'b', "by 'key'"],
      ['3', null, 'z'],
    ]);
  });
}

test('Paste takes a copied cell as it was, and works with Set NULL on a new row', async ({ page, server, databases }) => {
  await openPaste(page, server, 'sqlite', databases);
  const value = '{"a": "b\tc"}';
  await toClipboard(page, value);
  await choose(page, pasteCell(page, 0, 1), 'Paste');
  await expect(pasteCell(page, 0, 1)).toHaveText(value);
  await databases.query('sqlite', `UPDATE ${PASTE} SET name = '${value}' WHERE id = 2`);
  await button(page, 'Revert all').click();
  await button(page, 'Reload').click();
  await expect(pasteCell(page, 1, 1)).toHaveText(value);
  // Copy quotes it, as a spreadsheet wants it.
  await choose(page, pasteCell(page, 1, 1), 'Copy');
  await expect(menu(page)).toHaveCount(0);
  await choose(page, pasteCell(page, 0, 2), 'Paste');
  await expect(pasteCell(page, 0, 2)).toHaveText(value);

  await button(page, 'Add row').click();
  const added = page.locator('tr.new td:not(.rn)');
  await toClipboard(page, '10');
  await choose(page, added.nth(0), 'Paste');
  await expect(added.nth(0)).toHaveText('10');
  await toClipboard(page, 'fresh');
  await added.nth(2).click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(added.nth(2)).toHaveText('fresh');
  await choose(page, added.nth(1), 'Set NULL');
  await expect(added.nth(1)).toHaveText('NULL');
  await added.nth(1).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Copy', 'Paste']);
  await page.keyboard.press('Escape');

  await button(page, 'Review changes').click();
  await review(page).getByRole('button', { name: 'Apply' }).click();
  await expect(review(page)).toHaveCount(0);
  expect(await databases.query('sqlite', `SELECT id, name, code FROM ${PASTE} WHERE id IN (1, 10) ORDER BY id`)).toEqual([
    { id: 1, name: 'a', code: value },
    { id: 10, name: null, code: 'fresh' },
  ]);
});

test('the cell menu offers Paste and Set NULL only where they can work', async ({ page, server, databases }) => {
  await openPaste(page, server, 'sqlite', databases);
  await toClipboard(page, 'pasted');
  const items = menu(page).getByRole('menuitem');
  const offers = async (at: Locator, names: string[]) => {
    await at.click({ button: 'right' });
    await expect(items).toHaveText(names);
    await page.keyboard.press('Escape');
  };
  await offers(pasteCell(page, 0, 1), ['Copy', 'Paste', 'Set NULL', ...FILTERS]);
  await offers(pasteCell(page, 0, 2), ['Copy', 'Paste', ...FILTERS]);
  await offers(pasteCell(page, 0, 3), ['Copy', 'Paste', ...FILTERS]);
  await choose(page, pasteCell(page, 0, 1), 'Set NULL');
  await offers(pasteCell(page, 0, 1), ['Copy', 'Paste', ...FILTERS]);
  await button(page, 'Revert all').click();

  await pasteCell(page, 0, 1).click();
  await button(page, 'Delete row').click();
  await offers(pasteCell(page, 0, 1), ['Copy', ...FILTERS]);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(pending(page)).toHaveText('1 pending change');
  await expect(pasteCell(page, 0, 1)).toHaveText('a');

  await button(page, 'New console tab').click();
  await editor(page).fill("SELECT 'shown' AS text");
  await editor(page).press('ControlOrMeta+Enter');
  const shown = page.getByRole('table', { name: 'Result' }).getByText('shown');
  await offers(shown, ['Copy']);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(shown).toBeVisible();
});

test('a read-only table, and one whose columns are not known yet, are not offered what cannot work', async ({ page, server, databases }) => {
  const structure = ({ pathname }: URL) => pathname === API_PATHS.explorerTable;
  await page.route(structure, (route) => route.abort());
  await openPaste(page, server, 'sqlite', databases);
  await pasteCell(page, 0, 1).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Copy', 'Paste', ...FILTERS]);

  rmSync(join(server.dataDir, 'connections.json'), { force: true });
  await page.unroute(structure);
  await openPaste(page, server, 'sqlite', databases, { readOnly: true });
  await toClipboard(page, 'pasted');
  await pasteCell(page, 0, 1).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Copy', ...FILTERS]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(pasteCell(page, 0, 1)).toHaveText('a');
});

test('Paste says when it cannot read the clipboard, and changes only the cell its menu was opened for', async ({ page, server, databases }) => {
  await openPaste(page, server, 'sqlite', databases);
  const says = page.getByRole('alert');
  await page.evaluate(() => (navigator.clipboard.readText = () => Promise.reject(new Error('refused'))));
  await choose(page, pasteCell(page, 0, 1), 'Paste');
  await expect(says).toHaveText('Not pasted: the clipboard is refused here.');
  await page.evaluate(() => (navigator.clipboard.readText = () => Promise.resolve('')));
  await choose(page, pasteCell(page, 0, 1), 'Paste');
  await expect(says).toHaveText('Not pasted: the clipboard holds no text.');
  await expect(pending(page)).toHaveText('No pending changes');

  // The browser asks the user first, who meanwhile goes to another cell.
  const answer = () => page.evaluate(() => (window as unknown as { answer: () => void }).answer());
  await page.evaluate(() => {
    navigator.clipboard.readText = () => new Promise((resolve) => Object.assign(window, { answer: () => resolve('late') }));
  });
  await choose(page, pasteCell(page, 0, 1), 'Paste');
  await pasteCell(page, 2, 2).click();
  await answer();
  await expect(pasteCell(page, 0, 1)).toHaveText('late');
  await expect(pasteCell(page, 2, 2)).toHaveText('z');
  await expect(pending(page)).toHaveText('1 pending change');
  await button(page, 'Revert all').click();

  // Or the rows are others by then.
  await choose(page, pasteCell(page, 0, 1), 'Paste');
  await field(page, 'WHERE').fill('id > 1');
  await field(page, 'WHERE').press('Enter');
  await expect(pasteCell(page, 0, 1)).toHaveText('b');
  await answer();
  await expect(says).toHaveText('Not pasted: the rows have changed since.');
  await expect(pending(page)).toHaveText('No pending changes');
});

test('text that was refused in a cell is not lost to a Paste elsewhere, or to other rows', async ({ page, server, databases }) => {
  await openPaste(page, server, 'sqlite', databases);
  const input = page.getByRole('textbox', { name: 'Edit cell' });
  await pasteCell(page, 0, 3).dblclick();
  await input.fill('0xabc');
  await toClipboard(page, 'not hex');
  await pasteCell(page, 1, 3).click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(page.getByRole('alert')).toHaveText('Not pasted: the text in another cell is not right yet.');
  await expect(pasteCell(page, 0, 3).getByRole('textbox')).toHaveValue('0xabc');

  await button(page, 'Reload').click();
  await page.getByRole('dialog', { name: 'Discard 1 pending change?' }).getByRole('button', { name: 'Keep editing' }).click();
  await expect(pasteCell(page, 0, 3).getByRole('textbox')).toHaveValue('0xabc');
  await input.press('Escape');

  // With no other text open, it is shown to be put right.
  await pasteCell(page, 1, 3).click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(pasteCell(page, 1, 3).getByRole('textbox')).toHaveValue('not hex');
});

test('on a new row the keys act there, and no saved cell looks like the cursor', async ({ page, server, databases }) => {
  await openPaste(page, server, 'sqlite', databases);
  const input = page.getByRole('textbox', { name: 'Edit cell' });
  const saved = page.getByRole('table', { name: `Rows of ${PASTE}` }).locator('td.cur, td[data-selected]');
  await pasteCell(page, 1, 1).click();
  await expect(saved).toHaveCount(1);
  await button(page, 'Add row').click();
  await button(page, 'Add row').click();
  const added = (row: number, col: number) => page.locator('tr.new').nth(row).locator('td:not(.rn)').nth(col);
  await added(0, 1).click();
  await expect(saved).toHaveCount(0);
  for (const key of ['F2', 'Enter']) {
    await page.keyboard.press(key);
    await expect(added(0, 1).getByRole('textbox')).toBeFocused();
    await input.press('Escape');
    await added(0, 1).click();
  }

  // The cursor moves over the new rows, and down to the rows read.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('F2');
  await expect(added(1, 2).getByRole('textbox')).toBeFocused();
  await input.press('Escape');
  await added(1, 2).click();
  await page.keyboard.press('ArrowDown');
  await expect(pasteCell(page, 0, 2)).toHaveClass(/\bcur\b/);
  await expect(pasteCell(page, 0, 2)).toHaveAttribute('data-selected', 'true');
});

test('a table without rows has its keys on a new row', async ({ page, server, databases }) => {
  await openPaste(page, server, 'sqlite', databases);
  await field(page, 'WHERE').fill('id > 10');
  await field(page, 'WHERE').press('Enter');
  await expect(pasteCell(page, 0, 0)).toHaveCount(0);
  await button(page, 'Add row').click();
  await page.locator('tr.new td').nth(1).click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('F2');
  await expect(page.locator('tr.new td').nth(2).getByRole('textbox')).toBeFocused();
});

for (const name of ['Revert all', 'Revert row', 'Delete row']) {
  test(`after ${name} takes the new row away, the toolbar acts on the cell that is highlighted`, async ({ page, server, databases }) => {
    await openPaste(page, server, 'sqlite', databases);
    const added = page.locator('tr.new td');
    // With no cell of a saved row: none is acted on, also not of the next new row.
    await button(page, 'Add row').click();
    await added.nth(1).click();
    await button(page, name).click();
    await expect(added).toHaveCount(0);
    await expect(button(page, 'Set NULL')).toBeDisabled();
    await button(page, 'Add row').click();
    await expect(button(page, 'Set NULL')).toBeDisabled();

    await pasteCell(page, 1, 1).click();
    await added.nth(1).click();
    await button(page, name).click();
    await expect(added).toHaveCount(0);
    await expect(pasteCell(page, 1, 1)).toHaveClass(/\bcur\b/);
    await button(page, 'Set NULL').click();
    await expect(pasteCell(page, 1, 1)).toHaveText('NULL');
    await expect(pending(page)).toHaveText('1 pending change');
  });
}
