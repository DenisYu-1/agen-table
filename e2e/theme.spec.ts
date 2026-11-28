import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

// The design's page backgrounds.
const LIGHT = 'rgb(242, 242, 243)';
const DARK = 'rgb(21, 23, 26)';

const shell = (page: Page) => page.locator('.agentable');
const choice = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Theme' }).getByRole('button', { name });

// The worker's server, and so its settings file, is shared by the tests it runs.
test.beforeEach(({ server }) => rmSync(join(server.dataDir, 'settings.json'), { force: true }));

test('a theme picked with the top bar button is still applied after a reload', async ({ page, server }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(server.url);
  await expect(shell(page)).toHaveCSS('background-color', LIGHT);

  const saved = page.waitForResponse((res) => res.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Toggle dark theme' }).click();
  await expect(shell(page)).toHaveCSS('background-color', DARK);
  expect((await saved).status()).toBe(200);

  await page.reload();
  await expect(shell(page)).toHaveCSS('background-color', DARK);
});

test('Settings picks System, Light or Dark, and System follows the system', async ({ page, server }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(choice(page, 'System')).toHaveAttribute('aria-pressed', 'true');
  await expect(shell(page)).toHaveCSS('background-color', DARK);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(shell(page)).toHaveCSS('background-color', LIGHT);

  const saved = page.waitForResponse((res) => res.request().method() === 'PUT');
  await choice(page, 'Dark').click();
  await expect(shell(page)).toHaveCSS('background-color', DARK);
  await saved;

  await page.reload();
  await expect(shell(page)).toHaveCSS('background-color', DARK);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(choice(page, 'Dark')).toHaveAttribute('aria-pressed', 'true');

  await choice(page, 'System').click();
  await expect(shell(page)).toHaveCSS('background-color', LIGHT);
  await page.getByRole('button', { name: 'Back to connections' }).click();
  await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible();
});

test('says so when the theme cannot be saved', async ({ page, server }) => {
  writeFileSync(join(server.dataDir, 'settings.json'), '{"version":2,"theme":"light"}');
  await page.goto(server.url);
  await page.getByRole('button', { name: 'Toggle dark theme' }).click();
  await expect(shell(page)).toHaveCSS('background-color', DARK);
  await expect(page.getByRole('status')).toContainText('newer version');
});

test('takes its fonts from the app and loads nothing from the network', async ({ page, server }) => {
  const outside: string[] = [];
  page.on('request', (req) => {
    if (!req.url().startsWith(`${server.origin}/`) && !req.url().startsWith('data:')) outside.push(req.url());
  });
  await page.goto(server.url);
  await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible();

  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = [...document.fonts].filter((font) => font.status === 'loaded');
    return [...new Set(loaded.map((font) => `${font.family.replaceAll('"', '')} ${font.weight}`))];
  });
  expect(fonts).toEqual(expect.arrayContaining(['Agentable Barlow 400', 'Agentable Barlow Condensed 600']));
  expect(outside).toEqual([]);
});
