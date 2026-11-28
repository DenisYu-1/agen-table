import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its connections file, is shared by the tests it runs.
test.beforeEach(({ server }) => rmSync(join(server.dataDir, 'connections.json'), { force: true }));

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const aside = (page: Page) => page.getByRole('complementary', { name: 'Connection test' });
const steps = (page: Page) => aside(page).getByRole('listitem');
const password = (page: Page) => page.getByLabel('Password', { exact: true });

async function fill(page: Page, url: string, server: { host: string; port: number; user: string; database: string }) {
  await page.goto(url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^MariaDB/ }).click();
  await field(page, 'Host').fill(server.host);
  await page.getByRole('spinbutton', { name: 'Port' }).fill(String(server.port));
  await field(page, 'User').fill(server.user);
  await field(page, 'Database').fill(server.database);
}

test('shows each step of a test, before the connection is saved or even named', async ({ page, server, databases }) => {
  const { mariadb } = databases;
  await fill(page, server.url, mariadb);
  await password(page).fill(mariadb.password);
  await button(page, 'Test connection').click();

  await expect(steps(page)).toHaveText([
    /Resolve 127\.0\.0\.1.*passed.*127\.0\.0\.1/,
    /Reach 127\.0\.0\.1:43307.*passed/,
    /Sign in as root.*passed/,
    /Server version.*passed.*MariaDB/,
  ]);
  await expect(aside(page).getByRole('status')).toHaveText('The connection works.');
  await expect(button(page, 'Test again')).toBeEnabled();

  // What was tested has changed.
  await field(page, 'Host').fill('localhost');
  await expect(steps(page)).toHaveCount(0);
  await expect(button(page, 'Test connection')).toBeVisible();
});

test('names the step that failed and why, and keeps the typed password out of the file', async ({
  page,
  server,
  databases,
}) => {
  await fill(page, server.url, databases.mariadb);
  await password(page).fill('wrong-hunter2');
  await button(page, 'Test connection').click();

  await expect(steps(page)).toHaveText([
    /Resolve.*passed/,
    /Reach.*passed/,
    /Sign in as root.*failed.*Access denied/,
    /Server version.*not run/,
  ]);
  await expect(aside(page).getByRole('status')).toHaveText('The test failed at: Sign in as root.');

  await field(page, 'Name').fill('Shop');
  await button(page, 'Save').click();
  await expect(page.getByRole('list', { name: 'Saved connections' })).toContainText('Shop');
  expect(readFileSync(join(server.dataDir, 'connections.json'), 'utf8')).not.toContain('hunter2');
  await button(page, 'Edit Shop').click();
  await expect(password(page)).toHaveValue('');
});

test('tests a SQLite file without any network step', async ({ page, server, databases }) => {
  await databases.query('sqlite', 'CREATE TABLE IF NOT EXISTS t (id INTEGER)');
  await page.goto(server.url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^SQLite/ }).click();
  await expect(password(page)).toHaveCount(0);

  await button(page, 'Test connection').click();
  await expect(page.getByRole('alert')).toContainText('file must not be empty');

  await field(page, 'File').fill(databases.sqlite.file);
  await button(page, 'Test connection').click();
  await expect(steps(page)).toHaveText([/Open .*\.sqlite.*passed/, /SQLite version.*passed.*3\./]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
