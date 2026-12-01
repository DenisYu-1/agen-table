import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { expect, test } from './fixtures.ts';

test('search the history and open an entry into a Console', async ({ page, request, server, databases }) => {
  for (const file of ['connections.json', 'projects.json']) rmSync(join(server.dataDir, file), { force: true });
  await databases.query('sqlite', 'SELECT 1');
  const res = await request.post(server.origin + API_PATHS.connections, {
    headers: { [TOKEN_HEADER]: server.token },
    data: { name: 'Shop', engine: 'sqlite', file: databases.sqlite.file },
  });
  expect(res.ok()).toBe(true);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const editor = page.getByRole('textbox', { name: 'SQL' });
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  const entries = page.getByRole('list', { name: 'History' }).getByRole('button');

  await page.goto(server.url);
  await button('Workbench').click();
  await button('History').click();
  await button('New console').click();

  // The worker's history has other tests' runs too.
  const search = page.getByRole('searchbox', { name: 'Search history' });
  await search.fill('history_e2e');
  await expect(entries).toHaveCount(0);

  // The panel is open while it runs: the run shows up in it.
  await editor.fill("SELECT 'history_e2e' AS note;\nSELECT * FROM history_e2e_nowhere");
  await editor.press('ControlOrMeta+a');
  await editor.press('ControlOrMeta+Enter');
  await expect(entries).toHaveText([
    /Shopfailed\d+ msSELECT \* FROM history_e2e_nowhere$/,
    /Shop1 row\d+ msSELECT 'history_e2e' AS note$/,
  ]);

  await search.fill("'history_e2e'");
  await expect(entries).toHaveCount(1);
  await entries.click();
  await expect(tabs).toHaveText(['console Shop', 'console 2 Shop']);
  await expect(editor.filter({ visible: true })).toHaveText("SELECT 'history_e2e' AS note");
});
