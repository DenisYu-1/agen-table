import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its connections file, is shared by the tests it runs.
test.beforeEach(({ server }) => rmSync(join(server.dataDir, 'connections.json'), { force: true }));

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const group = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const pressed = (page: Page, name: string) => group(page, name).locator('[aria-pressed="true"]');
const choose = (page: Page, name: string, option: string) =>
  group(page, name).getByRole('button', { name: option, exact: true }).click();
const readOnly = (page: Page) => page.getByRole('switch', { name: 'Read-only' });
const mode = (page: Page) => page.getByRole('combobox', { name: 'Mode' });
const saved = (page: Page) => page.getByRole('list', { name: 'Saved connections' }).getByRole('listitem');

async function start(page: Page, url: string, engine = 'PostgreSQL') {
  await page.goto(url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: new RegExp(`^${engine}`) }).click();
}

async function shows(
  page: Page,
  want: { color: string; readOnly: boolean; confirm: string; mode: string },
) {
  await expect(pressed(page, 'Color')).toHaveAccessibleName(want.color);
  await expect(readOnly(page)).toBeChecked({ checked: want.readOnly });
  await expect(pressed(page, 'Confirm before writes')).toHaveText(want.confirm);
  await expect(mode(page)).toHaveValue(want.mode);
}

const LOCAL = { color: 'Green', readOnly: false, confirm: 'Never', mode: 'prefer' };
const PRODUCTION = { color: 'Red', readOnly: true, confirm: 'Always', mode: 'verify-full' };

test('a new connection follows the defaults of the Tier picked, until the user decides', async ({ page, server }) => {
  await start(page, server.url);
  await expect(pressed(page, 'Tier')).toHaveText('Local');
  await shows(page, LOCAL);

  await choose(page, 'Tier', 'Production');
  await shows(page, PRODUCTION);
  await expect(page.getByRole('main')).toContainText('Production defaults');
  // Read-only leaves nothing to confirm.
  await expect(group(page, 'Confirm before writes').getByRole('button').first()).toBeDisabled();

  await choose(page, 'Tier', 'Staging');
  await shows(page, { color: 'Orange', readOnly: false, confirm: 'Always', mode: 'verify-full' });
  await choose(page, 'Tier', 'Test');
  await shows(page, { color: 'Blue', readOnly: false, confirm: 'Never', mode: 'prefer' });

  // What the user sets is never loosened by picking another Tier.
  await readOnly(page).check();
  await readOnly(page).uncheck();
  await choose(page, 'Confirm before writes', 'Outside transactions');
  await mode(page).selectOption('require');
  await choose(page, 'Color', 'Violet');
  await choose(page, 'Tier', 'Local');
  await shows(page, { color: 'Violet', readOnly: false, confirm: 'Outside transactions', mode: 'require' });
  // A stricter Tier does tighten it.
  await choose(page, 'Tier', 'Production');
  await shows(page, { ...PRODUCTION, color: 'Violet' });
  await choose(page, 'Tier', 'Local');
  await shows(page, { ...PRODUCTION, color: 'Violet' });
});

test('saves the Tier, color and safety settings, and a lower Tier does not loosen them', async ({ page, server }) => {
  await start(page, server.url);
  await field(page, 'Name').fill('Shop');
  await choose(page, 'Tier', 'Production');
  await button(page, 'Save').click();

  const file = () => JSON.parse(readFileSync(join(server.dataDir, 'connections.json'), 'utf8')).connections[0];
  await expect(saved(page)).toHaveCount(1);
  expect(file()).toMatchObject({
    tier: 'production',
    color: 'red',
    readOnly: true,
    confirmWrites: 'always',
    tlsMode: 'verify-full',
  });

  await button(page, 'Edit Shop').click();
  await shows(page, PRODUCTION);
  await choose(page, 'Tier', 'Local');
  await shows(page, PRODUCTION);

  // Turned off by hand, it is off.
  await readOnly(page).uncheck();
  await button(page, 'Save').click();
  await button(page, 'Edit Shop').click();
  await expect(readOnly(page)).not.toBeChecked();
  await expect(pressed(page, 'Tier')).toHaveText('Local');
});

test('marks production by its name wherever the connection is, and shows its color', async ({ page, server }) => {
  await start(page, server.url, 'SQLite');
  await field(page, 'Name').fill('Shop');
  await field(page, 'File').fill('/data/shop.sqlite');
  await choose(page, 'Tier', 'Production');
  await expect(readOnly(page)).toBeChecked();
  await button(page, 'Save').click();

  await expect(saved(page).getByText('Production', { exact: true })).toBeVisible();
  // More than the word's color: a warning sign beside it.
  await expect(saved(page).getByText('Production', { exact: true }).locator('svg')).toBeVisible();
  await expect(saved(page).getByText('Read-only', { exact: true })).toBeVisible();
  await expect(saved(page)).toHaveAttribute('data-color', 'red');
  await expect(saved(page)).toHaveCSS('border-top-width', '3px');

  await button(page, 'Delete Shop').click();
  const dialog = page.getByRole('dialog', { name: 'Delete Shop?' });
  await expect(dialog.getByText('Production', { exact: true })).toBeVisible();
  await expect(dialog).toHaveAttribute('data-color', 'red');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await button(page, 'Edit Shop').click();
  const bar = page.getByRole('banner');
  await expect(bar.getByText('Production', { exact: true })).toBeVisible();
  await expect(bar).toHaveAttribute('data-color', 'red');
  await choose(page, 'Color', 'None');
  await expect(bar).not.toHaveAttribute('data-color');
  await expect(bar.getByText('Production', { exact: true })).toBeVisible();
});
