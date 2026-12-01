import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its data folder, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'home.json', 'sample-shop.sqlite']) {
    rmSync(join(server.dataDir, file), { force: true });
  }
});

const heading = (page: Page) => page.getByRole('heading', { name: 'Connect your first database' });
const actions = (page: Page) => page.getByRole('list', { name: 'Ways to start' }).getByRole('button');
const action = (page: Page, title: string) => actions(page).filter({ hasText: title });
const cards = (page: Page) => page.getByRole('main').locator('.cardname');

test('opens the sample database from an empty data folder, and tests it', async ({ page, server }) => {
  await page.goto(server.url);
  await expect(heading(page)).toBeVisible();
  await expect(actions(page).locator('.h')).toHaveText([
    'Open a project folder',
    'Paste a connection URL',
    'Import from PhpStorm',
    'Try the sample database',
  ]);

  await action(page, 'Try the sample database').click();
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Sample shop');
  expect(existsSync(join(server.dataDir, 'sample-shop.sqlite'))).toBe(true);
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByRole('complementary', { name: 'Connection test' }).getByRole('status')).toHaveText(
    'The connection works.',
  );

  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(cards(page)).toHaveText(['Sample shop']);
  await expect(heading(page)).toHaveCount(0);
});

test('leads to the paste field', async ({ page, server }) => {
  await page.goto(server.url);
  await action(page, 'Paste a connection URL').click();
  await expect(page.getByRole('textbox', { name: 'Connection URL' })).toBeFocused();
});

test('opens a Project folder', async ({ page, server }) => {
  const path = join(server.homeDir, 'first');
  cpSync(fileURLToPath(new URL('../packages/server/test/fixtures/phpstorm/shop', import.meta.url)), path, {
    recursive: true,
  });
  await page.goto(server.url);
  await action(page, 'Open a project folder').click();
  await page.getByRole('textbox', { name: 'Folder' }).fill(path);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('list', { name: 'Projects' })).toContainText('first');
  // Still nothing to connect to.
  await expect(heading(page)).toBeVisible();
});

test('imports from PhpStorm, opening the Project first when none is open', async ({ page, server }) => {
  const path = join(server.homeDir, 'first-import');
  cpSync(fileURLToPath(new URL('../packages/server/test/fixtures/phpstorm/shop', import.meta.url)), path, {
    recursive: true,
  });
  await page.goto(server.url);
  const review = page.getByRole('dialog', { name: 'Import from first-import' });

  await action(page, 'Import from PhpStorm').click();
  await page.getByRole('textbox', { name: 'Folder' }).fill(path);
  await page.keyboard.press('Enter');
  await expect(review.getByRole('list', { name: 'Found connections' })).toBeVisible();
  await review.getByRole('button', { name: 'Cancel' }).click();

  // With the Project open, there is nothing left to ask.
  await action(page, 'Import from PhpStorm').click();
  await review.getByRole('button', { name: /^Add \d+ connections?$/ }).click();
  await expect(review).toHaveCount(0);
  await expect(heading(page)).toHaveCount(0);
});
