import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS } from '@agentable/shared';
import { expect } from '@playwright/test';
import { test } from './hostFixture.ts';

// The Cross-check in a host's Explorer (`crossCheck`): one line only while there are differences, answered in the dialog.
test('the Explorer tells of differences in one line; Review keeps them or copies here', async ({ page, host }) => {
  const theirs = join(host.root, 'other-data');
  const registry = join(host.root, '.agentable', 'stores.json');
  const own = JSON.parse(readFileSync(registry, 'utf8')) as { stores: object[] };
  const mine = join(host.dataDir, 'connections.json');
  const clear = () => {
    for (const file of ['connections.json', 'projects.json', 'cross-check.json', 'queries']) {
      rmSync(join(host.dataDir, file), { recursive: true, force: true });
    }
  };
  clear();
  mkdirSync(theirs);
  const names = (all: string[]) =>
    JSON.stringify({
      version: 1,
      connections: all.map((name) => ({ id: name, updatedAt: '2020-01-01T00:00:00.000Z', name, engine: 'sqlite', file: '/nowhere/shop.db' })),
    });
  const url = `${host.url.replace('/?', '/parts.html?')}&cross=1`;
  const explorer = page.locator('#explorer');
  const compared = () => page.waitForResponse((res) => res.url().endsWith(API_PATHS.crossCheck));

  try {
    // No other Store: compared, and nothing said.
    await Promise.all([compared(), page.goto(url)]);
    await expect(explorer.getByText('No connections yet.')).toBeVisible();
    await expect(explorer.getByRole('button', { name: 'Review' })).toHaveCount(0);

    const other = { id: 'other', label: 'Other', dataDir: theirs, projectFolder: '.other' };
    writeFileSync(registry, JSON.stringify({ ...own, stores: [...own.stores, other] }));
    const before = names(['First', 'Second']);
    writeFileSync(join(theirs, 'connections.json'), before);

    // A host that does not ask for it is told nothing, not even with differences.
    await page.goto(url.replace('&cross=1', ''));
    await expect(explorer.getByText('No connections yet.')).toBeVisible();
    await expect(explorer.getByRole('button', { name: 'Review' })).toHaveCount(0);

    await page.goto(url);
    await expect(explorer.getByText('2 differences with Other', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await explorer.getByRole('button', { name: 'Review' }).click();
    const dialog = page.getByRole('dialog', { name: 'Cross-check' });
    await dialog.getByRole('listitem', { name: 'First' }).getByRole('button', { name: 'Keep different' }).click();
    await expect(dialog.getByRole('listitem')).toHaveCount(1);
    await expect(explorer.getByRole('treeitem')).toHaveCount(0);

    await dialog.getByRole('listitem', { name: 'Second' }).getByRole('button', { name: 'Copy here' }).click();
    // The line is gone with the last difference; the dialog stays until it is closed.
    await expect(dialog).toContainText('No differences.');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(explorer.getByRole('treeitem', { name: 'Second', exact: true })).toBeVisible();
    await expect(explorer.getByRole('button', { name: 'Review' })).toHaveCount(0);
    expect(readFileSync(mine, 'utf8')).not.toContain('First');
    expect(readFileSync(join(theirs, 'connections.json'), 'utf8')).toBe(before);
  } finally {
    writeFileSync(registry, JSON.stringify(own));
    rmSync(theirs, { recursive: true, force: true });
    clear();
  }
});
