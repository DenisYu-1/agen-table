import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

const holding = (...connections: { id: string }[]) =>
  JSON.stringify({
    version: 1,
    connections: connections.map((connection) => ({ updatedAt: '2020-01-01T00:00:00.000Z', ...connection })),
  });
const server = (id: string, name: string, host: string, tier: string) => ({
  id,
  name,
  engine: 'mysql',
  host,
  port: 3306,
  user: 'app',
  database: 'shop',
  tier,
});

/** Two Personal connections, and two in the opened Project `billing-api`. */
function seed({ dataDir, homeDir }: { dataDir: string; homeDir: string }, sqliteFile = '/data/notes.sqlite') {
  const project = join(homeDir, 'billing-api');
  mkdirSync(join(project, '.agentable'), { recursive: true });
  const file = join(project, '.agentable', 'datasources.json');
  writeFileSync(
    join(dataDir, 'connections.json'),
    holding(server('a', 'Analytics', 'analytics.internal', 'production'), {
      ...{ id: 'n', name: 'Notes', engine: 'sqlite', file: sqliteFile },
    }),
  );
  writeFileSync(
    file,
    holding(
      server('d', 'billing_dev', 'localhost', 'local'),
      {
        ...server('s', 'billing_staging', 'pg.staging.internal', 'staging'),
        ...{ sshHost: 'bastion.staging', sshPort: 22, sshUser: 'deploy', sshAuth: 'agent' },
      },
    ),
  );
  writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [project] }));
  return { project, file };
}

// The worker's server, and so its data folder, is shared by the tests it runs.
test.beforeEach(({ server }) => {
  for (const file of ['connections.json', 'projects.json', 'home.json']) {
    rmSync(join(server.dataDir, file), { force: true });
  }
});

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search connections' });
const nav = (page: Page) => page.getByRole('complementary', { name: 'Groups' });
/** A view, Project or Tier in the aside, by its label; the count is part of its name. */
const filter = (page: Page, label: string) => nav(page).getByRole('button', { name: new RegExp(`^${label} \\d+$`) });
const title = (page: Page) => page.getByRole('heading', { level: 1 });
const details = (page: Page) => page.getByRole('complementary', { name: 'Connection details' });
/** The names of the Connections shown, in order. */
const shown = (page: Page) => page.getByRole('main').locator('.cardname');

test('searches by name, host and Project, from the keyboard', async ({ page, server }) => {
  seed(server);
  await page.goto(server.url);
  await expect(shown(page)).toHaveText(['Analytics', 'Notes', 'billing_dev', 'billing_staging']);

  await page.keyboard.press('ControlOrMeta+k');
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('ANALY');
  await expect(shown(page)).toHaveText(['Analytics']);
  await search(page).fill('staging.internal');
  await expect(shown(page)).toHaveText(['billing_staging']);
  await search(page).fill('billing-api');
  await expect(shown(page)).toHaveText(['billing_dev', 'billing_staging']);

  await search(page).fill('nothing such');
  await expect(page.getByText('No connections match “nothing such”.')).toBeVisible();
  await expect(details(page)).toHaveCount(0);
  await button(page, 'Clear search').click();
  await expect(shown(page)).toHaveCount(4);
});

test('filters by Project and Tier, combined with search', async ({ page, server }) => {
  const { project } = seed(server);
  await page.goto(server.url);
  await expect(title(page)).toHaveText('All connections');
  await expect(filter(page, 'All connections')).toHaveAccessibleName('All connections 4');

  await filter(page, 'billing-api').click();
  await expect(title(page)).toHaveText('billing-api');
  await expect(page.getByRole('main')).toContainText(`${project} · 2 connections from .agentable/datasources.json`);
  await expect(shown(page)).toHaveText(['billing_dev', 'billing_staging']);
  await search(page).fill('dev');
  await expect(shown(page)).toHaveText(['billing_dev']);
  await search(page).fill('analytics');
  await expect(shown(page)).toHaveCount(0);

  await search(page).fill('');
  await filter(page, 'This machine').click();
  await expect(shown(page)).toHaveText(['Analytics', 'Notes']);

  // A Tier takes the Project's place, as in the design, and clicked again clears.
  await filter(page, 'Local').click();
  await expect(title(page)).toHaveText('Local');
  await expect(filter(page, 'This machine')).toHaveAttribute('aria-pressed', 'false');
  await expect(shown(page)).toHaveText(['Notes', 'billing_dev']);
  await search(page).fill('billing');
  await expect(shown(page)).toHaveText(['billing_dev']);
  await expect(page.getByRole('main')).toContainText('1 of 4 connections');
  await filter(page, 'Local').click();
  await expect(title(page)).toHaveText('All connections');

  // A closed Project is no longer filtered by.
  await search(page).fill('');
  await filter(page, 'billing-api').click();
  await button(page, 'Close project billing-api').click();
  await expect(title(page)).toHaveText('All connections');
});

