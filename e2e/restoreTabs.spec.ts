import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type OpenConsoles } from '@agentable/shared';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test, type TestServer } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
});

const headers = (server: TestServer) => ({ [TOKEN_HEADER]: server.token });

async function save(request: APIRequestContext, server: TestServer, connection: object) {
  const res = await request.post(server.origin + API_PATHS.connections, { headers: headers(server), data: connection });
  expect(res.ok()).toBe(true);
}

/** Waits until the server has these tabs: their texts, in order. */
const saved = (request: APIRequestContext, server: TestServer, texts: string[]) =>
  expect
    .poll(async () => {
      const res = await request.get(server.origin + API_PATHS.consoleTabs, { headers: headers(server) });
      return ((await res.json()) as OpenConsoles).tabs.map(({ text }) => text);
    })
    .toEqual(texts);

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL' });
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
const cells = (page: Page) => page.getByRole('table', { name: 'Result' }).locator('tbody td:not(.rn)');

/** The app as it is after a start: nothing of the page before is left, its storage included. */
async function restart(page: Page, server: TestServer) {
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await page.goto(server.url);
  await button(page, 'Workbench').click();
}

/** What would connect to a database or run something on it. */
function watchForWork(page: Page) {
  const done: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    const connects = pathname === API_PATHS.explorer && request.method() === 'POST';
    if (connects || pathname === API_PATHS.consoleRun) done.push(pathname);
  });
  return done;
}

test('the tabs, their order, text and Connection are back after a restart, and nothing is run', async ({
  page,
  request,
  server,
  databases,
}) => {
  const lite = { engine: 'sqlite', file: databases.sqlite.file };
  await save(request, server, { name: 'Shop', ...lite, color: 'green' });
  await save(request, server, { name: 'Live', ...lite, color: 'red' });
  await page.goto(server.url);
  await button(page, 'Workbench').click();

  await button(page, 'New console').click();
  await editor(page).fill("SELECT 'in shop'");
  await button(page, 'Switch connection').click();
  await page.getByRole('group', { name: 'Connections' }).getByRole('button', { name: /^Live/ }).click();
  await button(page, 'New console').click();
  await editor(page).fill("SELECT 'in live'\n-- second line");
  await button(page, 'New console tab').click();
  await tabs(page).nth(1).click();
  await saved(request, server, ["SELECT 'in shop'", "SELECT 'in live'\n-- second line", '']);

  const work = watchForWork(page);
  await restart(page, server);

  await expect(tabs(page)).toHaveText(['console Shop', 'console 2 Live', 'console 3 Live']);
  await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs(page).nth(1).locator('..')).toHaveAttribute('data-color', 'red');
  await expect(editor(page).locator('.cm-line')).toHaveText(["SELECT 'in live'", '-- second line']);
  await tabs(page).nth(0).click();
  await expect(editor(page)).toHaveText("SELECT 'in shop'");
  await expect(page.getByRole('contentinfo')).toContainText('Shop · not connected');
  expect(work).toEqual([]);

  // A restored Console is one like any other.
  await editor(page).press('ControlOrMeta+Enter');
  await expect(cells(page)).toHaveText(['in shop']);

  // What was closed stays closed.
  await button(page, 'Close console 2').click();
  await saved(request, server, ["SELECT 'in shop'", '']);
  await restart(page, server);
  await expect(tabs(page)).toHaveText(['console Shop', 'console 3 Live']);
  await expect(tabs(page).nth(0)).toHaveAttribute('aria-selected', 'true');
});

test('what was typed just before leaving is kept', async ({ page, request, server, databases }) => {
  await save(request, server, { name: 'Shop', engine: 'sqlite', file: databases.sqlite.file });
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'New console').click();
  await saved(request, server, ['']);

  // The page's timers stand still: only leaving can save what follows.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await editor(page).fill('SELECT 1');
  await page.goto('about:blank');
  await saved(request, server, ['SELECT 1']);
});

test('a tab whose Connection is gone keeps its text', async ({ page, request, server, databases }) => {
  await save(request, server, { name: 'Shop', engine: 'sqlite', file: databases.sqlite.file });
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'New console').click();
  await editor(page).fill('SELECT 42');
  await saved(request, server, ['SELECT 42']);

  rmSync(join(server.dataDir, 'connections.json'));
  await restart(page, server);
  await expect(page.getByText('No connections yet.')).toBeVisible();
  await expect(tabs(page)).toHaveText(['console']);
  await expect(editor(page)).toHaveText('SELECT 42');
  await expect(page.getByText('Its connection is gone.')).toBeVisible();
  await expect(button(page, 'Run')).toBeDisabled();

  await editor(page).fill('SELECT 43');
  await saved(request, server, ['SELECT 43']);
  await restart(page, server);
  await expect(editor(page)).toHaveText('SELECT 43');
});

test('a tab opened from a Saved query still offers its name', async ({ page, request, server, databases }) => {
  rmSync(join(server.dataDir, 'queries'), { recursive: true, force: true });
  await save(request, server, { name: 'Shop', engine: 'sqlite', file: databases.sqlite.file });
  const data = { name: 'daily check', text: 'SELECT 7' };
  const res = await request.post(server.origin + API_PATHS.savedQueries, { headers: headers(server), data });
  expect(res.ok()).toBe(true);
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'Saved queries').click();
  await page.getByRole('list', { name: 'Saved queries' }).getByRole('button').click();
  await saved(request, server, ['SELECT 7']);

  await restart(page, server);
  await expect(tabs(page)).toHaveText(['daily check Shop']);
  await button(page, 'Save…').click();
  await expect(page.getByRole('dialog', { name: 'Save query' }).getByLabel('Name')).toHaveValue('daily check');
});

test('says when the saved tabs cannot be read, and leaves them as they are', async ({ page, request, server }) => {
  const path = join(server.dataDir, 'consoles.json');
  writeFileSync(path, '{ half');
  await save(request, server, { name: 'Shop', engine: 'sqlite', file: '/nowhere.sqlite' });
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await expect(page.getByRole('alert')).toContainText('consoles.json');

  // Consoles still work; they are just not kept.
  await button(page, 'New console').click();
  await editor(page).fill('SELECT 1');
  await page.goto('about:blank');
  expect(readFileSync(path, 'utf8')).toBe('{ half');
});
