import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import { type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, editor, expect, field, item, test, type TestServer } from './fixtures.ts';

test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg_reload';
const grid = (page: Page) => page.getByRole('table', { name: `Rows of ${TABLE}` });
const dataRows = (page: Page) => grid(page).locator('tbody tr:not([aria-hidden]):not(.new)');
const pending = (page: Page) => page.getByRole('status', { name: 'Pending changes' });
const discard = (page: Page) => page.getByRole('dialog', { name: /^Discard / });

async function open(page: Page, server: TestServer, databases: WorkerDatabases) {
  await databases.query('sqlite', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('sqlite', `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name VARCHAR(20))`);
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (1, 'a'), (2, 'b'), (3, 'c')`);
  const saved = await page.request.post(server.origin + API_PATHS.connections, {
    headers: { [TOKEN_HEADER]: server.token },
    data: { name: 'Shop', ...connectionTo('sqlite', databases) },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'Connect Shop').click();
  await item(page, TABLE).dblclick();
  await expect(grid(page)).toBeVisible();
  // Said once the server has answered whether the rows can be changed; until then a double-click does nothing.
  await expect(page.getByRole('toolbar', { name: 'Edit rows' })).toBeVisible();
}

async function edit(page: Page) {
  await dataRows(page).nth(0).locator('td:not(.rn)').nth(1).dblclick();
  await page.getByRole('textbox', { name: 'Edit cell' }).fill('edited');
  await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
  await expect(pending(page)).toHaveText('1 pending change');
}

test('Reload reads the filter again, and asks before it drops changes', async ({ page, server, databases }) => {
  await open(page, server, databases);
  await field(page, 'WHERE').fill('id >= 2');
  await field(page, 'WHERE').press('Enter');
  await expect(dataRows(page)).toHaveCount(2);

  // Changed elsewhere: Reload sees it, with the same filter.
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (4, 'd')`);
  await button(page, 'Reload').click();
  await expect(dataRows(page)).toHaveCount(3);

  // Cancel keeps the change; confirm drops it.
  await edit(page);
  await button(page, 'Reload').click();
  await discard(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(discard(page)).toHaveCount(0);
  await expect(pending(page)).toHaveText('1 pending change');
  await button(page, 'Reload').click();
  await discard(page).getByRole('button', { name: 'Discard' }).click();
  await expect(pending(page)).toHaveText('No pending changes');
  await expect(dataRows(page).nth(0)).toContainText('b');
});

