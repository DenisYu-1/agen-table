import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { fakeSsh } from '../packages/server/test/fakeSsh.ts';
import { createWorkerDatabases } from '../test/engines.ts';
import { expect, type Page } from '@playwright/test';
import { test } from './hostFixture.ts';

/**
 * The Explorer, Table tab and Console as a host lays them out (packages/app/host/parts.js): each in a box of its
 * own, sharing one store; the host keeps the tab list and tells each part its Project and session key.
 */

const heard = (page: Page) => page.locator('output');
const explorer = (page: Page) => page.locator('#explorer');
const tabBox = (page: Page) => page.locator('#tab');
const tree = (page: Page) => explorer(page).getByRole('tree', { name: 'Database objects' });
const node = (page: Page, name: string) => tree(page).getByRole('treeitem', { name, exact: true });
const grid = (page: Page, table: string) => tabBox(page).getByRole('table', { name: `Rows of ${table}` });
const cell = (page: Page, table: string, row: number, column: number) =>
  grid(page, table).locator('tbody tr:not([aria-hidden]):not(.new)').nth(row).locator('td:not(.rn)').nth(column);

test.describe.configure({ mode: 'serial' });

let projects: { a: string; b: string };

test.beforeAll(async ({ host, request }) => {
  for (const file of ['connections.json', 'projects.json', 'tab-states.json']) {
    rmSync(join(host.dataDir, file), { force: true });
  }
  projects = { a: join(host.root, 'shop-a'), b: join(host.root, 'shop-b') };
  const headers = { [TOKEN_HEADER]: host.token };
  // The Personal sample, and one Project connection in each Project, to the same file.
  const sample = await request.post(host.api + API_PATHS.sample, { headers });
  expect(sample.ok()).toBe(true);
  const { file } = (await sample.json()) as { file: string };
  for (const [name, path] of Object.entries(projects)) {
    mkdirSync(path, { recursive: true });
    expect((await request.post(host.api + API_PATHS.projects, { headers, data: { path } })).ok()).toBe(true);
    const data = { name: `Shop ${name.toUpperCase()}`, engine: 'sqlite', file, project: path };
    expect((await request.post(host.api + API_PATHS.connections, { headers, data })).ok()).toBe(true);
  }
});

/** Opens the host's page as after a start: no session from an earlier test, nothing the host remembered. */
async function open(
  page: Page,
  url: string,
  { api, token, dataDir }: { api: string; token: string; dataDir: string },
  extra = '',
) {
  rmSync(join(dataDir, 'tab-states.json'), { force: true });
  const headers = { [TOKEN_HEADER]: token };
  const { connected } = (await (await page.request.get(api + API_PATHS.explorer, { headers })).json()) as {
    connected: { id: string; project?: string }[];
  };
  for (const { id, project } of connected) {
    const query = new URLSearchParams({ id, ...(project !== undefined && { project }) });
    await page.request.delete(`${api}${API_PATHS.explorer}?${query}`, { headers });
  }
  await page.goto(`${url.replace('/?', '/parts.html?')}&a=${encodeURIComponent(projects.a)}&b=${encodeURIComponent(projects.b)}${extra}`);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(node(page, 'Sample shop')).toBeVisible();
}

async function connectSample(page: Page) {
  await explorer(page).getByRole('button', { name: 'Connect Sample shop', exact: true }).click();
  await expect(node(page, 'customers')).toBeVisible();
}

test('lists the Project connections of the Project the host gives, and the Personal ones', async ({ page, host }) => {
  await open(page, host.url, host);
  await expect(node(page, 'Shop A')).toBeVisible();
  await expect(node(page, 'Shop B')).toHaveCount(0);

  await page.getByRole('button', { name: 'Project B' }).click();
  await expect(node(page, 'Shop B')).toBeVisible();
  await expect(node(page, 'Shop A')).toHaveCount(0);

  await page.getByRole('button', { name: 'No project' }).click();
  await expect(node(page, 'Shop B')).toHaveCount(0);
  await expect(node(page, 'Sample shop')).toBeVisible();
});

test('says when the filter finds no table', async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await explorer(page).getByRole('searchbox', { name: 'Filter' }).fill('nothing like it');
  await expect(explorer(page).getByText('No tables match.')).toBeVisible();
});

test("opening a table in the Explorer asks the host, whose Table tab shows the table's rows", async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'customers').dblclick();
  await expect(heard(page)).toContainText('table main.customers');
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Ada Park');

  // F4, and the toolbar, on a selected table.
  await node(page, 'products').click();
  await node(page, 'products').press('F4');
  await expect(cell(page, 'products', 0, 1)).toHaveText('Notebook');
  await node(page, 'orders').click();
  await explorer(page).getByRole('button', { name: 'Edit data' }).click();
  await expect(heard(page)).toContainText('table main.orders');

  await explorer(page).getByRole('button', { name: 'Open query console' }).click();
  await expect(heard(page)).toContainText('console');
  await expect(tabBox(page).getByRole('textbox', { name: 'SQL' })).toBeVisible();
});

