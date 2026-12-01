import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './fixtures.ts';

test('the Cross-check: told on opening, files shown, copied here, then remembered and reset', async ({ page, server }) => {
  // Another install on this machine, as it records itself.
  const theirs = join(server.homeDir, 'other-data');
  const registry = join(server.homeDir, '.agentable', 'stores.json');
  const own = JSON.parse(readFileSync(registry, 'utf8')) as { stores: object[] };
  mkdirSync(theirs);
  // Saved queries of earlier tests in this worker would be differences too.
  for (const path of ['connections.json', 'projects.json', 'queries']) {
    rmSync(join(server.dataDir, path), { recursive: true, force: true });
  }
  const other = {
    id: 'other',
    label: 'Other',
    dataDir: theirs,
    projectFolder: '.other',
    keychainService: 'agentable:other',
  };
  writeFileSync(registry, JSON.stringify({ ...own, stores: [...own.stores, other] }));
  const shop = {
    id: 'from-other',
    updatedAt: '2020-01-01T00:00:00.000Z',
    name: 'Their shop',
    engine: 'postgresql',
    host: 'db.example',
    port: 5432,
    // Never read here: only shown.
    tlsCa: '/nowhere/ca.pem',
    sshHost: 'bastion.example',
    sshPort: 22,
    sshUser: 'deploy',
    sshAuth: 'agent',
  };
  writeFileSync(join(theirs, 'connections.json'), JSON.stringify({ version: 1, connections: [shop] }));

  try {
    await page.goto(server.url);
    await expect(page.getByText('1 difference with Other', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Cross-check', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Cross-check' });
    const difference = dialog.getByRole('listitem', { name: 'Their shop' });
    await expect(difference).toContainText('Only in Other');
    await expect(difference).toContainText('host: db.example');

    await difference.getByRole('button', { name: 'Copy here' }).click();
    const files = page.getByRole('dialog', { name: 'Use these files?' });
    await expect(files).toContainText('/nowhere/ca.pem');
    await expect(files).toContainText('db.example:5432 through deploy@bastion.example:22');
    await files.getByRole('button', { name: 'Use these files' }).click();

    await expect(dialog).toContainText('No differences.');
    await dialog.getByRole('button', { name: 'Close' }).click();
    const saved = page.getByRole('list', { name: 'Saved connections' });
    await expect(saved).toContainText('Their shop');

    await page.getByRole('button', { name: 'Cross-check', exact: true }).click();
    const newest = dialog.getByRole('checkbox', { name: 'Always take the newest' });
    await newest.click();
    await expect(newest).toBeChecked();
    const renamed = { ...shop, name: 'Renamed shop', updatedAt: '2999-01-01T00:00:00.000Z' };
    writeFileSync(join(theirs, 'connections.json'), JSON.stringify({ version: 1, connections: [renamed] }));
    await page.reload();
    await expect(page.getByText('1 copied as you chose', { exact: true })).toBeVisible();
    await expect(saved).toContainText('Renamed shop');

    await page.getByRole('button', { name: 'Cross-check', exact: true }).click();
    await dialog.getByRole('button', { name: 'Reset remembered choices' }).click();
    await expect(newest).not.toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Reset remembered choices' })).toBeHidden();
  } finally {
    writeFileSync(registry, JSON.stringify(own));
    rmSync(theirs, { recursive: true, force: true });
    rmSync(join(server.dataDir, 'connections.json'), { force: true });
    rmSync(join(server.dataDir, 'cross-check.json'), { force: true });
  }
});

test('the Cross-check: a Saved query is read, copied here, and its deletion asked about', async ({ page, server }) => {
  const theirs = join(server.homeDir, 'queries-data');
  const registry = join(server.homeDir, '.agentable', 'stores.json');
  const own = JSON.parse(readFileSync(registry, 'utf8')) as { stores: object[] };
  const clear = () => {
    for (const path of ['connections.json', 'projects.json', 'queries', 'cross-check.json']) {
      rmSync(join(server.dataDir, path), { recursive: true, force: true });
    }
  };
  clear();
  mkdirSync(join(theirs, 'queries'), { recursive: true });
  const other = { id: 'queries', label: 'Other', dataDir: theirs, projectFolder: '.other' };
  writeFileSync(registry, JSON.stringify({ ...own, stores: [...own.stores, other] }));
  writeFileSync(join(theirs, 'queries', 'stuck refunds.sql'), "SELECT 'stuck'");
  const mine = join(server.dataDir, 'queries', 'stuck refunds.sql');

  try {
    await page.goto(server.url);
    await expect(page.getByText('1 difference with Other', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Cross-check', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Cross-check' });
    const difference = dialog.getByRole('listitem', { name: 'stuck refunds' });
    await expect(difference).toContainText('Only in Other');
    await expect(difference).toContainText("SELECT 'stuck'");

    await difference.getByRole('button', { name: 'Copy here' }).click();
    await expect(dialog).toContainText('No differences.');
    expect(readFileSync(mine, 'utf8')).toBe("SELECT 'stuck'");

    rmSync(join(theirs, 'queries', 'stuck refunds.sql'));
    await page.reload();
    await page.getByRole('button', { name: 'Cross-check', exact: true }).click();
    await expect(difference).toContainText('Deleted in Other');
    expect(existsSync(mine)).toBe(true);
    await difference.getByRole('button', { name: 'Delete here' }).click();
    await expect(dialog).toContainText('No differences.');
    expect(existsSync(mine)).toBe(false);
  } finally {
    writeFileSync(registry, JSON.stringify(own));
    rmSync(theirs, { recursive: true, force: true });
    clear();
  }
});
