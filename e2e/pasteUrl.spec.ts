import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its connections file, is shared by the tests it runs.
test.beforeEach(({ server }) => rmSync(join(server.dataDir, 'connections.json'), { force: true }));
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// Looked for in every file, so it can be nothing else. The "@" has to be percent-encoded in a URL.
const PASSWORD = 'e2e-pasted@pa55-91ac';
const ENCODED = encodeURIComponent(PASSWORD);

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const urlField = (page: Page) => field(page, 'Connection URL');

async function paste(page: Page, text: string) {
  await page.evaluate((text) => navigator.clipboard.writeText(text), text);
  await urlField(page).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+V');
}

/** The text of every file below a folder. */
const written = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((path) => join(dir, path))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, 'utf8'));

test('a pasted URL fills the form; its password is hidden at once, saved, and in no written file', async ({
  page,
  server,
  databases,
}) => {
  const { host, port, database } = databases.mariadb;
  const user = `url_${databases.name}`.slice(0, 80);
  await databases.query('mariadb', `CREATE OR REPLACE USER '${user}'@'%' IDENTIFIED BY '${PASSWORD}'`);
  await databases.query('mariadb', `GRANT SELECT ON ${database}.* TO '${user}'@'%'`);

  await page.goto(server.url);
  await button(page, 'New connection').click();
  await expect(button(page, 'Continue')).toBeDisabled();
  await paste(page, `jdbc:mariadb://${host}:${port}/${database}?user=${user}&password=${ENCODED}&charset=utf8`);

  await expect(urlField(page)).toHaveValue(`jdbc:mariadb://${host}:${port}/${database}?user=${user}&charset=utf8`);
  const main = page.getByRole('main');
  await expect(main).toContainText(`Looks like MariaDB on ${host}:${port}, database ${database}.`);
  await expect(main).toContainText('Not used: charset.');
  await expect(main).toContainText('password is set aside');

  // Editing what is left of the URL, on the same server, keeps the password.
  await urlField(page).press('End');
  // The stray "&" is tidied away when the field is left; the password must survive that.
  await urlField(page).pressSequentially('&autoReconnect=1&');
  await button(page, 'Continue').click();

  await expect(field(page, 'Name')).toHaveValue(database);
  await expect(field(page, 'Host')).toHaveValue(host);
  await expect(page.getByRole('spinbutton', { name: 'Port' })).toHaveValue(String(port));
  await expect(field(page, 'User')).toHaveValue(user);
  await expect(field(page, 'Database')).toHaveValue(database);
  await expect(main.getByLabel('Password', { exact: true })).toHaveValue(PASSWORD);
  await expect(main).toContainText('Not used from the URL: charset, autoReconnect.');

  await button(page, 'Test connection').click();
  await expect(page.getByRole('complementary', { name: 'Connection test' }).getByRole('status')).toHaveText(
    'The connection works.',
  );
  await button(page, 'Save').click();

  // The saved password signs in, so it did reach the secret store.
  await button(page, `Edit ${database}`).click();
  await expect(page.getByRole('main').getByLabel('Password', { exact: true })).toHaveValue('');
  await button(page, 'Test connection').click();
  await expect(page.getByRole('complementary', { name: 'Connection test' }).getByRole('status')).toHaveText(
    'The connection works.',
  );

  const files = [...written(server.dataDir), ...written(server.homeDir)];
  expect(files.join()).toContain(user);
  for (const text of files) {
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(ENCODED);
  }
  await databases.query('mariadb', `DROP USER IF EXISTS '${user}'@'%'`);
});

test('a typed URL is hidden when the field is left, and another host does not get its password', async ({
  page,
  server,
}) => {
  await page.goto(server.url);
  await button(page, 'New connection').click();
  await urlField(page).pressSequentially(`postgres://app:${ENCODED}@db.example/shop?sslmode=require`);
  await urlField(page).blur();
  await expect(urlField(page)).toHaveValue('postgres://app@db.example/shop?sslmode=require');

  await urlField(page).fill('postgres://app@elsewhere.example/shop');
  await expect(page.getByRole('main')).not.toContainText('password is set aside');
  await urlField(page).press('Enter');
  await expect(field(page, 'Host')).toHaveValue('elsewhere.example');
  await expect(page.getByRole('main').getByLabel('Password', { exact: true })).toHaveValue('');
});

test('TLS parameters and SQLite files reach their fields', async ({ page, server }) => {
  await page.goto(server.url);
  await button(page, 'New connection').click();
  await paste(page, 'mysql://db.example/shop?ssl-mode=VERIFY_IDENTITY&ssl-ca=/etc/ca.pem');
  await button(page, 'Continue').click();
  await expect(page.getByRole('combobox', { name: 'Mode' })).toHaveValue('verify-full');
  await expect(field(page, 'CA certificate')).toHaveValue('/etc/ca.pem');

  await button(page, '← Change driver').click();
  await paste(page, 'sqlite:///var/data/shop.db');
  await button(page, 'Continue').click();
  await expect(field(page, 'File')).toHaveValue('/var/data/shop.db');
  await expect(field(page, 'Name')).toHaveValue('shop.db');
});

test('a URL’s TLS mode loosens no Tier, and no Tier loosens it', async ({ page, server }) => {
  await page.goto(server.url);
  await button(page, 'New connection').click();
  const mode = page.getByRole('combobox', { name: 'Mode' });
  await paste(page, 'mysql://db.example/shop?ssl-mode=DISABLED');
  await button(page, 'Continue').click();
  await expect(mode).toHaveValue('disable');
  await button(page, 'Production').click();
  await expect(mode).toHaveValue('verify-full');

  // Still production: another URL does not loosen it.
  await button(page, '← Change driver').click();
  await paste(page, 'mysql://db.example/shop?ssl-mode=DISABLED');
  await button(page, 'Continue').click();
  await expect(mode).toHaveValue('verify-full');

  // A mode from a URL outlasts a change of Tier, but not the URL it came with.
  await page.reload();
  await button(page, 'New connection').click();
  await paste(page, 'mysql://db.example/shop?ssl-mode=REQUIRED');
  await button(page, 'Continue').click();
  await button(page, 'Test').click();
  await expect(mode).toHaveValue('require');
  await button(page, '← Change driver').click();
  await page.getByRole('button', { name: /^MySQL/ }).click();
  await expect(mode).toHaveValue('prefer');
});

test('says why a URL cannot be read', async ({ page, server }) => {
  await page.goto(server.url);
  await button(page, 'New connection').click();
  await paste(page, 'redis://app@db.example/0');
  await expect(page.getByRole('main')).toContainText('Not a URL we recognise yet.');
  await expect(button(page, 'Continue')).toBeDisabled();
  await paste(page, 'postgres://app:100%@db.example/shop');
  await expect(page.getByRole('main')).toContainText('must be written %25');
  await expect(button(page, 'Continue')).toBeDisabled();
});
