import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler, launchToken, memorySecrets } from '@agentable/server';
import { AGENTABLE_STORE, API_PATHS, TOKEN_HEADER, TOKEN_QUERY_PARAM, type Engine } from '@agentable/shared';
import { expect, test as base, type APIRequestContext, type Page } from '@playwright/test';
import { preview } from 'vite';
import { createWorkerDatabases, type WorkerDatabases } from '../test/engines.ts';

export { expect };

export interface TestServer {
  /** The page, with this server's token. */
  url: string;
  origin: string;
  token: string;
  dataDir: string;
  homeDir: string;
}

const appRoot = fileURLToPath(new URL('../packages/app', import.meta.url));

export const test = base.extend<{ noOpenTabs: void }, { server: TestServer; databases: WorkerDatabases }>({
  /** The Console tabs and Projects a test left would be there again in the next one of its worker. */
  noOpenTabs: [
    async ({ server }, use) => {
      for (const file of ['consoles.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
      await use();
    },
    { auto: true },
  ],

  /** One per worker: a database of its own on every Engine. Needs the test engines (`pnpm engines:up`). */
  databases: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, workerInfo) => {
      const databases = await createWorkerDatabases(workerInfo.workerIndex);
      await use(databases);
      await databases.drop();
    },
    { scope: 'worker' },
  ],

  /** One per worker: the built app and the Embedding API on a free port, with folders and secrets of its own. */
  server: [
    // Playwright reads the fixtures a fixture needs from this pattern, even when there are none.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      if (!existsSync(join(appRoot, 'dist/index.html'))) throw new Error('The app is not built: run `pnpm test:e2e`.');
      const root = mkdtempSync(join(tmpdir(), 'agentable-e2e-'));
      const dataDir = join(root, 'data');
      const homeDir = join(root, 'home');
      mkdirSync(dataDir);
      mkdirSync(homeDir);
      const token = launchToken();
      const handler = createHandler({
        token,
        dataDir,
        homeDir,
        store: AGENTABLE_STORE,
        secrets: memorySecrets(),
        // Another Store's, for the Cross-check: never the user's own keychain.
        keychain: () => memorySecrets(),
      });
      const web = await preview({
        root: appRoot,
        preview: { host: '127.0.0.1', port: 0, open: false },
        plugins: [{ name: 'agentable-api', configurePreviewServer: (s) => void s.middlewares.use(handler) }],
      });
      const origin = `http://127.0.0.1:${(web.httpServer.address() as AddressInfo).port}`;

      await use({ url: `${origin}/?${TOKEN_QUERY_PARAM}=${token}`, origin, token, dataDir, homeDir });

      await web.close();
      await handler.close();
      rmSync(root, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});

export const NAMES: Record<Engine, string> = { mysql: 'MySQL', mariadb: 'MariaDB', postgresql: 'PostgreSQL', sqlite: 'SQLite' };

/** A saved Connection to the worker's database on an Engine. */
export function connectionTo(engine: Engine, databases: WorkerDatabases) {
  if (engine === 'sqlite') return { engine, file: databases.sqlite.file };
  const { host, port, user, database } = databases[engine];
  return { engine, host, port, user, database };
}

export const tree = (page: Page) => page.getByRole('tree', { name: 'Database objects' });

export const item = (page: Page, name: string) => tree(page).getByRole('treeitem', { name, exact: true });

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

export const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL' });

export const status = (page: Page) => page.getByRole('status', { name: 'Run status' });

export const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });

export async function post(request: APIRequestContext, server: TestServer, path: string, data: object) {
  const res = await request.post(server.origin + path, { headers: { [TOKEN_HEADER]: server.token }, data });
  expect(res.ok()).toBe(true);
}

export const tabs = (page: Page) => page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');

/** The text of every file below a folder. */
export const written = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((path) => join(dir, path))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, 'utf8'));

export const mode = (page: Page) => page.getByRole('combobox', { name: 'Mode' });

export const LIGHT = 'rgb(242, 242, 243)';

export const DARK = 'rgb(21, 23, 26)';

export const shell = (page: Page) => page.locator('.agentable');

export const list = (page: Page, name: string) => page.getByRole('list', { name, exact: true }).getByRole('listitem');

export const aside = (page: Page) => page.getByRole('complementary', { name: 'Connection test' });

/** Saves a Connection, with `change` to it, connects to it in the Workbench and opens a table that has rows. */
export async function openTable(
  page: Page,
  server: TestServer,
  engine: Engine,
  databases: WorkerDatabases,
  table: string,
  change: object = {},
) {
  await post(page.request, server, API_PATHS.connections, { name: 'Shop', ...connectionTo(engine, databases), ...change });
  await page.goto(server.url);
  await button(page, 'Workbench').click();
  await button(page, 'Connect Shop').click();
  if (engine !== 'sqlite') {
    const dialog = page.getByRole('dialog', { name: /^Password for / });
    await dialog.getByLabel('Password').fill(databases[engine].password);
    await dialog.getByRole('button', { name: 'Connect' }).click();
  }
  await item(page, table).dblclick();
  await expect(page.getByRole('table', { name: `Rows of ${table}` }).locator('td[data-r="0"][data-c="0"]')).toBeVisible();
  // Said once the server has answered whether the rows can be changed; until then a double-click does nothing.
  await expect(page.getByRole('toolbar', { name: 'Edit rows' }).or(page.getByRole('status', { name: 'Read only' }))).toBeVisible();
}