test('pins and unpins, and remembers it on this machine only', async ({ page, server }) => {
  const { file } = seed(server);
  const committed = readFileSync(file, 'utf8');
  await page.goto(server.url);
  await filter(page, 'Pinned').click();
  await expect(page.getByText('No pinned connections.')).toBeVisible();
  await filter(page, 'All connections').click();

  await button(page, 'Pin billing_dev').click();
  await expect(button(page, 'Pin billing_dev')).toHaveAttribute('aria-pressed', 'true');
  await expect(filter(page, 'Pinned')).toHaveAccessibleName('Pinned 1');
  await page.reload();
  await filter(page, 'Pinned').click();
  await expect(shown(page)).toHaveText(['billing_dev']);
  expect(readFileSync(file, 'utf8')).toBe(committed);

  await button(page, 'Pin billing_dev').click();
  await expect(shown(page)).toHaveCount(0);
  await expect(filter(page, 'Pinned')).toHaveAccessibleName('Pinned 0');
});

test('lists as recent what was tested, the latest first', async ({ page, server, databases }) => {
  // The file is there once something was asked of it.
  await databases.query('sqlite', 'CREATE TABLE IF NOT EXISTS t (id INTEGER)');
  seed(server, databases.sqlite.file);
  await page.goto(server.url);
  await filter(page, 'Recent').click();
  await expect(page.getByText('No connections tested yet.')).toBeVisible();
  await filter(page, 'All connections').click();

  const works = page.getByRole('complementary', { name: 'Connection test' }).getByRole('status');
  await button(page, 'Edit Notes').click();
  await button(page, 'Test connection').click();
  await expect(works).toHaveText('The connection works.');
  await button(page, 'Cancel').click();

  // A new one that was tested before it was saved.
  await button(page, 'New connection').click();
  await page.getByRole('button', { name: /^SQLite/ }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Scratch');
  await page.getByRole('textbox', { name: 'File' }).fill(databases.sqlite.file);
  await button(page, 'Test connection').click();
  await expect(works).toHaveText('The connection works.');
  await button(page, 'Save').click();

  await filter(page, 'Recent').click();
  await expect(shown(page)).toHaveText(['Scratch', 'Notes']);
  await expect(filter(page, 'Recent')).toHaveAccessibleName('Recent 2');
  await button(page, 'Notes').click();
  await expect(details(page)).toContainText('Tested just now');
  await expect(details(page)).toContainText(/SQLite 3\.\d+/);
});

test('switches between cards and list, and remembers it', async ({ page, server }) => {
  seed(server);
  await page.goto(server.url);
  const layout = page.getByRole('group', { name: 'Layout' });
  await expect(layout.getByRole('button', { name: 'Cards' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('list', { name: 'Saved connections' })).toBeVisible();

  await layout.getByRole('button', { name: 'List' }).click();
  const table = page.getByRole('table', { name: 'Saved connections' });
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(table.getByRole('row').nth(1)).toContainText('analytics.internal:3306/shop');
  await expect(page.getByRole('list', { name: 'Saved connections' })).toHaveCount(0);
  await button(page, 'Pin Notes').click();
  await search(page).fill('notes');
  await expect(shown(page)).toHaveText(['Notes']);

  await page.reload();
  await expect(table.getByRole('row')).toHaveCount(3);
  await layout.getByRole('button', { name: 'Cards' }).click();
  await expect(page.getByRole('list', { name: 'Saved connections' })).toBeVisible();
});

test('shows the details of the selected connection', async ({ page, server }) => {
  const { file } = seed(server);
  await page.goto(server.url);
  // The first one shown, until another is picked.
  await expect(details(page).getByRole('heading', { name: 'Analytics' })).toBeVisible();
  await expect(details(page)).toContainText('mysql://app@analytics.internal:3306/shop');
  await expect(details(page)).toContainText('Production');
  await expect(details(page)).toContainText(join(server.dataDir, 'connections.json'));
  await expect(details(page)).toContainText('Read-only connection');
  await expect(details(page)).toContainText('Not tested yet');

  await button(page, 'billing_staging').click();
  await expect(details(page).getByRole('heading', { name: 'billing_staging' })).toBeVisible();
  await expect(details(page)).toContainText('billing-api');
  await expect(details(page)).toContainText(file);
  await expect(details(page)).toContainText('Writes allowed');
  await expect(details(page)).toContainText('Every write asks for confirmation.');
  await expect(details(page)).toContainText('SSH via bastion.staging');
  await expect(page.getByRole('listitem').filter({ hasText: 'billing_staging' }).getByTitle('SSH tunnel')).toBeVisible();
  // A click anywhere on a card selects it.
  await page.getByRole('listitem').filter({ hasText: 'Notes' }).getByText('SQLite').click();
  await expect(details(page)).toContainText('sqlite:/data/notes.sqlite');
  await expect(details(page)).toContainText('Changes apply right away.');

  await details(page).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Notes');
});
