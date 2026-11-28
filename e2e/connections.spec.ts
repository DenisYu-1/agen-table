import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its connections file, is shared by the tests it runs.
test.beforeEach(({ server }) => rmSync(join(server.dataDir, 'connections.json'), { force: true }));

const saved = (page: Page) => page.getByRole('list', { name: 'Saved connections' }).getByRole('listitem');
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const port = (page: Page) => page.getByRole('spinbutton', { name: 'Port' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function pick(page: Page, engine: string) {
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: new RegExp(`^${engine}`) }).click();
}

test('a connection created without testing is on the home page, and still there after a reload', async ({
  page,
  server,
}) => {
  await page.goto(server.url);
  await pick(page, 'MySQL');
  await field(page, 'Name').fill('Shop');
  await expect(field(page, 'Host')).toHaveValue('localhost');
  await expect(port(page)).toHaveValue('3306');
  await field(page, 'User').fill('app');
  await field(page, 'Database').fill('shop');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await button(page, 'Save').click();

  await expect(saved(page)).toHaveCount(1);
  await expect(saved(page)).toContainText('Shop');
  await expect(saved(page)).toContainText('MySQL · localhost:3306/shop');

  await page.reload();
  await expect(saved(page)).toContainText('MySQL · localhost:3306/shop');
});

test('offers the four Engines, each with the fields it needs', async ({ page, server }) => {
  await page.goto(server.url);
  await button(page, 'New connection').click();
  const engines = page.getByRole('list', { name: 'Engines' }).getByRole('button');
  await expect(engines).toHaveText([/MySQL/, /MariaDB/, /PostgreSQL/, /SQLite/]);

  await engines.filter({ hasText: 'PostgreSQL' }).click();
  await expect(port(page)).toHaveValue('5432');
  for (const name of ['Name', 'Host', 'User', 'Database']) await expect(field(page, name)).toBeVisible();
  await expect(field(page, 'File')).toHaveCount(0);

  await button(page, '← Change driver').click();
  await engines.filter({ hasText: 'SQLite' }).click();
  await field(page, 'Name').fill('Blog');
  await field(page, 'File').fill('/data/blog.sqlite');
  for (const name of ['Host', 'User', 'Database']) await expect(field(page, name)).toHaveCount(0);
  await expect(port(page)).toHaveCount(0);
  await button(page, 'Save').click();
  await expect(saved(page)).toContainText('SQLite · /data/blog.sqlite');
});

test('says what is wrong with a connection that cannot be saved, and Cancel leaves nothing', async ({
  page,
  server,
}) => {
  await page.goto(server.url);
  await pick(page, 'MariaDB');
  await field(page, 'Name').fill('   ');
  await button(page, 'Save').click();
  await expect(page.getByRole('alert')).toContainText('name must not be empty');

  await button(page, 'Cancel').click();
  await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible();
  await expect(saved(page)).toHaveCount(0);
});

test('a connection is edited, duplicated and deleted', async ({ page, server }) => {
  await page.goto(server.url);
  await pick(page, 'SQLite');
  await field(page, 'Name').fill('Blog');
  await field(page, 'File').fill('/data/blog.sqlite');
  await button(page, 'Save').click();

  await button(page, 'Edit Blog').click();
  await expect(field(page, 'File')).toHaveValue('/data/blog.sqlite');
  await field(page, 'Name').fill('Journal');
  await button(page, 'Save').click();
  await expect(saved(page)).toHaveCount(1);

  await button(page, 'Duplicate Journal').click();
  await expect(saved(page)).toHaveCount(2);

  await button(page, 'Delete Journal copy').click();
  const dialog = page.getByRole('dialog', { name: 'Delete Journal copy?' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(saved(page)).toHaveCount(2);

  await button(page, 'Delete Journal copy').click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(saved(page)).toHaveCount(1);

  await page.reload();
  await expect(saved(page)).toHaveCount(1);
  await expect(saved(page)).toContainText('Journal');
});

test('reports a broken connections file and leaves it alone', async ({ page, server }) => {
  const file = join(server.dataDir, 'connections.json');
  writeFileSync(file, '{"version":1,');
  await page.goto(server.url);
  await expect(page.getByRole('alert')).toContainText(`${file} is not valid`);

  await pick(page, 'SQLite');
  await field(page, 'Name').fill('Blog');
  await field(page, 'File').fill('/data/blog.sqlite');
  await button(page, 'Save').click();
  await expect(page.getByRole('alert')).toContainText('was left as it is');
  expect(readFileSync(file, 'utf8')).toBe('{"version":1,');
});
