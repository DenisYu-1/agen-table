import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
});

const TABLE = 'guarded_rows';
const ENGINES = ['sqlite', 'postgresql'] as const;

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

/** A Console on a new Connection. */
async function openConsole(page: Page, request: APIRequestContext, server: TestServer, connection: object) {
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

test('confirms a write on staging, with where it goes and how many rows it is expected to write', async ({
  page,
  request,
  server,
  databases,
}) => {
  await databases.query('postgresql', `DELETE FROM ${TABLE}`);
  await databases.query('postgresql', `INSERT INTO ${TABLE} VALUES (1), (2), (3)`);
  await databases.query('postgresql', `ANALYZE ${TABLE}`);
  const { host, port, user, database, password } = databases.postgresql;
  // The test engines' certificates are from no well known authority.
  const connection = { engine: 'postgresql', host, port, user, database, tier: 'staging', tlsMode: 'prefer' };
  await openConsole(page, request, server, connection);
  await run(page, `SELECT id FROM ${TABLE}`);
  const dialogForPassword = page.getByRole('dialog', { name: /^Password for / });
  await dialogForPassword.getByLabel('Password').fill(password);
  await dialogForPassword.getByRole('button', { name: 'Connect' }).click();
  await expect(status(page)).toHaveText(/^3 rows · \d+ ms$/);

  await run(page, `DELETE FROM ${TABLE} WHERE id > 1`);
  const dialog = page.getByRole('dialog', { name: 'Run this write?' });
  await expect(dialog).toContainText('Shop');
  await expect(dialog).toContainText('Staging');
  await expect(dialog.getByRole('listitem')).toContainText(`DELETE FROM ${TABLE} WHERE id > 1`);
  await expect(dialog.getByRole('listitem')).toContainText(/Estimated: \d+ rows? written/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  // What showed before shows still.
  await expect(status(page)).toHaveText(/^3 rows · \d+ ms$/);
  expect(await databases.query('postgresql', `SELECT id FROM ${TABLE}`)).toHaveLength(3);

  await editor(page).press('ControlOrMeta+Enter');
  await dialog.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(status(page)).toHaveText(/^2 rows affected · \d+ ms$/);
  expect(await databases.query('postgresql', `SELECT id FROM ${TABLE}`)).toHaveLength(1);
});

test('warns of a DELETE without WHERE where writes are not confirmed', async ({
  page,
  request,
  server,
  databases,
}) => {
  await databases.query('sqlite', `DELETE FROM ${TABLE}`);
  await databases.query('sqlite', `INSERT INTO ${TABLE} VALUES (1), (2)`);
  await openConsole(page, request, server, { engine: 'sqlite', file: databases.sqlite.file });

  await run(page, `DELETE FROM ${TABLE}`);
  const dialog = page.getByRole('dialog', { name: 'Run without WHERE?' });
  await expect(dialog).toContainText('Local');
  await expect(dialog.getByRole('listitem')).toContainText('No WHERE');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await databases.query('sqlite', `SELECT id FROM ${TABLE}`)).toHaveLength(2);

  await editor(page).press('ControlOrMeta+Enter');
  await dialog.getByRole('button', { name: 'Run anyway' }).click();
  await expect(status(page)).toHaveText(/^2 rows affected · \d+ ms$/);
  expect(await databases.query('sqlite', `SELECT id FROM ${TABLE}`)).toHaveLength(0);
});
