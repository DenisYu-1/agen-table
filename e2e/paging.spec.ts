import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { APIRequestContext, Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { expect, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
});

const NAMES: Record<Engine, string> = { mysql: 'MySQL', mariadb: 'MariaDB', postgresql: 'PostgreSQL', sqlite: 'SQLite' };
const TABLE = 'paging_numbers';
const NUMBERED = `SELECT n FROM ${TABLE} ORDER BY n`;
/** Much work before the one row of its answer. */
const SLOW =
  `SELECT count(*) FROM ${TABLE} a, ${TABLE} b, ${TABLE} c, ${TABLE} d ` + 'WHERE a.n + b.n + c.n + d.n = 0';

test.beforeAll(async ({ databases }) => {
  const values = Array.from({ length: 1200 }, (_, at) => `(${at + 1})`).join();
  for (const engine of ENGINES) {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `CREATE TABLE ${TABLE} (n INTEGER PRIMARY KEY)`);
    await databases.query(engine, `INSERT INTO ${TABLE} VALUES ${values}`);
  }
});
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
});

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL' });
const status = (page: Page) => page.getByRole('status', { name: 'Run status' });
const numbers = (page: Page) => page.getByRole('table', { name: 'Result' }).locator('tbody td:not(.rn)');

/** A Console on a new Connection to the worker's database on an Engine. */
async function openConsole(
  page: Page,
  request: APIRequestContext,
  server: TestServer,
  engine: Engine,
  databases: WorkerDatabases,
) {
  let connection: object;
  if (engine === 'sqlite') connection = { engine, file: databases.sqlite.file };
  else {
    const { host, port, user, database } = databases[engine];
    connection = { engine, host, port, user, database };
  }
  const saved = await request.post(server.origin + API_PATHS.connections, {
    headers: { [TOKEN_HEADER]: server.token },
    data: { name: 'Shop', ...connection },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'New console').click();
}

async function run(page: Page, sql: string, engine: Engine, databases: WorkerDatabases) {
  await editor(page).fill(sql);
  await editor(page).press('ControlOrMeta+Enter');
  if (engine === 'sqlite') return;
  const dialog = page.getByRole('dialog', { name: /^Password for / });
  await dialog.getByLabel('Password').fill(databases[engine].password);
  await dialog.getByRole('button', { name: 'Connect' }).click();
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: cancel a running query, and go on in the same Console`, async ({
    page,
    request,
    server,
    databases,
  }) => {
    await openConsole(page, request, server, engine, databases);
    await run(page, SLOW, engine, databases);
    await expect(status(page)).toHaveText('Running…');
    // Long enough for the statement to have reached the database.
    await page.waitForTimeout(1000);
    await button(page, 'Cancel').click();
    await expect(status(page)).toHaveText(/^Cancelled · /);
    await expect(button(page, 'Cancel')).toBeHidden();

    await editor(page).fill("SELECT 'still here'");
    await editor(page).press('ControlOrMeta+Enter');
    await expect(numbers(page)).toHaveText(['still here']);
  });
}

test('loads a large result in pages, saying that more rows are unread', async ({
  page,
  request,
  server,
  databases,
}) => {
  await openConsole(page, request, server, 'postgresql', databases);
  await run(page, NUMBERED, 'postgresql', databases);
  await expect(status(page)).toHaveText(/^500 rows, more unread · \d+ ms$/);
  await expect(numbers(page)).toHaveCount(500);

  await button(page, 'Load more rows').click();
  await expect(status(page)).toHaveText(/^1,000 rows, more unread · \d+ ms$/);
  await button(page, 'Load more rows').click();
  await expect(status(page)).toHaveText(/^1,200 rows · \d+ ms$/);
  await expect(numbers(page).last()).toHaveText('1200');
  await expect(button(page, 'Load more rows')).toBeHidden();
});

test('reads on only the last result, and says so when it can no longer be', async ({
  page,
  request,
  server,
  databases,
}) => {
  await openConsole(page, request, server, 'sqlite', databases);
  await editor(page).fill(`${NUMBERED};\n${NUMBERED};`);
  await editor(page).press('ControlOrMeta+a');
  await editor(page).press('ControlOrMeta+Enter');
  await expect(button(page, 'Load more rows')).toBeVisible();
  await page.getByRole('button', { name: 'Statement 1' }).click();
  await expect(button(page, 'Load more rows')).toBeHidden();
  await expect(page.getByText('Run this statement alone to read the rest.')).toBeVisible();

  // A write from another Console of the Connection ends the reading.
  await button(page, 'New console').click();
  await editor(page).fill(`UPDATE ${TABLE} SET n = n WHERE n = 1`);
  await editor(page).press('ControlOrMeta+Enter');
  await expect(status(page)).toHaveText(/^1 row affected · \d+ ms$/);
  await page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab').first().click();
  await page.getByRole('button', { name: 'Statement 2' }).click();
  await button(page, 'Load more rows').click();
  await expect(page.getByText(/no longer being read/)).toBeVisible();
  await expect(button(page, 'Load more rows')).toBeHidden();
  await expect(numbers(page)).toHaveCount(500);
});
