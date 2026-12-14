import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, expect, field, item, NAMES, test, type TestServer } from './fixtures.ts';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const grid = (page: Page, table: string) => page.getByRole('table', { name: `Rows of ${table}` });
const cell = (page: Page, table: string, row: number, column: number) =>
  grid(page, table).locator(`td[data-r="${row}"][data-c="${column}"]`);
const review = (page: Page) => page.getByRole('dialog', { name: /^Review changes/ });
const input = (page: Page) => page.getByRole('textbox', { name: 'Edit cell' });

async function openTable(page: Page, server: TestServer, engine: Engine, databases: WorkerDatabases, table: string) {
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
  // Said once the server has answered whether the rows can be changed; until then a double-click does nothing.
  await expect(page.getByRole('toolbar', { name: 'Edit rows' })).toBeVisible();
}

const A = '123e4567-e89b-12d3-a456-426614174000';
const B = '00000000-0000-4000-8000-000000000001';
const C = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

for (const engine of ['mysql', 'mariadb'] as const) {
  test(`${NAMES[engine]}: a BINARY(16) column shows, copies, edits and filters as a UUID`, async ({ page, server, databases }) => {
    await databases.query(engine, 'DROP TABLE IF EXISTS dg_uuid');
    await databases.query(engine, 'CREATE TABLE dg_uuid (id BINARY(16) PRIMARY KEY, other BINARY(4), n VARCHAR(10))');
    await databases.query(engine, `INSERT INTO dg_uuid VALUES (UNHEX(REPLACE('${A}', '-', '')), x'00ff10aa', 'a'), (UNHEX(REPLACE('${B}', '-', '')), NULL, 'b')`);
    try {
      await openTable(page, server, engine, databases, 'dg_uuid');
      // Rows come in key order: B, then A.
      await expect(cell(page, 'dg_uuid', 1, 0)).toHaveText(A);
      await expect(cell(page, 'dg_uuid', 1, 1)).toHaveText('0x00ff10aa');

      await cell(page, 'dg_uuid', 1, 0).click();
      await page.keyboard.press('ControlOrMeta+c');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(A);
      await button(page, 'Value').click();
      const panel = page.getByRole('region', { name: 'Value panel' });
      await expect(panel.getByLabel('UUID')).toHaveText(A);
      await expect(panel.getByLabel('Value', { exact: true })).toContainText('12 3e 45 67');

      // Typed as a UUID.
      await cell(page, 'dg_uuid', 0, 0).dblclick();
      await expect(input(page)).toHaveValue(B);
      await input(page).fill('nope');
      await input(page).press('Enter');
      await expect(input(page)).toHaveAttribute('aria-invalid', 'true');
      await input(page).fill(C.toUpperCase());
      await input(page).press('Enter');
      await expect(cell(page, 'dg_uuid', 0, 0)).toHaveText(C);

      // Pasted as a UUID or as hex, and refused as typing is.
      const paste = async (text: string) => {
        await page.evaluate((copied) => navigator.clipboard.writeText(copied), text);
        await cell(page, 'dg_uuid', 0, 0).click();
        await page.keyboard.press('ControlOrMeta+v');
      };
      await paste(A);
      await expect(cell(page, 'dg_uuid', 0, 0)).toHaveText(A);
      await paste('nope');
      await expect(input(page)).toHaveValue('nope');
      await expect(input(page)).toHaveAttribute('aria-invalid', 'true');
      await input(page).press('Escape');
      await expect(cell(page, 'dg_uuid', 0, 0)).toHaveText(A);
      await paste(`0x${C.replaceAll('-', '')}`);
      await expect(cell(page, 'dg_uuid', 0, 0)).toHaveText(C);
      await button(page, 'Review changes').click();
      await review(page).getByRole('button', { name: 'Apply' }).click();
      await expect(review(page)).toHaveCount(0);
      expect(await databases.query(engine, "SELECT n, LOWER(HEX(id)) AS id FROM dg_uuid ORDER BY n")).toEqual([
        { n: 'a', id: A.replaceAll('-', '') },
        { n: 'b', id: C.replaceAll('-', '') },
      ]);

      // Filtered by a UUID.
      const rows = grid(page, 'dg_uuid').locator('tbody tr:not([aria-hidden]):not(.new)');
      await field(page, 'WHERE').fill(`id = '${B}'`);
      await field(page, 'WHERE').press('Enter');
      await expect(rows).toHaveCount(0);
      await field(page, 'WHERE').fill(`id = '${A}'`);
      await field(page, 'WHERE').press('Enter');
      await expect(rows).toHaveCount(1);
    } finally {
      await databases.query(engine, 'DROP TABLE IF EXISTS dg_uuid');
    }
  });
}

const TYPES: Record<Engine, { datetime: string; date: string }> = {
  sqlite: { datetime: 'DATETIME', date: 'DATE' },
  mysql: { datetime: 'DATETIME', date: 'DATE' },
  mariadb: { datetime: 'DATETIME', date: 'DATE' },
  postgresql: { datetime: 'TIMESTAMP', date: 'DATE' },
};

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: date and datetime cells are picked, and odd values stay text`, async ({ page, server, databases }) => {
    await databases.query(engine, 'DROP TABLE IF EXISTS dg_dt');
    const { datetime, date } = TYPES[engine];
    await databases.query(engine, `CREATE TABLE dg_dt (id INTEGER PRIMARY KEY, at ${datetime}, d ${date}, note VARCHAR(30))`);
    await databases.query(engine, `INSERT INTO dg_dt VALUES (1, '2024-01-02 03:04:05', '2024-01-02', 'x')`);
    try {
      await openTable(page, server, engine, databases, 'dg_dt');
      await cell(page, 'dg_dt', 0, 1).dblclick();
      await expect(input(page)).toHaveAttribute('type', 'datetime-local');
      await expect(input(page)).toHaveValue('2024-01-02T03:04:05');
      await input(page).fill('2024-05-06T07:08:09');
      await input(page).press('Enter');
      await expect(cell(page, 'dg_dt', 0, 1)).toHaveText('2024-05-06 07:08:09');

      await cell(page, 'dg_dt', 0, 2).dblclick();
      await expect(input(page)).toHaveAttribute('type', 'date');
      await input(page).fill('2025-12-31');
      await input(page).press('Enter');
      await expect(cell(page, 'dg_dt', 0, 2)).toHaveText('2025-12-31');

      // An edit that is left as it was is not a change.
      await cell(page, 'dg_dt', 0, 1).dblclick();
      await input(page).press('Enter');
      await cell(page, 'dg_dt', 0, 3).dblclick();
      await expect(input(page)).not.toHaveAttribute('type', /date/);
      await input(page).press('Escape');

      await button(page, 'Review changes').click();
      await expect(review(page)).toContainText('2024-05-06 07:08:09');
      await review(page).getByRole('button', { name: 'Apply' }).click();
      await expect(review(page)).toHaveCount(0);
      await expect(cell(page, 'dg_dt', 0, 1)).toHaveText('2024-05-06 07:08:09');
      await expect(cell(page, 'dg_dt', 0, 2)).toHaveText('2025-12-31');
    } finally {
      await databases.query(engine, 'DROP TABLE IF EXISTS dg_dt');
    }
  });
}
