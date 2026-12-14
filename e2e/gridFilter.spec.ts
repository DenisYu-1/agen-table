import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { button, connectionTo, editor, expect, field, item, NAMES, test, type TestServer } from './fixtures.ts';

test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'dg_filter';
const grid = (page: Page) => page.getByRole('table', { name: `Rows of ${TABLE}` });
const cell = (page: Page, row: number, col: number) => grid(page).locator(`td[data-r="${row}"][data-c="${col}"]`);
const ids = (page: Page) => grid(page).locator('td[data-c="0"]');
const query = (page: Page) => page.getByLabel('Query', { exact: true });
const where = (page: Page) => field(page, 'WHERE');
const menu = (page: Page) => page.getByRole('menu', { name: 'Cell' });
const menuItem = (page: Page, name: string) => menu(page).getByRole('menuitem', { name, exact: true });
const discard = (page: Page) => page.getByRole('dialog', { name: /^Discard / });

async function choose(page: Page, row: number, col: number, name: 'Add to filter' | 'Filter by this') {
  // Scrolling closes the menu, and is told a frame late.
  await cell(page, row, col).evaluate(async (td) => {
    td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await cell(page, row, col).click({ button: 'right' });
  await menuItem(page, name).click();
  await expect(menu(page)).toHaveCount(0);
}

async function openTable(page: Page, server: TestServer, engine: Engine, databases: WorkerDatabases) {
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
  await item(page, TABLE).dblclick();
  await expect(page.getByRole('toolbar', { name: 'Edit rows' })).toBeVisible();
  await expect(cell(page, 0, 0)).toBeVisible();
}

const HEX = '123e4567e89b12d3a456426614174000';
const UUID = '123e4567-e89b-12d3-a456-426614174000';

/** A column each: its type, the value of the row that is clicked, that of the other row, and what the WHERE field must say. */
const TEXT = { mysql: "'o''neil\\\\ 1\\n2'", mariadb: "'o''neil\\\\ 1\\n2'", postgresql: "E'o''neil\\\\ 1\\n2'", sqlite: "'o''neil\\ 1' || char(10) || '2'" };
const COLUMNS: Record<Engine, [type: string, value: string, other: string, said: string | RegExp][]> = {
  mysql: [
    ['JSON', `'{"b": "q\\\\"x", "a": [1, 2.50]}'`, `'{}'`, /^CAST\(`c5` AS CHAR\) = '\{/],
    ['BINARY(16)', `X'${HEX}'`, `X'${HEX.replace('1', '2')}'`, `\`c6\` = '${UUID}'`],
    ['BIT(12)', "b'100000000001'", "b'1'", '`c7` = 0x0801'],
    ['POINT', "ST_GeomFromText('POINT(1 2)', 4326)", "ST_GeomFromText('POINT(2 2)', 4326)", /^`c8` = X'/],
    ['DATE', "'0000-00-00'", "'2024-01-01'", "CAST(`c9` AS CHAR) = '0000-00-00'"],
  ],
  mariadb: [
    ['JSON', `'{"b": "q\\\\"x", "a": [1, 2.50]}'`, `'{}'`, /^`c5` = '\{/],
    ['BINARY(16)', `X'${HEX}'`, `X'${HEX.replace('1', '2')}'`, `\`c6\` = '${UUID}'`],
    ['BIT(12)', "b'100000000001'", "b'1'", '`c7` = 0x0801'],
    ['UUID', `'${UUID}'`, `'${UUID.replace('1', '2')}'`, `\`c8\` = '${UUID}'`],
  ],
  postgresql: [
    ['JSON', `'{"b" :"q\\"x",  "a": [1, 2.50]}'`, `'{}'`, /^"c5"::text = '\{/],
    ['UUID', `'${UUID}'`, `'${UUID.replace('1', '2')}'`, `"c6" = '${UUID}'`],
    ['BYTEA', `'\\x${HEX}'`, "'\\x00'", `"c7" = '\\x${HEX}'::bytea`],
    ['XML', "'<a>x</a>'", "'<b/>'", `"c8"::text = '<a>x</a>'`],
    ['BOOLEAN', 'true', 'false', `"c9" = 't'`],
    ['TEXT[]', "ARRAY['a,b', 'c\"d']", "'{}'", /^"c10" = '\{/],
    ['DOUBLE PRECISION', "'NaN'", '1', `"c11" = 'NaN'`],
    ['POINT', "'(1,2)'", "'(2,2)'", `"c12"::text = '(1,2)'`],
    // The other rows have the same area, or as many points: `=` compares no more than that.
    ['BOX', "'((0,0),(1,1))'", "'((5,5),(6,6))'", `"c13"::text = '(1,1),(0,0)'`],
    ['CIRCLE', "'<(0,0),1>'", "'<(5,5),1>'", `"c14"::text = '<(0,0),1>'`],
    ['PATH', "'((0,0),(1,1))'", "'((5,5),(6,9))'", `"c15"::text = '((0,0),(1,1))'`],
    ['LSEG', "'((0,0),(1,1))'", "'((0,0),(2,1))'", `"c16"::text = '[(0,0),(1,1)]'`],
    ['LINE', "'{1,2,3}'", "'{1,2,4}'", `"c17"::text = '{1,2,3}'`],
    ['LSEG[]', "ARRAY['((0,0),(1,1))'::lseg]", "'{}'", /^"c18"::text = '\{/],
  ],
  sqlite: [
    ['JSON', `'{"b": "q\\"x", "a": [1, 2.50]}'`, `'{}'`, /^"c5" = '\{/],
    ['BINARY(16)', `X'${HEX}'`, `X'${HEX.replace('1', '2')}'`, `"c6" = '${UUID}'`],
    ['BLOB', "X'00ff'", "X'00'", `"c7" = X'00ff'`],
  ],
};

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: Filter by this finds the clicked row, for each type`, async ({ page, server, databases }) => {
    const datetime = engine === 'postgresql' ? 'TIMESTAMP' : engine === 'sqlite' ? 'DATETIME' : 'DATETIME(6)';
    const columns: (typeof COLUMNS)[Engine] = [
      ['VARCHAR(40)', TEXT[engine], "'other'", /o''neil/],
      ['VARCHAR(40)', 'NULL', "'x'", /^.c1. IS NULL$/],
      [datetime, "'2024-01-02 03:04:05.000006'", "'2024-01-02 03:04:05'", /^.c2. = '2024-01-02 03:04:05.000006'$/],
      ['DATE', "'2024-01-02'", "'2024-01-03'", /^.c3. = '2024-01-02'$/],
      ['DECIMAL(40,20)', engine === 'sqlite' ? '1.5' : '12345678901234567890.12345678901234567891', '12345678901234567890.12345678901234567890', engine === 'sqlite' ? '"c4" = 1.5' : /^.c4. = 12345678901234567890.12345678901234567891$/],
      ...COLUMNS[engine],
    ];
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, ${columns.map(([type], at) => `c${at} ${type}`).join(', ')})`);
    // MySQL stores a zero date only where it is told to let faults pass.
    const insert = engine === 'mysql' ? 'INSERT IGNORE' : 'INSERT';
    await databases.query(
      engine,
      `${insert} INTO ${TABLE} VALUES (1, ${columns.map(([, value]) => value).join(', ')}), (2, ${columns.map(([, , other]) => other).join(', ')})`,
    );
    try {
      await openTable(page, server, engine, databases);
      for (const [at, [, , , said]] of columns.entries()) {
        await test.step(`c${at}`, async () => {
          await expect(ids(page)).toHaveText(['1', '2']);
          await choose(page, 0, at + 1, 'Filter by this');
          await expect(where(page)).toHaveValue(said);
          await expect(ids(page)).toHaveText(['1']);
          await expect(page.getByRole('alert')).toHaveCount(0);
          if ((await where(page).inputValue()).includes(UUID) && engine !== 'postgresql' && columns[at]![0] !== 'UUID') {
            await expect(query(page)).toContainText(`X'${HEX}'`);
          }
          await where(page).fill('');
          await where(page).press('Enter');
        });
      }
    } finally {
      await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    }
  });
}

test('SQLite: Filter by this finds the clicked row where values of a column differ in type', async ({ page, server, databases }) => {
  await databases.query('sqlite', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('sqlite', `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, mixed, b BLOB, r REAL, n INTEGER)`);
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (1, 5, 5, 9e999, 5), (2, '5', 2.5, -9e999, 'z'), (3, 'z', '2.5', 1, 5)`);
  try {
    await openTable(page, server, 'sqlite', databases);
    // By column, the rows found from each row: a value that shows the same may be found too.
    const found = [
      [['1', '2'], ['1', '2'], ['3']],
      [['1'], ['2', '3'], ['2', '3']],
      [['1'], ['2'], ['3']],
      [['1', '3'], ['2'], ['1', '3']],
    ];
    for (const [col, rows] of found.entries()) {
      for (const [row, expected] of rows.entries()) {
        await test.step(`column ${col + 1}, row ${row + 1}`, async () => {
          await choose(page, row, col + 1, 'Filter by this');
          await expect(ids(page)).toHaveText(expected);
          await where(page).fill('');
          await where(page).press('Enter');
          await expect(ids(page)).toHaveText(['1', '2', '3']);
        });
      }
    }
  } finally {
    await databases.query('sqlite', `DROP TABLE IF EXISTS ${TABLE}`);
  }
});

async function openItems(page: Page, server: TestServer, databases: WorkerDatabases) {
  await databases.query('sqlite', `DROP TABLE IF EXISTS ${TABLE}`);
  await databases.query('sqlite', `CREATE TABLE ${TABLE} (id INTEGER PRIMARY KEY, name VARCHAR(20), kind VARCHAR(20))`);
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (1, 'a', 'x'), (2, 'b', 'x'), (3, 'c', 'y'), (4, 'a', 'y')`);
  await openTable(page, server, 'sqlite', databases);
}

test('Add to filter joins to what the field holds, applied or not, and keeps its meaning and the order', async ({ page, server, databases }) => {
  await openItems(page, server, databases);
  await field(page, 'ORDER BY').fill('id DESC');
  await field(page, 'ORDER BY').press('Enter');
  await expect(ids(page)).toHaveText(['4', '3', '2', '1']);

  // The menu says the condition once, and typed text that was not applied is kept.
  await where(page).fill(`name = 'a' OR name = 'b'`);
  await cell(page, 3, 2).click({ button: 'right' });
  await expect(menu(page).getByText(`"kind" = 'x'`)).toHaveCount(1);
  await menuItem(page, 'Add to filter').click();
  await expect(where(page)).toHaveValue(`(name = 'a' OR name = 'b') AND "kind" = 'x'`);
  await expect(ids(page)).toHaveText(['2', '1']);
  await expect(field(page, 'ORDER BY')).toHaveValue('id DESC');

  // Not twice; another value of the same column is added, and finds nothing.
  await choose(page, 0, 2, 'Add to filter');
  await expect(where(page)).toHaveValue(`(name = 'a' OR name = 'b') AND "kind" = 'x'`);
  await choose(page, 0, 1, 'Filter by this');
  await expect(where(page)).toHaveValue(`"name" = 'b'`);
  await expect(ids(page)).toHaveText(['2']);
  await where(page).fill(`"name" = 'c'`);
  await choose(page, 0, 1, 'Add to filter');
  await expect(where(page)).toHaveValue(`"name" = 'c' AND "name" = 'b'`);
  await expect(ids(page)).toHaveCount(0);
});

test('filtering from a cell asks before it drops changes, uses the value read, and leaves the rows on an error', async ({ page, server, databases }) => {
  await openItems(page, server, databases);
  await cell(page, 0, 1).dblclick();
  await page.getByRole('textbox', { name: 'Edit cell' }).fill('edited');
  await page.getByRole('textbox', { name: 'Edit cell' }).press('Enter');
  const pending = page.getByRole('status', { name: 'Pending changes' });
  await expect(pending).toHaveText('1 pending change');

  // By keyboard: the key that chooses must not answer the question.
  await cell(page, 0, 1).click();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toContainText(`"name" = 'a'`);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await discard(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(pending).toHaveText('1 pending change');
  await expect(ids(page)).toHaveText(['1', '2', '3', '4']);
  await expect(cell(page, 0, 1)).toHaveText('edited');
  await choose(page, 0, 1, 'Filter by this');
  await discard(page).getByRole('button', { name: 'Discard' }).click();
  await expect(ids(page)).toHaveText(['1', '4']);
  await expect(pending).toHaveText('No pending changes');

  await where(page).fill('nonsense =');
  await choose(page, 0, 2, 'Add to filter');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(ids(page)).toHaveText(['1', '4']);
});

test('a new row and a Console result have no filter items', async ({ page, server, databases }) => {
  await openItems(page, server, databases);
  await button(page, 'Add row').click();
  await grid(page).locator('tr.new td').nth(2).click({ button: 'right' });
  await expect(menuItem(page, 'Copy')).toBeVisible();
  await expect(menu(page)).not.toContainText(/filter/i);
  await page.keyboard.press('Escape');
  await cell(page, 0, 1).click({ button: 'right' });
  await expect(menuItem(page, 'Filter by this')).toBeVisible();
  await page.keyboard.press('Escape');

  await button(page, 'New console tab').click();
  await editor(page).fill(`SELECT name FROM ${TABLE}`);
  await editor(page).press('ControlOrMeta+Enter');
  await page.getByRole('table', { name: 'Result' }).getByText('b', { exact: true }).click({ button: 'right' });
  await expect(menuItem(page, 'Copy')).toBeVisible();
  await expect(menu(page)).not.toContainText(/filter/i);
});
