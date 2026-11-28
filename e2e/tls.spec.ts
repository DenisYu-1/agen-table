import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { testCertificates } from '../test/engines.ts';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its connections file, is shared by the tests it runs.
test.beforeEach(({ server }) => rmSync(join(server.dataDir, 'connections.json'), { force: true }));

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const mode = (page: Page) => page.getByRole('combobox', { name: 'Mode' });
const steps = (page: Page) => page.getByRole('complementary', { name: 'Connection test' }).getByRole('listitem');

test('tests and saves a connection with the chosen TLS mode', async ({ page, server, databases }, testInfo) => {
  mkdirSync(testInfo.outputDir, { recursive: true });
  const { ca } = testCertificates(testInfo.outputDir);
  const { postgresql } = databases;

  await page.goto(server.url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^PostgreSQL/ }).click();
  await field(page, 'Name').fill('Shop');
  await field(page, 'Host').fill(postgresql.host);
  await page.getByRole('spinbutton', { name: 'Port' }).fill(String(postgresql.port));
  await field(page, 'User').fill(postgresql.user);
  await page.getByLabel('Password', { exact: true }).fill(postgresql.password);
  await field(page, 'Database').fill(postgresql.database);

  await expect(mode(page)).toHaveValue('prefer');
  await expect(mode(page).getByRole('option')).toHaveText(['Disable', 'Prefer', 'Require', 'Verify CA', 'Verify full']);
  // A browser has no way to say where a file on the server's machine is: the path is typed.
  await expect(page.getByRole('button', { name: /^Browse/ })).toHaveCount(0);
  await mode(page).selectOption('Verify full');
  await field(page, 'CA certificate').fill(ca);
  await button(page, 'Test connection').click();
  await expect(steps(page).nth(2)).toHaveText(/Sign in as postgres.*passed.*TLSv1\./);

  // What was tested has changed.
  await mode(page).selectOption('Disable');
  await expect(steps(page)).toHaveCount(0);
  await button(page, 'Test connection').click();
  await expect(steps(page).nth(2)).toHaveText(/passed.*not encrypted/);

  await mode(page).selectOption('Verify CA');
  await button(page, 'Save').click();
  await button(page, 'Edit Shop').click();
  await expect(mode(page)).toHaveValue('verify-ca');
  await expect(field(page, 'CA certificate')).toHaveValue(ca);
  await expect(field(page, 'Client certificate')).toHaveValue('');
  await expect(field(page, 'Client key')).toHaveValue('');
});

test('offers no TLS for SQLite', async ({ page, server }) => {
  await page.goto(server.url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^SQLite/ }).click();
  await expect(field(page, 'File')).toBeVisible();
  await expect(mode(page)).toHaveCount(0);
  await expect(field(page, 'CA certificate')).toHaveCount(0);
});
