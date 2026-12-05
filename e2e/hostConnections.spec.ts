import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type Connection, type ConnectionList } from '@agentable/shared';
import { expect, type Page } from '@playwright/test';
import { test } from './hostFixture.ts';

/**
 * The Connections dialog as a host gets it (packages/app/host/parts.js): opened from the Explorer over the host's
 * window, one draft per Connection until Apply or OK, the host's own access section, and a new Connection from the
 * `.env` the host names.
 */

const explorer = (page: Page) => page.locator('#explorer');
const tree = (page: Page) => explorer(page).getByRole('tree', { name: 'Database objects' });
const node = (page: Page, name: string) => tree(page).getByRole('treeitem', { name, exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Connections' });
const list = (page: Page) => dialog(page).getByRole('listbox', { name: 'Connections' });
const entry = (page: Page, name: string) =>
  list(page).getByRole('option', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}( ·|$)`) });
const field = (page: Page, name: string) => dialog(page).getByRole('textbox', { name, exact: true });
const footer = (page: Page) => dialog(page).getByRole('contentinfo');

test.describe.configure({ mode: 'serial' });

let project: string;
let envFile: string;

test.beforeAll(async ({ host, request }) => {
  for (const file of ['connections.json', 'projects.json', 'tab-states.json']) {
    rmSync(join(host.dataDir, file), { force: true });
  }
  project = join(host.root, 'dialog-shop');
  mkdirSync(project, { recursive: true });
  envFile = join(project, '.env');
  writeFileSync(envFile, 'DB_CONNECTION=mysql\nDB_HOST=db.example\nDB_DATABASE=shop\nDB_USERNAME=app\nDB_PASSWORD=hunter2\n');
  const headers = { [TOKEN_HEADER]: host.token };
  const sample = await request.post(host.api + API_PATHS.sample, { headers });
  expect(sample.ok()).toBe(true);
  const { file } = (await sample.json()) as { file: string };
  expect((await request.post(host.api + API_PATHS.projects, { headers, data: { path: project } })).ok()).toBe(true);
  const data = { name: 'Shop A', engine: 'sqlite', file, project };
  expect((await request.post(host.api + API_PATHS.connections, { headers, data })).ok()).toBe(true);
});

/** The host's page, with the Project; `more` are the host's switches (`env`, `access`). */
async function open(page: Page, url: string, more: Record<string, string> = {}) {
  const query = new URLSearchParams({ a: project, ...more });
  await page.goto(`${url.replace('/?', '/parts.html?')}&${query}`);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(node(page, 'Shop A')).toBeVisible();
}

/** Every Connection the server has, Personal and in the Project. */
async function saved(page: Page, { api, token }: { api: string; token: string }) {
  const answer = await page.request.get(api + API_PATHS.connections, { headers: { [TOKEN_HEADER]: token } });
  const { connections, projects } = (await answer.json()) as ConnectionList;
  return [...connections, ...projects.flatMap((one) => one.connections)] as Connection[];
}

async function properties(page: Page, name: string) {
  await node(page, name).click();
  await explorer(page).getByRole('button', { name: 'Properties' }).click();
  await expect(dialog(page)).toBeVisible();
}

test('Properties opens the dialog on the selected Connection, with all of them listed', async ({ page, host }) => {
  await open(page, host.url);
  await properties(page, 'Shop A');
  await expect(entry(page, 'Shop A')).toHaveAttribute('aria-selected', 'true');
  await expect(entry(page, 'Sample shop')).toBeVisible();
  await expect(field(page, 'Name')).toHaveValue('Shop A');

  // The context menu too.
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await node(page, 'Sample shop').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Properties…' }).click();
  await expect(field(page, 'Name')).toHaveValue('Sample shop');
});

test('keeps a draft of each Connection until Apply, and says how many have unsaved changes', async ({ page, host }) => {
  await open(page, host.url);
  await properties(page, 'Shop A');
  await expect(footer(page)).not.toContainText('Unsaved');
  await field(page, 'Name').fill('Shop Alpha');
  await expect(entry(page, 'Shop Alpha')).toHaveAccessibleName('Shop Alpha · unsaved');
  await expect(footer(page)).toContainText('Unsaved changes in 1 connection');

  await entry(page, 'Sample shop').click();
  await field(page, 'Comment').fill('The one to play with');
  await expect(footer(page)).toContainText('Unsaved changes in 2 connections');
  await entry(page, 'Shop Alpha').click();
  await expect(field(page, 'Name')).toHaveValue('Shop Alpha');

  await dialog(page).getByRole('button', { name: 'Apply' }).click();
  await expect(footer(page)).not.toContainText('Unsaved');
  await expect(dialog(page)).toBeVisible();
  await expect(node(page, 'Shop Alpha')).toBeVisible();
  const after = await saved(page, host);
  expect(after.find(({ name }) => name === 'Sample shop')?.comment).toBe('The one to play with');

  await field(page, 'Name').fill('Shop A');
  await dialog(page).getByRole('button', { name: 'OK' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(node(page, 'Shop A')).toBeVisible();
});

test('Cancel, Esc and a click beside the dialog drop the drafts', async ({ page, host }) => {
  await open(page, host.url);
  await properties(page, 'Shop A');
  await field(page, 'Name').fill('Changed');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);

  await properties(page, 'Shop A');
  await expect(field(page, 'Name')).toHaveValue('Shop A');
  await field(page, 'Name').fill('Changed');
  await page.mouse.click(5, 5);
  await expect(dialog(page)).toHaveCount(0);

  await properties(page, 'Shop A');
  await field(page, 'Name').fill('Changed');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(node(page, 'Shop A')).toBeVisible();
});

test('adds, duplicates and removes Connections, each saved by OK', async ({ page, host }) => {
  await open(page, host.url);
  await explorer(page).getByRole('button', { name: 'New' }).click();
  await explorer(page).getByRole('menuitem', { name: /^PostgreSQL/ }).click();
  await expect(field(page, 'Name')).toHaveValue('New PostgreSQL connection');
  await expect(field(page, 'Port')).toHaveValue('5432');
  await field(page, 'Name').fill('Reports');
  await field(page, 'Database').fill('reports');
  await expect(dialog(page).getByText('postgres://localhost:5432/reports')).toBeVisible();

  await entry(page, 'Sample shop').click();
  await dialog(page).getByRole('button', { name: 'Duplicate' }).click();
  await expect(field(page, 'Name')).toHaveValue('Sample shop (copy)');
  await dialog(page).getByRole('button', { name: 'Add connection' }).click();
  await expect(field(page, 'Name')).toHaveValue('New MySQL connection');
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await expect(entry(page, 'New MySQL connection')).toHaveCount(0);
  await expect(footer(page)).toContainText('Unsaved changes in 2 connections');

  await dialog(page).getByRole('button', { name: 'OK' }).click();
  await expect(node(page, 'Reports')).toBeVisible();
  await expect(node(page, 'Sample shop (copy)')).toBeVisible();
  // New ones go into the Project in view, unless told otherwise.
  const reports = (await saved(page, host)).find(({ name }) => name === 'Reports');
  expect(reports).toMatchObject({ engine: 'postgresql', port: 5432, database: 'reports' });

  await properties(page, 'Reports');
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await entry(page, 'Sample shop (copy)').click();
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await expect(footer(page)).toContainText('2 connections to remove');
  await dialog(page).getByRole('button', { name: 'OK' }).click();
  await expect(node(page, 'Reports')).toHaveCount(0);
  await expect(node(page, 'Sample shop (copy)')).toHaveCount(0);
  expect((await saved(page, host)).map(({ name }) => name).sort()).toEqual(['Sample shop', 'Shop A']);
});

test('stores a Connection in the Project or only on this machine', async ({ page, host }) => {
  await open(page, host.url);
  await properties(page, 'Shop A');
  const storedIn = dialog(page).getByRole('group', { name: 'Stored in' });
  await expect(storedIn.getByRole('button', { name: 'Project' })).toHaveAttribute('aria-pressed', 'true');
  await storedIn.getByRole('button', { name: 'This machine' }).click();
  await dialog(page).getByRole('button', { name: 'Apply' }).click();
  await expect(footer(page)).not.toContainText('Unsaved');
  const { connections } = (await (
    await page.request.get(host.api + API_PATHS.connections, { headers: { [TOKEN_HEADER]: host.token } })
  ).json()) as ConnectionList;
  expect(connections.map(({ name }) => name)).toContain('Shop A');

  await storedIn.getByRole('button', { name: 'Project' }).click();
  await dialog(page).getByRole('button', { name: 'OK' }).click();
  await expect(dialog(page)).toHaveCount(0);
  const list = (await (
    await page.request.get(host.api + API_PATHS.connections, { headers: { [TOKEN_HEADER]: host.token } })
  ).json()) as ConnectionList;
  expect(list.connections.map(({ name }) => name)).not.toContain('Shop A');
});

test('has General, SSH tunnel, SSL / TLS and Advanced sections, and saves what they hold', async ({ page, host }) => {
  await open(page, host.url);
  await explorer(page).getByRole('button', { name: 'New' }).click();
  await explorer(page).getByRole('menuitem', { name: /^MySQL/ }).click();
  const sections = dialog(page).getByRole('tablist', { name: 'Sections' });
  await field(page, 'Name').fill('Warehouse');
  await dialog(page).getByRole('group', { name: 'Tier' }).getByRole('button', { name: 'Staging' }).click();

  await sections.getByRole('tab', { name: 'SSH tunnel' }).click();
  await dialog(page).getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await field(page, 'SSH host').fill('bastion.example');
  await field(page, 'SSH user').fill('deploy');
  await field(page, 'Private key').fill('~/.ssh/id_ed25519');

  await sections.getByRole('tab', { name: 'SSL / TLS' }).click();
  await dialog(page).getByRole('combobox', { name: 'Mode' }).selectOption('require');

  await sections.getByRole('tab', { name: 'Advanced' }).click();
  await field(page, 'Session time zone').fill('UTC');
  await dialog(page).getByRole('spinbutton', { name: 'Rows per page' }).fill('50');
  await dialog(page).getByRole('spinbutton', { name: 'Statement timeout, s' }).fill('30');
  await field(page, 'Run on connect').fill("SET NAMES 'utf8mb4'");

  // What another section holds stays while one is shown.
  await sections.getByRole('tab', { name: 'General' }).click();
  await expect(field(page, 'Name')).toHaveValue('Warehouse');
  await dialog(page).getByRole('button', { name: 'OK' }).click();
  await expect(node(page, 'Warehouse')).toBeVisible();
  expect((await saved(page, host)).find(({ name }) => name === 'Warehouse')).toMatchObject({
    tier: 'staging',
    sshHost: 'bastion.example',
    sshUser: 'deploy',
    tlsMode: 'require',
    timeZone: 'UTC',
    rowsPerPage: 50,
    statementTimeout: 30,
    runOnConnect: "SET NAMES 'utf8mb4'",
  });

  await properties(page, 'Warehouse');
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await dialog(page).getByRole('button', { name: 'OK' }).click();
  await expect(node(page, 'Warehouse')).toHaveCount(0);
});

test('tests the Connection as it is in the dialog', async ({ page, host }) => {
  await open(page, host.url);
  await properties(page, 'Sample shop');
  await dialog(page).getByRole('button', { name: 'Test connection' }).click();
  await expect(dialog(page).getByRole('status')).toHaveText('The connection works.');
  await field(page, 'File').fill(join(host.root, 'not-there', 'x.sqlite'));
  await expect(dialog(page).getByRole('status')).toHaveText('');
  await dialog(page).getByRole('button', { name: 'Test connection' }).click();
  await expect(dialog(page).getByRole('status')).toContainText('The test failed');
});

test("shows the host's access section in place of its own", async ({ page, host }) => {
  await open(page, host.url);
  await properties(page, 'Shop A');
  await expect(dialog(page).getByRole('region', { name: 'Agent access' })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  await open(page, host.url, { access: '1' });
  await properties(page, 'Shop A');
  await expect(dialog(page).getByRole('region', { name: 'Agent access' })).toContainText('Access of Shop A');
  await entry(page, 'Sample shop').click();
  await expect(dialog(page).getByRole('region', { name: 'Agent access' })).toContainText('Access of Sample shop');
});

test('prefills a new Connection from the .env the host names, and offers none without one', async ({ page, host }) => {
  await open(page, host.url);
  await explorer(page).getByRole('button', { name: 'New' }).click();
  await expect(explorer(page).getByRole('menuitem', { name: /^MySQL/ })).toBeVisible();
  await expect(explorer(page).getByRole('menuitem', { name: /Import from \.env/ })).toHaveCount(0);

  await open(page, host.url, { env: envFile });
  await explorer(page).getByRole('button', { name: 'New' }).click();
  await explorer(page).getByRole('menuitem', { name: /Import from \.env/ }).click();
  await expect(field(page, 'Name')).toHaveValue('dialog-shop');
  await expect(field(page, 'Comment')).toHaveValue(`Read from ${envFile}`);
  await expect(field(page, 'Host')).toHaveValue('db.example');
  await expect(field(page, 'Port')).toHaveValue('3306');
  await expect(field(page, 'User')).toHaveValue('app');
  await expect(field(page, 'Database')).toHaveValue('shop');
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue('hunter2');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(node(page, 'dialog-shop')).toHaveCount(0);
});

test("keeps the host's access section's change as a draft: saved on Apply or OK, dropped on Cancel", async ({ page, host }) => {
  const heard = page.locator('output');
  const hostAccess = dialog(page).getByRole('checkbox', { name: 'Host access' });
  await open(page, host.url, { access: '1' });
  await properties(page, 'Shop A');
  const id = (await saved(page, host)).find(({ name }) => name === 'Shop A')!.id;

  await hostAccess.check();
  await expect(footer(page)).toContainText('Unsaved changes in 1 connection');
  await entry(page, 'Sample shop').click();
  await expect(hostAccess).not.toBeChecked();
  await entry(page, 'Shop A').click();
  await expect(hostAccess).toBeChecked();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(heard).not.toContainText('access of');

  await properties(page, 'Shop A');
  await expect(hostAccess).not.toBeChecked();
  await hostAccess.check();
  await dialog(page).getByRole('button', { name: 'Apply' }).click();
  await expect(heard).toContainText(`access of ${id} saved`);
  await expect(footer(page)).not.toContainText('Unsaved');
  await expect(hostAccess).not.toBeChecked();

  // A new Connection gets it once it has an id.
  await dialog(page).getByRole('button', { name: 'Add connection' }).click();
  await field(page, 'Name').fill('Host access shop');
  await hostAccess.check();
  await dialog(page).getByRole('button', { name: 'OK' }).click();
  await expect(dialog(page)).toBeHidden();
  const made = (await saved(page, host)).find(({ name }) => name === 'Host access shop');
  expect(made).toBeDefined();
  await expect(heard).toContainText(`access of ${made!.id} saved`);
});
