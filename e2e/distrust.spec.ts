import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures.ts';

// The worker's server, and so its data folder, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'allowed-files.json']) {
    rmSync(join(server.dataDir, file), { force: true });
  }
});

test('a certificate named by a pulled Project is shown before it is used', async ({ page, server, databases }) => {
  const { host, port, user, database, password } = databases.postgresql;
  const path = join(server.homeDir, 'distrusted');
  rmSync(path, { recursive: true, force: true });
  mkdirSync(join(path, '.agentable'), { recursive: true });
  const connection = { name: 'Team shop', engine: 'postgresql', host, port, user, database, tlsMode: 'verify-ca' };
  const committed = { id: 'committed', updatedAt: '2020-01-01T00:00:00.000Z', ...connection, tlsCa: '../not-there.crt' };
  writeFileSync(join(path, '.agentable', 'datasources.json'), JSON.stringify({ version: 1, connections: [committed] }));
  const named = join(server.homeDir, 'not-there.crt');

  await page.goto(server.url);
  await page.getByRole('button', { name: 'Open project folder…', exact: true }).click();
  const opening = page.getByRole('dialog', { name: 'Open project folder' });
  await opening.getByRole('textbox', { name: 'Folder' }).fill(path);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Edit Team shop' }).click();
  await page.getByLabel('Password', { exact: true }).fill(password);

  const dialog = page.getByRole('dialog', { name: 'Use these files?' });
  const test_ = page.getByRole('button', { name: /^Test (connection|again)$/ });
  const steps = page.getByRole('list', { name: 'Test steps' });
  await test_.click();
  await expect(dialog).toContainText(named);
  await expect(dialog).toContainText(`${host}:${port}`);
  // Declined: nothing was tried, and it is asked again.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(steps).toHaveCount(0);

  await test_.click();
  await dialog.getByRole('button', { name: 'Use these files' }).click();
  // Only now is the file looked for.
  await expect(steps).toContainText('there is no such file');
});