test("a Table tab's filter is back after a reload", async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'customers').dblclick();
  await tabBox(page).getByRole('textbox', { name: 'WHERE' }).fill("city = 'Zagreb'");
  await tabBox(page).getByRole('textbox', { name: 'WHERE' }).press('Enter');
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Boris Novak');

  await page.reload();
  await expect(tabBox(page).getByRole('textbox', { name: 'WHERE' })).toHaveValue("city = 'Zagreb'");
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Boris Novak');
});

test("a Table tab's column widths are back after a reload", async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'customers').dblclick();
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Ada Park');
  const header = grid(page, 'customers').getByRole('columnheader', { name: /^name/ });
  const width = async () => Math.round((await header.boundingBox())!.width);
  const before = await width();
  const edge = (await header.locator('.colsize').boundingBox())!;
  const kept = page.waitForResponse((response) => response.url().includes(API_PATHS.tabStates) && response.request().method() === 'PUT');
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 + 60, edge.y + edge.height / 2);
  await page.mouse.up();
  await kept;
  await page.reload();
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Ada Park');
  expect(await width()).toBe(before + 60);
});

test("a Table tab's column order is back after a reload", async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'customers').dblclick();
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Ada Park');
  const header = (at: number) => grid(page, 'customers').locator('thead th:not(.rn)').nth(at);
  const from = (await header(1).boundingBox())!;
  const to = (await header(0).boundingBox())!;
  const kept = page.waitForResponse((response) => response.url().includes(API_PATHS.tabStates) && response.request().method() === 'PUT');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 3, to.y + to.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(cell(page, 'customers', 0, 0)).toHaveText('Ada Park');
  await kept;
  await page.reload();
  await expect(cell(page, 'customers', 0, 0)).toHaveText('Ada Park');
});

test("a Table tab's Hidden columns are back after a reload, and Show all clears them", async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'customers').dblclick();
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Ada Park');
  const names = tabBox(page).locator('table[aria-label="Rows of customers"] thead th:not(.rn) span:first-child').filter({ hasText: /./ });
  const all = await names.allTextContents();
  const kept = page.waitForResponse((response) => response.url().includes(API_PATHS.tabStates) && response.request().method() === 'PUT');
  await tabBox(page).getByRole('button', { name: 'Columns', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Columns' });
  await modal.getByRole('textbox', { name: 'Filter columns' }).fill(all[1]!);
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await expect(names).toHaveText(all.filter((_, at) => at !== 1));
  await kept;
  await page.reload();
  await expect(names).toHaveText(all.filter((_, at) => at !== 1));
  await tabBox(page).getByRole('button', { name: 'Columns · 1 hidden', exact: true }).click();
  const cleared = page.waitForResponse((response) => response.url().includes(API_PATHS.tabStates) && response.request().method() === 'PUT');
  await modal.getByRole('button', { name: 'Show all' }).click();
  await page.keyboard.press('Escape');
  await expect(names).toHaveText(all);
  await cleared;
  await page.reload();
  await expect(names).toHaveText(all);
});

test('a Table tab with pending changes reports them and asks before the host closes it', async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'products').dblclick();
  await cell(page, 'products', 0, 1).dblclick();
  await tabBox(page).getByRole('textbox', { name: 'Edit cell' }).fill('Sketchbook');
  await tabBox(page).getByRole('textbox', { name: 'Edit cell' }).press('Enter');
  await expect(heard(page)).toContainText('unsaved products');

  await page.getByRole('button', { name: 'Close products' }).click();
  const ask = page.getByRole('dialog', { name: 'Discard 1 pending change?' });
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await expect(heard(page)).toContainText('kept products');
  await expect(cell(page, 'products', 0, 1)).toHaveText('Sketchbook');

  await page.getByRole('button', { name: 'Close products' }).click();
  await page.getByRole('dialog', { name: 'Discard 1 pending change?' }).getByRole('button', { name: 'Discard' }).click();
  await expect(heard(page)).toContainText('closed products');
  await expect(grid(page, 'products')).toHaveCount(0);
});

