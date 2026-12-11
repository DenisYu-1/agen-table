import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { SSH, SSH_PASSPHRASE, sshKeys } from '../test/engines.ts';
import { button, expect, field, test } from './fixtures.ts';

// The worker's server, and so its files, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'known-hosts.json']) rmSync(join(server.dataDir, file), { force: true });
});

const steps = (page: Page) => page.getByRole('complementary', { name: 'Connection test' }).getByRole('listitem');

test('tests through an SSH tunnel after the user accepts its host key', async ({ page, server, databases }, testInfo) => {
  mkdirSync(testInfo.outputDir, { recursive: true });
  const keys = sshKeys(testInfo.outputDir);
  const { postgresql } = databases;

  await page.goto(server.url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^PostgreSQL/ }).click();
  await field(page, 'Name').fill('Shop');
  await field(page, 'Host').fill('postgresql');
  await field(page, 'User').fill(postgresql.user);
  await page.getByLabel('Password', { exact: true }).fill(postgresql.password);
  await field(page, 'Database').fill(postgresql.database);

  await expect(field(page, 'SSH host')).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await field(page, 'SSH host').fill(SSH.host);
  await page.getByRole('spinbutton', { name: 'SSH port' }).fill(String(SSH.port));
  await field(page, 'SSH user').fill(SSH.user);
  await expect(button(page, 'Key file')).toHaveAttribute('aria-pressed', 'true');
  await field(page, 'Private key').fill(keys.protected);
  await button(page, 'Test connection').click();

  const passphrase = page.getByRole('dialog', { name: `Passphrase for ${keys.protected}` });
  await passphrase.getByLabel('Passphrase').fill(SSH_PASSPHRASE);
  await passphrase.getByLabel('Passphrase').press('Enter');

  const hostKey = page.getByRole('dialog', { name: 'Unknown SSH host key' });
  await expect(hostKey).toContainText(`${SSH.host}:${SSH.port}`);
  await expect(hostKey).toContainText(keys.fingerprint);
  // The safe answer is the one at hand.
  await expect(hostKey.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(hostKey).toHaveCount(0);
  await expect(steps(page).nth(1)).toHaveText(/SSH tunnel as agentable.*failed.*not known yet/);

  await button(page, 'Test again').click();
  await passphrase.getByLabel('Passphrase').fill(SSH_PASSPHRASE);
  await passphrase.getByRole('button', { name: 'Connect' }).click();
  await hostKey.getByRole('button', { name: 'Trust and connect' }).click();
  await expect(steps(page)).toHaveText([/Resolve/, /SSH tunnel.*passed/, /Reach postgresql:5432.*passed/, /passed/, /17\./]);

  await page.getByLabel('Passphrase', { exact: true }).fill(SSH_PASSPHRASE);
  await button(page, 'Save').click();
  await button(page, 'Edit Shop').click();
  await expect(page.getByRole('checkbox', { name: 'Use SSH tunnel' })).toBeChecked();
  await expect(field(page, 'SSH host')).toHaveValue(SSH.host);
  await expect(field(page, 'Private key')).toHaveValue(keys.protected);
  // The saved secrets are used, and the accepted key is remembered: nothing is asked.
  await expect(page.getByLabel('Passphrase', { exact: true })).toHaveValue('');
  await button(page, 'Test connection').click();
  await expect(steps(page).nth(4)).toHaveText(/passed/);

  await button(page, 'Password').click();
  await page.getByLabel('SSH password', { exact: true }).fill(SSH.password);
  await button(page, 'Test connection').click();
  await expect(steps(page).nth(1)).toHaveText(/passed.*password/);
});

test('a System ssh connection keeps its alias and ssh path after a reload', async ({ page, server }) => {
  await page.goto(server.url);
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^PostgreSQL/ }).click();
  await field(page, 'Name').fill('Behind the bastion');
  await field(page, 'User').fill('app');
  await field(page, 'Database').fill('shop');
  await page.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await button(page, 'System ssh').click();

  // The alias says host, port, user and key.
  await expect(field(page, 'SSH port')).toHaveCount(0);
  await expect(field(page, 'SSH user')).toHaveCount(0);
  await expect(field(page, 'Private key')).toHaveCount(0);
  await field(page, 'SSH alias').fill('bastion');
  await field(page, 'ssh program').fill('/opt/ssh/bin/ssh');
  await button(page, 'Save').click();

  await page.reload();
  await button(page, 'Edit Behind the bastion').click();
  await expect(page.getByRole('checkbox', { name: 'Use SSH tunnel' })).toBeChecked();
  await expect(button(page, 'System ssh')).toHaveAttribute('aria-pressed', 'true');
  await expect(field(page, 'SSH alias')).toHaveValue('bastion');
  await expect(field(page, 'ssh program')).toHaveValue('/opt/ssh/bin/ssh');
  await expect(field(page, 'SSH user')).toHaveCount(0);
});
