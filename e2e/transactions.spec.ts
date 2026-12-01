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
const TABLE = 'transaction_rows';

test.beforeAll(async ({ databases }) => {
  for (const engine of ENGINES) {
    await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
    await databases.query(engine, `CREATE TABLE ${TABLE} (id INTEGER)`);
  }
});
test.afterAll(async ({ databases }) => {
  for (const engine of ENGINES) await databases.query(engine, `DROP TABLE IF EXISTS ${TABLE}`);
});

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL' });
const status = (page: Page) => page.getByRole('status', { name: 'Run status' });
const transaction = (page: Page) => page.getByRole('status', { name: 'Transaction' });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');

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

async function run(page: Page, sql: string) {
  await editor(page).fill(sql);
  await editor(page).press('ControlOrMeta+Enter');
}

/** The first run of a Console on a server asks for its password. */
async function signIn(page: Page, engine: Engine, databases: WorkerDatabases) {
  if (engine === 'sqlite') return;
  const dialog = page.getByRole('dialog', { name: /^Password for / });
  await dialog.getByLabel('Password').fill(databases[engine].password);
  await dialog.getByRole('button', { name: 'Connect' }).click();
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: roll back, and commit, what ran in manual mode`, async ({
    page,
    request,
    server,
    databases,
  }) => {
    await databases.query(engine, `DELETE FROM ${TABLE}`);
    await openConsole(page, request, server, engine, databases);
    await button(page, 'Manual').click();
    await expect(page.getByRole('contentinfo')).toContainText('Manual commit');
    await expect(button(page, 'Rollback')).toBeDisabled();

    await run(page, `INSERT INTO ${TABLE} VALUES (1)`);
    await signIn(page, engine, databases);
    await expect(status(page)).toHaveText(/^1 row affected · \d+ ms$/);
    await expect(transaction(page)).toHaveText('Transaction open');
    await expect(button(page, 'Auto-commit')).toBeDisabled();
    await button(page, 'Rollback').click();
    await expect(transaction(page)).toBeHidden();
    await run(page, `SELECT id FROM ${TABLE}`);
    await expect(status(page)).toHaveText(/^0 rows · \d+ ms$/);

    await run(page, `INSERT INTO ${TABLE} VALUES (2)`);
    await expect(status(page)).toHaveText(/^1 row affected · \d+ ms$/);
    await button(page, 'Commit').click();
    await expect(transaction(page)).toBeHidden();
    expect(await databases.query(engine, `SELECT id FROM ${TABLE}`)).toHaveLength(1);
  });
}

test('shows a transaction that the SQL began, and warns before its tab or the page is closed', async ({
  page,
  request,
  server,
  databases,
}) => {
  await databases.query('postgresql', `DELETE FROM ${TABLE}`);
  await openConsole(page, request, server, 'postgresql', databases);
  await run(page, 'BEGIN');
  await signIn(page, 'postgresql', databases);
  await expect(transaction(page)).toHaveText('Transaction open');
  await expect(button(page, 'Commit')).toBeEnabled();
  await run(page, `INSERT INTO ${TABLE} VALUES (1)`);
  await expect(status(page)).toHaveText(/^1 row affected · \d+ ms$/);

  await button(page, 'Close console').click();
  const warning = page.getByRole('dialog', { name: 'Close console?' });
  await warning.getByRole('button', { name: 'Keep open' }).click();
  await expect(tabs(page)).toHaveCount(1);

  // The browser's own question, which the test answers: stay.
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const question = await asked;
  expect(question.type()).toBe('beforeunload');
  await question.dismiss();
  await expect(transaction(page)).toHaveText('Transaction open');

  await run(page, 'SELECT * FROM nowhere');
  await expect(transaction(page)).toHaveText('Transaction failed');
  await expect(button(page, 'Commit')).toBeDisabled();

  await button(page, 'Close console').click();
  await warning.getByRole('button', { name: 'Roll back and close' }).click();
  await expect(tabs(page)).toHaveCount(0);
  expect(await databases.query('postgresql', `SELECT id FROM ${TABLE}`)).toHaveLength(0);
});

test('rolls back when the page is left all the same, and asks nothing without a transaction', async ({
  page,
  request,
  server,
  databases,
}) => {
  await databases.query('sqlite', `DELETE FROM ${TABLE}`);
  await openConsole(page, request, server, 'sqlite', databases);
  await button(page, 'Manual').click();
  await run(page, `INSERT INTO ${TABLE} VALUES (1)`);
  await expect(transaction(page)).toHaveText('Transaction open');

  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  // The session went with the page: its lock on the file is gone.
  await expect
    .poll(() => databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (2)`).then(() => 'written', String))
    .toBe('written');
  expect(await databases.query('sqlite', `SELECT id FROM ${TABLE}`)).toEqual([{ id: 2 }]);

  // The mode is the tab's, and comes back with it. With nothing open, nothing is asked.
  await button(page, 'Workbench').click();
  await expect(button(page, 'Manual')).toHaveAttribute('aria-pressed', 'true');
  await expect(transaction(page)).toBeHidden();
  await button(page, 'Close console').click();
  await expect(tabs(page)).toHaveCount(0);
});

test('says that a transaction was lost, and runs nothing then', async ({ page, request, server, databases }) => {
  await databases.query('sqlite', `DELETE FROM ${TABLE}`);
  await openConsole(page, request, server, 'sqlite', databases);
  await run(page, 'BEGIN');
  await expect(transaction(page)).toHaveText('Transaction open');
  const headers = { [TOKEN_HEADER]: server.token };
  const list = await (await request.get(server.origin + API_PATHS.connections, { headers })).json();
  await request.put(`${server.origin}${API_PATHS.connections}/${list.connections[0].id}`, {
    headers,
    data: { name: 'Shop', engine: 'sqlite', file: databases.sqlite.file, confirmWrites: 'always' },
  });

  await run(page, `INSERT INTO ${TABLE} VALUES (1)`);
  await expect(page.getByText(/The transaction was lost: .* Nothing was run\./)).toBeVisible();
  await expect(transaction(page)).toBeHidden();
  expect(await databases.query('sqlite', `SELECT id FROM ${TABLE}`)).toHaveLength(0);
});