test("a Table tab keeps pending changes over a reload, and asks before the host's new filter drops them", async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'customers').dblclick();
  await cell(page, 'customers', 0, 1).dblclick();
  await tabBox(page).getByRole('textbox', { name: 'Edit cell' }).fill('Ada Edited');
  const kept = page.waitForResponse((response) => response.url().includes(API_PATHS.tabStates) && response.request().method() === 'PUT');
  await tabBox(page).getByRole('textbox', { name: 'Edit cell' }).press('Enter');
  await kept;
  await page.reload();
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Ada Edited');
  const ask = page.getByRole('dialog', { name: 'Discard 1 pending change?' });
  await expect(ask).toHaveCount(0);

  // The change is of a row's place: on the rows of another filter it would show on another customer.
  await page.getByRole('button', { name: 'Narrow to Zagreb' }).click();
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Ada Edited');
  await tabBox(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await ask.getByRole('button', { name: 'Discard' }).click();
  await expect(cell(page, 'customers', 0, 1)).toHaveText('Boris Novak');
});

test("a Console's SQL is back after a reload, and it runs", async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'Sample shop').click();
  await explorer(page).getByRole('button', { name: 'Open query console' }).click();
  const sql = tabBox(page).getByRole('textbox', { name: 'SQL' });
  await sql.click();
  await page.keyboard.type('SELECT name FROM products WHERE id = 2');
  await page.waitForTimeout(600);
  await page.reload();
  await expect(tabBox(page).getByRole('textbox', { name: 'SQL' })).toHaveText('SELECT name FROM products WHERE id = 2');
  await tabBox(page).getByRole('button', { name: 'Run' }).click();
  await expect(tabBox(page).getByRole('table', { name: 'Result' })).toContainText('Fountain pen');
});

test("Ask agent hands the host what is looked at, and Modify table opens from the Explorer", async ({
  page,
  host,
}) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'orders').dblclick();
  await tabBox(page).getByRole('textbox', { name: 'WHERE' }).fill("status = 'paid'");
  await tabBox(page).getByRole('textbox', { name: 'WHERE' }).press('Enter');
  await tabBox(page).getByRole('button', { name: 'Ask agent' }).click();
  await expect(heard(page)).toContainText(
    `ask Table main.orders on the database connection "Sample shop" (sqlite), filtered by WHERE status = 'paid'`,
  );

  await node(page, 'orders').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Modify table…' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit columns of orders' })).toBeVisible();
});

test("the context menu paints a Connection with its color", async ({ page, host }) => {
  await open(page, host.url, host);
  await node(page, 'Shop A').click({ button: 'right' });
  await page.getByRole('menu', { name: 'Actions of Shop A' }).getByRole('menuitemradio', { name: 'red' }).click();
  await expect(node(page, 'Shop A')).toHaveAttribute('data-color', 'red');
  const res = await page.request.get(host.api + API_PATHS.connections, { headers: { [TOKEN_HEADER]: host.token } });
  const list = (await res.json()) as { projects: { connections: { name: string; color?: string }[] }[] };
  expect(list.projects.flatMap(({ connections }) => connections).find(({ name }) => name === 'Shop A')?.color).toBe('red');
});

test('a Console with a transaction open reports it, and asks before the host closes it', async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'Sample shop').click();
  await explorer(page).getByRole('button', { name: 'Open query console' }).click();
  await tabBox(page).getByRole('button', { name: 'Manual' }).click();
  await tabBox(page).getByRole('textbox', { name: 'SQL' }).click();
  await page.keyboard.type("UPDATE products SET name = 'Pencil' WHERE id = 4");
  await tabBox(page).getByRole('button', { name: 'Run' }).click();
  await expect(tabBox(page).getByRole('status', { name: 'Transaction' })).toHaveText('Transaction open');
  await expect(heard(page)).toContainText('unsaved console');

  await page.getByRole('button', { name: 'Close console' }).click();
  await page.getByRole('dialog', { name: /^Close / }).getByRole('button', { name: 'Keep open' }).click();
  await expect(heard(page)).toContainText('kept console');
  await page.getByRole('button', { name: 'Close console' }).click();
  await page.getByRole('dialog', { name: /^Close / }).getByRole('button', { name: 'Roll back and close' }).click();
  await expect(heard(page)).toContainText('closed console');
});

test('a Console with SQL not saved as a query asks before the host closes it; once saved, it closes', async ({ page, host }) => {
  await open(page, host.url, host);
  await connectSample(page);
  await node(page, 'Sample shop').click();
  await explorer(page).getByRole('button', { name: 'Open query console' }).click();
  await tabBox(page).getByRole('textbox', { name: 'SQL' }).click();
  await page.keyboard.type('SELECT name FROM products');
  await expect(heard(page)).toContainText('unsaved console');

  await page.getByRole('button', { name: 'Close console' }).click();
  const ask = page.getByRole('dialog', { name: /^Close / });
  await expect(ask).toContainText('Its SQL is not saved as a query.');
  await ask.getByRole('button', { name: 'Keep open' }).click();
  await expect(heard(page)).toContainText('kept console');

  await tabBox(page).getByRole('button', { name: 'Save…' }).click();
  const save = page.getByRole('dialog', { name: 'Save query' });
  await save.getByLabel('Name').fill('names');
  await save.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(heard(page)).toContainText('saved console');
  await page.getByRole('button', { name: 'Close console' }).click();
  await expect(heard(page)).toContainText('closed console');
});

