import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its data folder, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
});

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const list = (page: Page, name: string) => page.getByRole('list', { name, exact: true }).getByRole('listitem');
const projectsList = (page: Page) =>
  page.getByRole('complementary', { name: 'Groups' }).getByRole('list', { name: 'Projects' }).getByRole('listitem');
const openDialog = (page: Page) => page.getByRole('dialog', { name: 'Open project folder' });

/** A Project folder in the server's home, holding what `datasources.json` is to say, if anything. */
function project(homeDir: string, name: string, text?: string) {
  const path = join(homeDir, name);
  rmSync(path, { recursive: true, force: true });
  mkdirSync(join(path, '.agentable'), { recursive: true });
  const file = join(path, '.agentable', 'datasources.json');
  if (text !== undefined) writeFileSync(file, text);
  return { path, file };
}

const holding = (...connections: object[]) =>
  JSON.stringify({
    version: 1,
    connections: connections.map((connection, index) => ({
      id: `committed-${index}`,
      updatedAt: '2020-01-01T00:00:00.000Z',
      ...connection,
    })),
  });

async function open(page: Page, path: string) {
  await button(page, 'Open project folder…').click();
  await openDialog(page).getByRole('textbox', { name: 'Folder' }).fill(path);
  await openDialog(page).getByRole('button', { name: 'Open' }).click();
}

test('a teammate opens a pulled Project and is asked once for its password', async ({ page, server, databases }) => {
  const { host, port, user, database, password } = databases.mariadb;
  const shared = { name: 'Team shop', engine: 'mariadb', host, port, user, database };
  const { path, file } = project(server.homeDir, 'pulled', holding(shared));
  await page.goto(server.url);

  await open(page, join(server.homeDir, 'nowhere'));
  await expect(openDialog(page).getByRole('alert')).toContainText('There is no folder');
  await openDialog(page).getByRole('textbox', { name: 'Folder' }).fill(path);
  await page.keyboard.press('Enter');
  await expect(openDialog(page)).toHaveCount(0);

  await expect(projectsList(page)).toContainText('pulled');
  await expect(list(page, 'Connections in pulled')).toContainText('Team shop');
  // Remembered.
  await page.reload();
  await expect(list(page, 'Connections in pulled')).toContainText('Team shop');

  await button(page, 'Edit Team shop').click();
  const prompt = page.getByRole('dialog', { name: /^Password for / });
  const outcome = page.getByRole('complementary', { name: 'Connection test' }).getByRole('status');
  await button(page, 'Test connection').click();
  await expect(prompt).toContainText('No password is kept');
  await prompt.getByLabel('Password', { exact: true }).fill(password);
  await page.keyboard.press('Enter');
  await expect(outcome).toHaveText('The connection works.');

  await button(page, 'Test again').click();
  await expect(outcome).toHaveText('The connection works.');
  await expect(prompt).toHaveCount(0);
  expect(readFileSync(file, 'utf8')).not.toContain('password');
});

test('stores a connection in the Project or on this machine, as chosen', async ({ page, server }) => {
  const { path, file } = project(server.homeDir, 'shop');
  await page.goto(server.url);
  await open(page, path);
  await expect(page.getByText('No connections in this Project yet.')).toBeVisible();

  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^SQLite/ }).click();
  await field(page, 'Name').fill('Blog');
  await field(page, 'File').fill(join(path, 'blog.sqlite'));
  const storedIn = page.getByRole('combobox', { name: 'Stored in' });
  await storedIn.selectOption({ label: `shop · ${path}` });
  await expect(page.getByText(`Saved in ${file}.`)).toBeVisible();
  await button(page, 'Save').click();

  await expect(list(page, 'Connections in shop')).toContainText('Blog');
  expect(JSON.parse(readFileSync(file, 'utf8')).connections).toMatchObject([{ name: 'Blog', file: 'blog.sqlite' }]);

  await button(page, 'Duplicate Blog').click();
  await expect(list(page, 'Connections in shop')).toHaveCount(2);

  await button(page, 'Edit Blog copy').click();
  await expect(storedIn).toHaveValue(path);
  await storedIn.selectOption({ label: 'This machine' });
  await button(page, 'Save').click();
  await expect(list(page, 'Saved connections')).toContainText('Blog copy');
  await expect(list(page, 'Connections in shop')).toHaveCount(1);

  await button(page, 'Delete Blog').click();
  await expect(page.getByRole('dialog')).toContainText(file);
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No connections in this Project yet.')).toBeVisible();
  expect(JSON.parse(readFileSync(file, 'utf8')).connections).toEqual([]);
});

test('reports a broken Project file and a missing folder, and carries on', async ({ page, server }) => {
  const broken = project(server.homeDir, 'broken', '<<<<<<< HEAD');
  const gone = project(server.homeDir, 'gone');
  const markup = { name: '<img src=x onerror=alert(1)>', engine: 'sqlite', file: 'a.sqlite' };
  const fine = project(server.homeDir, 'fine', holding(markup));
  await page.goto(server.url);
  for (const { path } of [broken, gone, fine]) await open(page, path);
  rmSync(gone.path, { recursive: true });
  await page.reload();

  await expect(page.getByRole('alert').filter({ hasText: broken.file })).toContainText('not JSON');
  await expect(page.getByRole('alert').filter({ hasText: gone.path })).toContainText('no folder');
  // Text, whatever it says.
  await expect(list(page, 'Connections in fine')).toContainText('<img src=x onerror=alert(1)>');

  await button(page, 'Close project gone').click();
  await expect(projectsList(page)).toHaveCount(2);
  await expect(page.getByRole('alert')).toHaveCount(1);
});

test("uses the host's folder picker where there is one", async ({ page, server }) => {
  const { path } = project(server.homeDir, 'picked');
  // As the Desktop app's preload offers it: the first time the user gives up.
  await page.addInitScript((chosen) => {
    let asked = 0;
    Object.assign(window, { agentableDesktop: { pickFolder: async () => (asked++ ? chosen : undefined) } });
  }, path);
  await page.goto(server.url);

  await button(page, 'Open project folder…').click();
  await button(page, 'Open project folder…').click();
  await expect(projectsList(page)).toContainText('picked');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
