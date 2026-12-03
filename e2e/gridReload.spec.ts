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

test('a new Console shows while a table tab is on screen', async ({ page, server, databases }) => {
  await open(page, server, databases);
  await button(page, 'New console tab').click();
  await expect(editor(page)).toBeVisible();
  await expect(grid(page)).toBeHidden();
});
