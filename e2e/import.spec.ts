import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its data folder, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
});

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const list = (page: Page, name: string) => page.getByRole('list', { name, exact: true }).getByRole('listitem');

test('reviews what .env and phpunit.xml describe, and saves only what is accepted', async ({ page, server }) => {
  const path = join(server.homeDir, 'importing');
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path);
  writeFileSync(
    join(path, '.env'),
    'DB_CONNECTION=pgsql\nDB_HOST=db.example\nDB_DATABASE=shop\nDB_USERNAME=app\nDB_PASSWORD=hunter2\n',
  );
  writeFileSync(join(path, '.env.testing'), 'DB_CONNECTION=sqlsrv\n');
  writeFileSync(join(path, 'phpunit.xml'), '<php><env name="DB_CONNECTION" value="pgsql"/><env name="DB_DATABASE" value="shop_test"/></php>');
  const personal = join(server.dataDir, 'connections.json');
  const shared = join(path, '.agentable', 'datasources.json');
  /** Every answer of the API, to look for the password in. */
  const answers: Promise<string>[] = [];
  page.on('response', (response) => {
    if (response.url().includes('/api/')) answers.push(response.text());
  });

  await page.goto(server.url);
  await button(page, 'Open project folder…').click();
  await page.getByRole('textbox', { name: 'Folder' }).fill(path);
  await page.keyboard.press('Enter');

  await button(page, 'Import from importing').click();
  const dialog = page.getByRole('dialog', { name: 'Import from importing' });
  const found = dialog.getByRole('list', { name: 'Found connections' }).getByRole('listitem');
  await expect(found).toHaveCount(2);
  await expect(found.first()).toContainText('app@db.example:5432/shop');
  await expect(found.first()).toContainText('password goes to the system keychain');
  await expect(found.last()).toContainText('.env, .env.testing, phpunit.xml');

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(existsSync(personal)).toBe(false);
  expect(existsSync(shared)).toBe(false);

  await button(page, 'Import from importing').click();
  await dialog.getByRole('checkbox', { name: 'importing · testing' }).uncheck();
  await dialog.getByRole('combobox', { name: 'Store importing in' }).selectOption({ label: 'Project importing' });
  await dialog.getByRole('button', { name: 'Add 1 connection' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(list(page, 'Connections in importing')).toContainText('db.example:5432/shop');
  expect(existsSync(personal)).toBe(false);
  expect(readFileSync(shared, 'utf8')).not.toMatch(/hunter2|password/);

  await button(page, 'Import from importing').click();
  await expect(found.first()).toContainText('already added');
  await expect(found.first().getByRole('checkbox')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Add 1 connection' })).toBeEnabled();
  expect((await Promise.all(answers)).join()).not.toContain('hunter2');
});

test('lists what cannot be imported, and why', async ({ page, server }) => {
  const path = join(server.homeDir, 'unsupported');
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path);
  writeFileSync(join(path, '.env'), 'DB_CONNECTION=sqlsrv\nDB_HOST=<img src=x>\n');

  await page.goto(server.url);
  await button(page, 'Open project folder…').click();
  await page.getByRole('textbox', { name: 'Folder' }).fill(path);
  await page.keyboard.press('Enter');
  await button(page, 'Import from unsupported').click();

  const dialog = page.getByRole('dialog', { name: 'Import from unsupported' });
  await expect(dialog.getByRole('list', { name: 'Skipped' })).toContainText('The engine sqlsrv is not supported.');
  await expect(dialog.getByRole('button', { name: 'Add connections' })).toBeDisabled();
});

test('reviews the PhpStorm data sources of a Project', async ({ page, server }) => {
  const path = join(server.homeDir, 'ide');
  rmSync(path, { recursive: true, force: true });
  mkdirSync(join(path, '.idea'), { recursive: true });
  writeFileSync(
    join(path, '.idea', 'dataSources.xml'),
    '<project><data-source name="live" uuid="1"><jdbc-url>jdbc:mysql://db.example/shop</jdbc-url></data-source>' +
      '<data-source name="cache" uuid="2"><jdbc-url>jdbc:redis://localhost</jdbc-url></data-source></project>',
  );

  await page.goto(server.url);
  await button(page, 'Open project folder…').click();
  await page.getByRole('textbox', { name: 'Folder' }).fill(path);
  await page.keyboard.press('Enter');
  await button(page, 'Import from PhpStorm in ide').click();

  const dialog = page.getByRole('dialog', { name: 'Import from ide' });
  await expect(dialog).toContainText('Passwords are not read from the IDE.');
  await expect(dialog.getByRole('list', { name: 'Skipped' })).toContainText('The engine redis is not supported.');
  await dialog.getByRole('button', { name: 'Add 1 connection' }).click();
  await expect(list(page, 'Saved connections')).toContainText('db.example:3306/shop');
});
