import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { fakeSsh } from '../packages/server/test/fakeSsh.ts';
import { button, expect, field, test, written } from './fixtures.ts';

const PIN = 'p1n-s3cr3t-77';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const steps = (page: Page) => page.getByRole('complementary', { name: 'Connection test' }).getByRole('listitem');

/** The server runs in this process, so it finds the stubbed `ssh` first, as the user's terminal would a real one. */
async function withStubbedSsh(
  testInfo: { outputDir: string },
  use: () => Promise<void>,
  env: Record<string, string> = {},
) {
  mkdirSync(testInfo.outputDir, { recursive: true });
  fakeSsh(testInfo.outputDir);
  const before = { ...process.env };
  Object.assign(process.env, { PATH: `${testInfo.outputDir}:${process.env.PATH}`, STUB_PIN: PIN, ...env });
  try {
    await use();
  } finally {
    for (const name of ['PATH', 'STUB_PIN', ...Object.keys(env)]) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
}

async function systemSshForm(page: Page, url: string) {
  await page.goto(url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^PostgreSQL/ }).click();
  await field(page, 'Name').fill('Shop');
  await field(page, 'Host').fill('postgresql');
  await field(page, 'User').fill('app');
  await page.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await button(page, 'System ssh').click();
  await field(page, 'SSH alias').fill('localhost');
}

test("asks ssh's PIN in a masked dialog, once, and never stores it", async ({ page, server }, testInfo) => {
  await withStubbedSsh(testInfo, async () => {
    await systemSshForm(page, server.url);
    await button(page, 'Test connection').click();

    const pin = page.getByRole('dialog', { name: 'Enter PIN for ED25519-SK key' });
    await expect(pin).toContainText('never stored');
    await expect(pin.getByLabel('Answer')).toHaveAttribute('type', 'password');
    await pin.getByLabel('Answer').fill(PIN);
    await pin.getByLabel('Answer').press('Enter');
    await expect(pin).toHaveCount(0);
    await expect(steps(page).nth(0)).toHaveText(/SSH tunnel.*passed.*system ssh/);
    expect(written(server.dataDir).join('\n')).not.toContain(PIN);

    // Each connect asks again.
    await button(page, 'Test again').click();
    await expect(pin).toBeVisible();
    await pin.getByRole('button', { name: 'Cancel' }).click();
    await expect(steps(page).nth(0)).toHaveText(/SSH tunnel.*failed.*cancel/);
  });
});

test('shows a touch notice until ssh goes on', async ({ page, server }, testInfo) => {
  await withStubbedSsh(
    testInfo,
    async () => {
      await systemSshForm(page, server.url);
      await button(page, 'Test connection').click();
      await expect(page.getByRole('alertdialog', { name: 'Touch your YubiKey…' })).toBeVisible();
      const pin = page.getByRole('dialog', { name: 'Enter PIN for ED25519-SK key' });
      await expect(pin).toBeVisible();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await pin.getByLabel('Answer').fill(PIN);
      await pin.getByRole('button', { name: 'Connect' }).click();
      await expect(steps(page).nth(0)).toHaveText(/SSH tunnel.*passed/);
    },
    { STUB_TOUCH: '1' },
  );
});