test('changing the filter and closing the tab ask before they drop changes', async ({ page, server, databases }) => {
  await open(page, server, databases);
  await edit(page);
  await field(page, 'WHERE').fill('id > 1');
  await field(page, 'WHERE').press('Enter');
  await discard(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(pending(page)).toHaveText('1 pending change');

  await button(page, `Close ${TABLE}`).click();
  await discard(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(grid(page)).toBeVisible();
  await button(page, `Close ${TABLE}`).click();
  await discard(page).getByRole('button', { name: 'Discard' }).click();
  await expect(grid(page)).toHaveCount(0);
});

test('the Current row is kept by Reload and cleared by a new filter or sort', async ({ page, server, databases }) => {
  await open(page, server, databases);
  const currentRow = grid(page).locator('tr[aria-current="true"]');
  const selected = grid(page).locator('td[data-selected]');
  const pick = async () => {
    await grid(page).getByRole('cell', { name: 'b', exact: true }).click();
    await expect(currentRow).toContainText('b');
    await expect(button(page, 'Set NULL')).toBeEnabled();
  };
  const cleared = async () => {
    await expect(currentRow).toHaveCount(0);
    await expect(selected).toHaveCount(0);
    await expect(button(page, 'Set NULL')).toBeDisabled();
  };

  await pick();
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (4, 'd')`);
  await button(page, 'Reload').click();
  await expect(dataRows(page)).toHaveCount(4);
  await expect(currentRow).toContainText('b');
  await expect(selected).toHaveCount(1);
  await expect(button(page, 'Set NULL')).toBeEnabled();

  // A filter the database refuses changes no rows, and so keeps it.
  await field(page, 'WHERE').fill('nonsense =');
  await field(page, 'WHERE').press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(currentRow).toContainText('b');

  // Fewer rows than the cursor's place.
  await field(page, 'WHERE').fill('id = 1');
  await field(page, 'WHERE').press('Enter');
  await expect(dataRows(page)).toHaveCount(1);
  await cleared();

  await field(page, 'WHERE').fill('');
  await field(page, 'WHERE').press('Enter');
  await expect(dataRows(page)).toHaveCount(4);
  await pick();
  await grid(page).getByRole('button', { name: 'name' }).click();
  await expect(field(page, 'ORDER BY')).toHaveValue(/name/);
  await cleared();
});

/** Holds the answers for rows until the function it gives is called. */
async function holdRows(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const rows = ({ pathname }: URL) => pathname === API_PATHS.grid;
  await page.route(rows, async (route) => {
    await held;
    await route.continue();
  });
  return async () => {
    release();
    await page.unroute(rows);
  };
}
const at = (page: Page, row: number, col: number) => grid(page).locator(`td[data-r="${row}"][data-c="${col}"]`);
const input = (page: Page) => page.getByRole('textbox', { name: 'Edit cell' });
const menu = (page: Page) => page.getByRole('menu', { name: 'Cell' });
const choose = async (page: Page, row: number, col: number, name: string) => {
  await at(page, row, col).click({ button: 'right' });
  await menu(page).getByRole('menuitem', { name, exact: true }).click();
};

const REPLACE: Record<string, (page: Page) => Promise<unknown>> = {
  'a filter': async (page) => {
    await field(page, 'WHERE').fill('id = 3');
    await field(page, 'WHERE').press('Enter');
  },
  'a sort': (page) => grid(page).getByRole('button', { name: /^id/ }).click(),
  'the cell menu': (page) => choose(page, 2, 1, 'Filter by this'),
  Reload: (page) => button(page, 'Reload').click(),
};
for (const [name, replace] of Object.entries(REPLACE)) {
  test(`no edit is taken while the rows are replaced by ${name}, and edits go on after`, async ({ page, server, databases }) => {
    await open(page, server, databases);
    await field(page, 'ORDER BY').fill('id DESC');
    await field(page, 'ORDER BY').press('Enter');
    await expect(at(page, 0, 0)).toHaveText('3');
    // So that the first row is another one after each of them.
    await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (4, 'd')`);

    const release = await holdRows(page);
    await replace(page);
    await at(page, 0, 1).click();
    await expect(button(page, 'Add row')).toBeDisabled();
    await expect(button(page, 'Set NULL')).toBeDisabled();
    await expect(button(page, 'Delete row')).toBeDisabled();
    await at(page, 0, 1).dblclick();
    await page.keyboard.press('F2');
    await expect(input(page)).toHaveCount(0);
    await at(page, 0, 1).click({ button: 'right' });
    await expect(menu(page).getByRole('menuitem', { name: /^(Paste|Set NULL)$/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await release();

    await expect(button(page, 'Add row')).toBeEnabled();
    await expect(pending(page)).toHaveText('No pending changes');
    const id = await at(page, 0, 0).textContent();
    await edit(page);
    await button(page, 'Review changes').click();
    const review = page.getByRole('dialog', { name: /^Review changes/ });
    await review.getByRole('button', { name: 'Apply' }).click();
    await expect(review).toHaveCount(0);
    expect(await databases.query('sqlite', `SELECT id FROM ${TABLE} WHERE name = 'edited'`)).toEqual([{ id: Number(id) }]);
  });
}

test('a schema change asks before it reads the rows again under changes', async ({ page, server, databases }) => {
  await open(page, server, databases);
  await edit(page);
  await item(page, TABLE).click();
  await page.getByRole('region', { name: 'Details' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('dialog', { name: `Edit columns of ${TABLE}` });
  await form.getByRole('button', { name: 'Add column' }).click();
  await form.getByRole('textbox', { name: 'Name of new column 3' }).fill('extra');
  await form.getByRole('textbox', { name: 'Type of extra' }).fill('integer');
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (0, 'first')`);
  await form.getByRole('button', { name: 'Apply' }).click();
  await discard(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(pending(page)).toHaveText('1 pending change');
  await expect(at(page, 0, 0)).toHaveText('1');
  await expect(at(page, 0, 1)).toHaveText('edited');
  await button(page, 'Reload').click();
  await discard(page).getByRole('button', { name: 'Discard' }).click();
  await expect(at(page, 0, 0)).toHaveText('0');
  await expect(grid(page).getByRole('columnheader', { name: /^extra/ })).toBeVisible();
});

test('the cell menu closes when its row is replaced', async ({ page, server, databases }) => {
  await open(page, server, databases);
  const release = await holdRows(page);
  await button(page, 'Reload').click();
  await at(page, 2, 1).click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await databases.query('sqlite', `DELETE FROM ${TABLE} WHERE id = 2`);
  await release();
  await expect(dataRows(page)).toHaveCount(2);
  await expect(menu(page)).toHaveCount(0);
  await expect(page.getByLabel(`Rows of ${TABLE}, cells`)).toBeFocused();
});

test('a new Console shows while a table tab is on screen', async ({ page, server, databases }) => {
  await open(page, server, databases);
  await button(page, 'New console tab').click();
  await expect(editor(page)).toBeVisible();
  await expect(grid(page)).toBeHidden();
});
