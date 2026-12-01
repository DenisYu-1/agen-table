import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENTABLE_STORE, API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { APIRequestContext, Page } from '@playwright/test';
import { ENGINES, type Engine, type WorkerDatabases } from '../test/engines.ts';
import { expect, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const path of ['connections.json', 'projects.json', 'queries']) {
    rmSync(join(server.dataDir, path), { recursive: true, force: true });
  }
});

const NAMES: Record<Engine, string> = { mysql: 'MySQL', mariadb: 'MariaDB', postgresql: 'PostgreSQL', sqlite: 'SQLite' };

/** A saved Connection to the worker's database on an Engine. */
function connectionTo(engine: Engine, databases: WorkerDatabases) {
  if (engine === 'sqlite') return { engine, file: databases.sqlite.file };
  const { host, port, user, database } = databases[engine];
  return { engine, host, port, user, database };
}

async function post(request: APIRequestContext, server: TestServer, path: string, data: object) {
  const res = await request.post(server.origin + path, { headers: { [TOKEN_HEADER]: server.token }, data });
  expect(res.ok()).toBe(true);
}

async function openWorkbench(page: Page, server: TestServer) {
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL' });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
const cells = (page: Page) => page.getByRole('table', { name: 'Result' }).locator('tbody td:not(.rn)');
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Save query' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Saved queries' });
const saved = (page: Page) => panel(page).getByRole('list', { name: 'Saved queries' }).getByRole('button');

/** Saves the Console on screen under a name; `place` is a Project's name, or left out only for me. */
async function save(page: Page, name: string, place = 'Only for me') {
  await button(page, 'Save…').click();
  await dialog(page).getByLabel('Name').fill(name);
  await dialog(page).getByLabel('Save in').selectOption({ label: place });
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
}

for (const engine of ENGINES) {
  test(`${NAMES[engine]}: save a query and reopen it`, async ({ page, request, server, databases }) => {
    // The SQLite file is made by the first thing done with it, which may be this.
    if (engine === 'sqlite') await databases.query(engine, 'SELECT 1');
    await post(request, server, API_PATHS.connections, { name: 'Shop', ...connectionTo(engine, databases) });
    await openWorkbench(page, server);
    await button(page, 'New console').click();
    const sql = "SELECT 'kept' AS note\n-- for later";
    await editor(page).fill(sql);

    await save(page, 'daily check');
    await expect(dialog(page)).toBeHidden();
    const file = join(server.dataDir, 'queries', 'daily check.sql');
    await expect(page.getByRole('status').filter({ hasText: 'Saved to' })).toHaveText(`Saved to ${file}`);
    expect(readFileSync(file, 'utf8')).toBe(sql);

    // Nothing of it is left on the page, nor among the kept tabs: what comes back is the file's.
    const forgotten = page.waitForResponse((res) => res.url().endsWith(API_PATHS.consoleTabs));
    await button(page, 'Close console').click();
    await forgotten;
    await page.reload();
    await button(page, 'Workbench').click();
    await button(page, 'Saved queries').click();
    await expect(saved(page)).toHaveText(["daily checkmineSELECT 'kept' AS note -- for later"]);
    await saved(page).click();
    await expect(tabs(page)).toHaveText(['daily check Shop']);
    await expect(editor(page)).toHaveText("SELECT 'kept' AS note-- for later");

    await editor(page).press('ControlOrMeta+Enter');
    if (engine !== 'sqlite') {
      const asked = page.getByRole('dialog', { name: /^Password for / });
      await asked.getByLabel('Password').fill(databases[engine].password);
      await asked.getByRole('button', { name: 'Connect' }).click();
    }
    await expect(cells(page)).toHaveText(['kept']);
  });
}

test('saves into a Project, and replaces a query only when told to', async ({ page, request, server, databases }) => {
  const root = mkdtempSync(join(tmpdir(), 'agentable-e2e-queries-'));
  const project = join(root, 'shop');
  mkdirSync(project);
  await post(request, server, API_PATHS.projects, { path: project });
  await post(request, server, API_PATHS.connections, { name: 'Shop', ...connectionTo('sqlite', databases), project });
  await openWorkbench(page, server);
  await button(page, 'Saved queries').click();
  await expect(panel(page)).toContainText('Nothing saved yet');
  await button(page, 'New console').click();

  await editor(page).fill('SELECT 1');
  await button(page, 'Save…').click();
  // The Project of the Console's Connection is offered first.
  await expect(dialog(page).getByLabel('Save in')).toHaveValue(project);
  await button(page, 'Cancel').click();

  await save(page, 'shared', 'shop');
  const file = join(project, AGENTABLE_STORE.projectFolder, 'queries', 'shared.sql');
  await expect(saved(page)).toHaveText(['sharedshopSELECT 1']);
  expect(readFileSync(file, 'utf8')).toBe('SELECT 1');

  await editor(page).fill('SELECT 2');
  await button(page, 'Save…').click();
  // As it was saved: only Save is left to press.
  await expect(dialog(page).getByLabel('Name')).toHaveValue('shared');
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('already there');
  expect(readFileSync(file, 'utf8')).toBe('SELECT 1');
  await dialog(page).getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(saved(page)).toHaveText(['sharedshopSELECT 2']);
  expect(readFileSync(file, 'utf8')).toBe('SELECT 2');

  await save(page, '../escape');
  await expect(dialog(page).getByRole('alert')).toContainText('cannot be named');
  rmSync(root, { recursive: true, force: true });
});