test("shows ssh's PIN prompt when the Explorer connects through the system ssh", async ({ page, host, request }, testInfo) => {
  mkdirSync(testInfo.outputDir, { recursive: true });
  fakeSsh(testInfo.outputDir);
  const headers = { [TOKEN_HEADER]: host.token };
  const data = { name: 'Over ssh', engine: 'postgresql', host: 'db', port: 5432, user: 'app', sshHost: 'bastion', sshAuth: 'system' };
  expect((await request.post(host.api + API_PATHS.connections, { headers, data })).ok()).toBe(true);
  await open(page, host.url, host);
  // The handler runs in this process, so it finds the stubbed `ssh` first, as the user's terminal would a real one.
  const path = process.env.PATH;
  process.env.PATH = `${testInfo.outputDir}:${path}`;
  try {
    await explorer(page).getByRole('button', { name: 'Connect Over ssh', exact: true }).click();
    const password = page.getByRole('dialog', { name: 'Password for app@db' });
    await password.getByLabel('Password').fill('secret');
    await password.getByRole('button', { name: 'Connect' }).click();
    const pin = page.getByRole('dialog', { name: 'Enter PIN for ED25519-SK key' });
    await expect(pin).toContainText('never stored');
    await pin.getByRole('button', { name: 'Cancel' }).click();
    await expect(pin).toHaveCount(0);
  } finally {
    process.env.PATH = path;
  }
});

test("a Console's picked database is back after a reload", async ({ page, host }) => {
  const databases = await createWorkerDatabases(test.info().workerIndex);
  const other = `${databases.name}_other`;
  const headers = { [TOKEN_HEADER]: host.token };
  await databases.query('postgresql', `CREATE DATABASE ${other}`);
  try {
    const { host: at, port, user, database, password } = databases.postgresql;
    const data = { name: 'Server', engine: 'postgresql', host: at, port, user, database };
    expect((await page.request.post(host.api + API_PATHS.connections, { headers, data })).ok()).toBe(true);
    await open(page, host.url, host);
    await node(page, 'Server').click();
    await explorer(page).getByRole('button', { name: 'Open query console' }).click();
    await tabBox(page).getByRole('button', { name: /^Database/ }).click();
    const dialog = page.getByRole('dialog', { name: /^Password for / });
    await dialog.getByLabel('Password').fill(password);
    await dialog.getByRole('button', { name: 'Connect' }).click();
    const kept = page.waitForResponse((response) => response.url().includes(API_PATHS.tabStates) && response.request().method() === 'PUT');
    await page.getByRole('menuitemradio', { name: other, exact: true }).click();
    await kept;
    await page.reload();
    await expect(tabBox(page).getByRole('button', { name: `Database ${other}` })).toBeVisible();
  } finally {
    await databases.query('postgresql', `DROP DATABASE ${other}`);
    await databases.drop();
  }
});

test("a host that mounts SshPrompt shows ssh's PIN prompt there, never in a part", async ({ page, host, request }, testInfo) => {
  mkdirSync(testInfo.outputDir, { recursive: true });
  fakeSsh(testInfo.outputDir);
  const headers = { [TOKEN_HEADER]: host.token };
  const data = { name: 'Over host ssh', engine: 'postgresql', host: 'db', port: 5432, user: 'app', sshHost: 'bastion', sshAuth: 'system' };
  expect((await request.post(host.api + API_PATHS.connections, { headers, data })).ok()).toBe(true);
  await open(page, host.url, host, '&prompt=host');
  const path = process.env.PATH;
  process.env.PATH = `${testInfo.outputDir}:${path}`;
  try {
    await explorer(page).getByRole('button', { name: 'Connect Over host ssh', exact: true }).click();
    const password = page.getByRole('dialog', { name: 'Password for app@db' });
    await password.getByLabel('Password').fill('secret');
    await password.getByRole('button', { name: 'Connect' }).click();
    const pin = page.getByRole('dialog', { name: 'Enter PIN for ED25519-SK key' });
    await expect(pin).toHaveCount(1);
    await expect(page.locator('#prompt').getByRole('dialog', { name: 'Enter PIN for ED25519-SK key' })).toHaveCount(1);
    await expect(explorer(page).getByRole('dialog', { name: 'Enter PIN for ED25519-SK key' })).toHaveCount(0);
    await pin.getByRole('button', { name: 'Cancel' }).click();
    await expect(pin).toHaveCount(0);
  } finally {
    process.env.PATH = path;
  }
});
