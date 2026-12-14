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

const TABLE = 'dg_items';
const ROWS = 300;

test.beforeAll(async ({ databases }) => {
  const values = Array.from(
    { length: ROWS },
    (_, at) => `(${at + 1}, 'n${String(ROWS - at).padStart(3, '0')}', ${at % 10 === 0 ? 'NULL' : 1})`,
  ).join();
  for (const engine of ENGINES) {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, 'DROP TABLE IF EXISTS dg_parents');
    await databases.query(engine, 'CREATE TABLE dg_parents (id INTEGER PRIMARY KEY)');
    await databases.query(engine, 'INSERT INTO dg_parents VALUES (1)');
    await databases.query(
      engine,
      `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name VARCHAR(20), parent_id INTEGER, FOREIGN KEY (parent_id) REFERENCES dg_parents (id))`,
    );
    await databases.query(engine, `INSERT INTO ${TABLE} VALUES ${values}`);
  }
});
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, 'DROP TABLE IF EXISTS dg_parents');
  }
});

const grid = (page: Page) => page.getByRole('table', { name: `Rows of ${TABLE}` });
const cells = (page: Page) => grid(page).locator('tbody td:not(.rn)');
const count = (page: Page) => page.getByRole('status', { name: 'Row count' });
const query = (page: Page) => page.getByLabel('Query', { exact: true });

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

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: open a table, filter it and sort it`, async ({ page, server, databases }) => {
    await openTable(page, server, engine, databases);

    // The first rows, drawn as they are in view, and the total.
    await expect(cells(page).first()).toHaveText('1');
    await expect(count(page)).toHaveText(`${ROWS} rows`);
    expect(await cells(page).count()).toBeLessThan(ROWS * 3);
    await expect(query(page)).toContainText('SELECT * FROM');
    await expect(query(page)).toContainText(TABLE);

    // The header says what each column is.
    const id = grid(page).getByRole('columnheader', { name: /^id/ });
    await expect(id.getByRole('img', { name: 'Primary key' })).toBeVisible();
    await expect(id).toContainText(/int/i);
    const parent = grid(page).getByRole('columnheader', { name: /^parent_id/ });
    await expect(parent.getByRole('img', { name: 'Foreign key' })).toBeVisible();
    await expect(grid(page).getByRole('columnheader', { name: /^name/ }).getByRole('img')).toHaveCount(0);

    // Pages are read as the grid is scrolled.
    const scroller = grid(page).locator('xpath=..');
    await scroller.evaluate((box) => box.scrollTo(0, box.scrollHeight));
    await expect(cells(page).last()).toHaveText(/^(1|NULL)$/);
    await expect(grid(page).locator('tbody td.rn:not(.pad)').last()).toHaveText(String(ROWS));
    await expect(grid(page).locator('tbody td:not(.rn):has-text("…")')).toHaveCount(0);
    await scroller.evaluate((box) => box.scrollTo(0, 0));

    // WHERE
    await field(page, 'WHERE').fill('id > 295');
    await field(page, 'WHERE').press('Enter');
    await expect(count(page)).toHaveText('5 rows');
    await expect(cells(page).first()).toHaveText('296');
    await expect(query(page)).toContainText('id > 295');

    // A refusal is shown, and the grid keeps its rows.
    await field(page, 'WHERE').fill('no_such_column = 1');
    await field(page, 'WHERE').press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: 'no_such_column' })).toBeVisible();
    await expect(count(page)).toHaveText('5 rows');
    await expect(cells(page).first()).toHaveText('296');

    // ORDER BY, from a header.
    await field(page, 'WHERE').fill('id > 295');
    await field(page, 'WHERE').press('Enter');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await grid(page).getByRole('columnheader', { name: /^name/ }).getByRole('button').click();
    await expect(field(page, 'ORDER BY')).toHaveValue(/name/);
    await expect(grid(page).getByRole('columnheader', { name: /^name/ })).toHaveAttribute('aria-sort', 'ascending');
    await expect(cells(page).first()).toHaveText('300');
    await expect(query(page)).toContainText('ORDER BY');
    await grid(page).getByRole('columnheader', { name: /^name/ }).getByRole('button').click();
    await expect(field(page, 'ORDER BY')).toHaveValue(/ DESC$/);
    await expect(cells(page).first()).toHaveText('296');
    await grid(page).getByRole('columnheader', { name: /^name/ }).getByRole('button').click();
    await expect(field(page, 'ORDER BY')).toHaveValue('');

    // ORDER BY, typed.
    await field(page, 'ORDER BY').fill('id DESC');
    await field(page, 'ORDER BY').press('Enter');
    await expect(cells(page).first()).toHaveText('300');
  });
}

test('a Read-only connection shows the rows of a table', async ({ page, server, databases }) => {
  await openTable(page, server, 'sqlite', databases, { readOnly: true });
  await expect(count(page)).toHaveText(`${ROWS} rows`);
  await field(page, 'WHERE').fill('id = 1); DELETE FROM dg_items; --');
  await field(page, 'WHERE').press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await field(page, 'WHERE').fill('');
  await field(page, 'WHERE').press('Enter');
  await expect(count(page)).toHaveText(`${ROWS} rows`);
});

test('every row is as tall as the grid counts on, so it stays still at its end', async ({ page, server, databases }) => {
  const table = 'dg_lines';
  await databases.query('sqlite', `DROP TABLE IF EXISTS ${table}`);
  await databases.query('sqlite', `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, note TEXT)`);
  const values = Array.from({ length: ROWS }, (_, at) => `(${at + 1}, '${at % 3 ? 'one' : 'one\ntwo\nthree'}')`).join();
  await databases.query('sqlite', `INSERT INTO ${table} VALUES ${values}`);
  try {
    await openTable(page, server, 'sqlite', databases, {}, table);
    const rows = page.getByRole('table', { name: `Rows of ${table}` });
    const scroller = rows.locator('xpath=..');
    const heights = () =>
      rows.locator('tbody tr:not([aria-hidden])').evaluateAll((all) => [...new Set(all.map((row) => row.getBoundingClientRect().height))]);
    const note = rows.locator('td[data-r="0"][data-c="1"]');
    await expect(note).toHaveText('one↵two↵three');
    expect(await heights()).toEqual([25]);
    await note.dblclick();
    await expect(page.getByLabel('Edit cell')).toBeVisible();
    expect(await heights()).toEqual([25]);
    await page.keyboard.press('Escape');

    // Whether rows of a wrong height make it jump depends on how tall the view is.
    for (const height of [600, 607, 613, 620, 627]) {
      await page.setViewportSize({ width: 1280, height });
      await scroller.evaluate((box) => box.scrollTo(0, box.scrollHeight));
      await expect(rows.locator('tbody td.rn:not(.pad)').last()).toHaveText(String(ROWS));
      await expect(rows.locator('tbody td:has-text("…")')).toHaveCount(0);
      const places = await scroller.evaluate(async (box) => {
        const seen = new Set<number>();
        for (let frame = 0; frame < 20; frame++) {
          await new Promise(requestAnimationFrame);
          seen.add(box.scrollTop);
        }
        return [...seen];
      });
      expect(places, `at a height of ${height}`).toHaveLength(1);
    }
  } finally {
    await databases.query('sqlite', `DROP TABLE IF EXISTS ${table}`);
  }
});
