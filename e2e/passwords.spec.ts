import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its connections file, is shared by the tests it runs.
test.beforeEach(({ server }) => rmSync(join(server.dataDir, 'connections.json'), { force: true }));

// Looked for in every file, so unlike the engines' own password it can be nothing else.
const PASSWORD = 'e2e-kept-pa55-d83f';

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const aside = (page: Page) => page.getByRole('complementary', { name: 'Connection test' });
const outcome = (page: Page) => aside(page).getByRole('status');
const password = (page: Page) => page.getByRole('main').getByLabel('Password', { exact: true });
const askEveryTime = (page: Page) => page.getByRole('checkbox', { name: 'Ask every time' });
const prompt = (page: Page) => page.getByRole('dialog', { name: /^Password for / });

/** A MariaDB user of this worker's own, with a password only these tests know. */
let user: string;
test.beforeAll(async ({ databases }) => {
  user = `pw_${databases.name}`.slice(0, 80);
  await databases.query('mariadb', `CREATE OR REPLACE USER '${user}'@'%' IDENTIFIED BY '${PASSWORD}'`);
  await databases.query('mariadb', `GRANT SELECT ON ${databases.name}.* TO '${user}'@'%'`);
});
test.afterAll(async ({ databases }) => {
  await databases.query('mariadb', `DROP USER IF EXISTS '${user}'@'%'`);
});

async function fill(page: Page, url: string, server: { host: string; port: number; database: string }) {
  await page.goto(url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^MariaDB/ }).click();
  await field(page, 'Name').fill('Shop');
  await field(page, 'Host').fill(server.host);
  await page.getByRole('spinbutton', { name: 'Port' }).fill(String(server.port));
  await field(page, 'User').fill(user);
  await field(page, 'Database').fill(server.database);
}

/** The text of every file below a folder. */
const written = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((path) => join(dir, path))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, 'utf8'));

test('create, test, save: the saved password signs in again, and is in no written file', async ({
  page,
  server,
  databases,
}) => {
  await fill(page, server.url, databases.mariadb);
  await password(page).fill(PASSWORD);
  await button(page, 'Test connection').click();
  await expect(outcome(page)).toHaveText('The connection works.');
  await button(page, 'Save').click();

  await button(page, 'Edit Shop').click();
  // Never handed back to the page.
  await expect(password(page)).toHaveValue('');
  await button(page, 'Test connection').click();
  await expect(outcome(page)).toHaveText('The connection works.');
  await expect(prompt(page)).toHaveCount(0);

  const files = [...written(server.dataDir), ...written(server.homeDir)];
  expect(files.join()).toContain('Shop');
  for (const text of files) expect(text).not.toContain(PASSWORD);

  // Another address: the saved password stays where it was meant to go.
  await field(page, 'Host').fill('localhost');
  await button(page, 'Test connection').click();
  await expect(prompt(page)).toContainText('was saved for 127.0.0.1:43307');
  await prompt(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(prompt(page)).toHaveCount(0);
  await expect(button(page, 'Test connection')).toBeEnabled();

  // Only when the user says so.
  await button(page, 'Test connection').click();
  await prompt(page).getByRole('button', { name: 'Send the saved password' }).click();
  await expect(outcome(page)).toHaveText('The connection works.');
});

test('"Ask every time" asks on each test, and keeps nothing', async ({ page, server, databases }) => {
  await fill(page, server.url, databases.mariadb);
  await password(page).fill(PASSWORD);
  await askEveryTime(page).check();
  await expect(password(page)).toBeDisabled();
  await expect(password(page)).toHaveValue('');

  for (const press of ['Test connection', 'Test again']) {
    await button(page, press).click();
    await expect(prompt(page)).toContainText('asks for the password every time');
    await expect(prompt(page).getByLabel('Password', { exact: true })).toHaveValue('');
    await prompt(page).getByLabel('Password', { exact: true }).fill(PASSWORD);
    // Enter answers the prompt; it must not save the connection behind it.
    await page.keyboard.press('Enter');
    await expect(outcome(page)).toHaveText('The connection works.');
  }

  await button(page, 'Save').click();
  await button(page, 'Edit Shop').click();
  await expect(askEveryTime(page)).toBeChecked();
  await button(page, 'Test connection').click();
  await expect(prompt(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(prompt(page)).toHaveCount(0);
});

test('says on the home page why a password was not kept', async ({ page, server, databases }) => {
  const problem = 'The password was not saved, so you will be asked when you connect (no keychain).';
  await page.route('**/api/connections', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), passwordProblem: problem } });
  });
  await fill(page, server.url, databases.mariadb);
  await password(page).fill(PASSWORD);
  await button(page, 'Save').click();

  await expect(page.getByRole('alert')).toHaveText(problem);
});
