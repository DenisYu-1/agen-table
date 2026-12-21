import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, field, openTable, test } from './fixtures.ts';

test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg_complete';

test.beforeEach(async ({ databases }) => {
  await databases.query('sqlite', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('sqlite', `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, user_id INTEGER, "full name" TEXT, "order" INTEGER)`);
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (1, 5, 'a', 2), (2, 6, 'b', 1)`);
});

const rows = (page: Page) => page.getByRole('table', { name: `Rows of ${TABLE}` }).locator('td[data-c="0"]');
const options = (page: Page, name: string) => page.getByRole('listbox', { name: `${name} columns` }).getByRole('option');

for (const name of ['WHERE', 'ORDER BY']) {
  test(`${name} lists the matching columns, prefix first, and Enter with none highlighted applies`, async ({ page, server, databases }) => {
    await openTable(page, server, 'sqlite', databases, TABLE);
    const input = field(page, name);
    await input.click();
    await input.pressSequentially('id');
    await expect(options(page, name)).toHaveText(['id', 'user_id']);
    await expect(options(page, name).locator('[aria-selected="true"]')).toHaveCount(0);

    await input.fill('');
    await expect(options(page, name)).toHaveCount(0);
    await input.press('Control+Space');
    await expect(options(page, name)).toHaveText(['id', 'user_id', 'full name', 'order']);

    // Enter applies what is typed: the list does not take it.
    await input.fill('');
    await input.pressSequentially(name === 'WHERE' ? 'id = 2' : 'id DESC');
    await input.press('Enter');
    await expect(rows(page)).toHaveText(name === 'WHERE' ? ['2'] : ['2', '1']);
  });
}

test('Tab and Enter insert the highlighted column, quoted only where needed; Esc dismisses', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, TABLE);
  const where = field(page, 'WHERE');
  await where.click();
  await where.pressSequentially('us');
  await where.press('ArrowDown');
  await where.press('Tab');
  await expect(where).toHaveValue('user_id');
  await expect(options(page, 'WHERE')).toHaveCount(0);

  await where.fill('');
  await where.pressSequentially('full = 1 AND ful');
  await where.press('ArrowDown');
  await where.press('Enter');
  await expect(where).toHaveValue('full = 1 AND "full name"');
  // Enter inserted: nothing was applied.
  await expect(rows(page)).toHaveCount(2);

  await where.fill('');
  await where.pressSequentially('ord');
  await where.press('ArrowDown');
  await where.press('Tab');
  await expect(where).toHaveValue('"order"');

  await where.fill('');
  await where.pressSequentially('i');
  await expect(options(page, 'WHERE')).not.toHaveCount(0);
  await where.press('Escape');
  await expect(options(page, 'WHERE')).toHaveCount(0);
  await expect(where).toHaveValue('i');
});
