import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, editor, expect, field, item, NAMES, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg_exports';
const ROWS = 450;

test.beforeAll(async ({ databases }) => {
  const values = Array.from({ length: ROWS }, (_, at) => `(${at + 1}, '=cmd|${at + 1}')`).join();
  for (const engine of ENGINES) {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name VARCHAR(20))`);
    await databases.query(engine, `INSERT INTO ${TABLE} VALUES ${values}`);
  }
});
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
});

async function connect(page: Page, server: TestServer, engine: Engine, databases: WorkerDatabases) {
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
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: export a table, a filter of it and a Console result`, async ({ page, server, databases }) => {
    await connect(page, server, engine, databases);
    const folder = join(server.homeDir, 'exports');
    mkdirSync(folder, { recursive: true });
    await item(page, TABLE).dblclick();
    await expect(page.getByRole('table', { name: `Rows of ${TABLE}` })).toBeVisible();

    // The filtered table: every row of the filter, not only the ones that are loaded.
    await field(page, 'WHERE').fill('id > 100');
    await field(page, 'WHERE').press('Enter');
    await expect(page.getByRole('status', { name: 'Row count' })).toHaveText(`${ROWS - 100} rows`);
    await page.getByRole('button', { name: `Export filtered ${TABLE}` }).click();
    const dialog = page.getByRole('dialog', { name: /^Export / });
    const csv = join(folder, 'filtered.csv');
    await dialog.getByLabel('File').fill(csv);
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.getByRole('status', { name: 'Export done' })).toContainText(`Exported ${ROWS - 100} rows to ${csv}`);
    const lines = readFileSync(csv, 'utf8').trimEnd().split('\r\n');
    expect(lines).toHaveLength(ROWS - 100 + 1);
    expect(lines[0]).toBe('id,name');
    // Formulas are neutralized.
    expect(lines[1]).toBe(`101,'=cmd|101`);

    // The same raw, as JSON and as SQL.
    await page.getByRole('button', { name: `Export filtered ${TABLE}` }).click();
    await dialog.getByLabel('Format').selectOption('csv');
    await dialog.getByLabel('Export formulas as they are').check();
    const raw = join(folder, 'raw.csv');
    await dialog.getByLabel('File').fill(raw);
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(readFileSync(raw, 'utf8').split('\r\n')[1]).toBe('101,=cmd|101');

    for (const [format, file] of [['json', 'all.json'], ['sql', 'all.sql'], ['markdown', 'all.md']] as const) {
      await page.getByRole('button', { name: `Export filtered ${TABLE}` }).click();
      await dialog.getByLabel('Format').selectOption(format);
      await dialog.getByLabel('File').fill(join(folder, file));
      await dialog.getByRole('button', { name: 'Export', exact: true }).click();
      await expect(dialog).toBeHidden();
      expect(existsSync(join(folder, file))).toBe(true);
    }
    expect(JSON.parse(readFileSync(join(folder, 'all.json'), 'utf8'))).toHaveLength(ROWS - 100);
    expect(readFileSync(join(folder, 'all.sql'), 'utf8').match(/^INSERT INTO /gm)).toHaveLength(ROWS - 100);
    expect(readFileSync(join(folder, 'all.md'), 'utf8').split('\n')[0]).toBe('| id | name |');

    // A file that is there is not replaced.
    await page.getByRole('button', { name: `Export filtered ${TABLE}` }).click();
    await dialog.getByLabel('File').fill(csv);
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('is there already');
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    // A Console result.
    await button(page, 'New console tab').click();
    // A table tab stays on screen until the Console's tab is chosen.
    await page.getByRole('tab').first().click();
    await editor(page).fill(`SELECT id FROM ${TABLE} WHERE id <= 3 ORDER BY id`);
    await editor(page).press('ControlOrMeta+Enter');
    await expect(page.getByRole('table', { name: 'Result' })).toBeVisible();
    await page.getByRole('button', { name: 'Export result' }).click();
    await dialog.getByLabel('Format').selectOption('markdown');
    const result = join(folder, 'result.md');
    await dialog.getByLabel('File').fill(result);
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('status', { name: 'Export done' }).filter({ hasText: 'Exported 3 rows' })).toBeVisible();
    expect(readFileSync(result, 'utf8')).toBe('| id |\n| --- |\n| 1 |\n| 2 |\n| 3 |\n');
  });
}
