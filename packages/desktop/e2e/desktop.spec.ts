import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { API_PATHS } from '@agentable/shared';
import { _electron, test as base, expect, type ElectronApplication, type Page } from '@playwright/test';

const require = createRequire(import.meta.url);
const packageDir = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(packageDir, '../../package.json'), 'utf8'));

/** The packaged app's executable, to run this suite against what ships rather than against the sources. */
const packaged = process.env.AGENTABLE_APP && resolve(packageDir, process.env.AGENTABLE_APP);

/** How to start the app so that everything it writes lands next to `homeDir`, a temp folder. */
const launch = (homeDir: string) => ({
  executablePath: packaged || (require('electron') as string),
  // The profile does not follow HOME everywhere (macOS), so it gets a temp folder of its own.
  args: [...(packaged ? [] : [packageDir]), `--user-data-dir=${join(homeDir, '../profile')}`],
  env: { ...(process.env as Record<string, string>), HOME: homeDir },
});

const test = base.extend<{ homeDir: string; desktop: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  homeDir: async ({}, use) => {
    const root = mkdtempSync(join(tmpdir(), 'agentable-desktop-e2e-'));
    const home = join(root, 'home');
    mkdirSync(home);
    await use(home);
    rmSync(root, { recursive: true, force: true });
  },
  desktop: async ({ homeDir }, use) => {
    // Playwright passes --no-sandbox unless asked not to; the app is tested as users run it.
    const desktop = await _electron.launch({ ...launch(homeDir), chromiumSandbox: true });
    await use(desktop);
    await desktop.close();
  },
  page: async ({ desktop }, use) => {
    const page = await desktop.firstWindow();
    await expect(page.getByText(`Agentable ${version}`)).toBeVisible();
    await use(page);
  },
});

test('opens one window whose page got the token and an answer from the server', async ({ desktop, page, homeDir }) => {
  expect(desktop.windows()).toHaveLength(1);
  const url = new URL(page.url());
  expect(url.hostname).toBe('127.0.0.1');
  // The page takes the token out of its URL, so it is not left there to be read or copied.
  expect(url.search).toBe('');
  expect(await page.evaluate(() => sessionStorage.getItem('agentable-token')?.length)).toBeGreaterThanOrEqual(32);
  expect(await page.evaluate(async (path) => (await fetch(path)).status, API_PATHS.info)).toBe(401);
  expect(existsSync(join(homeDir, '.agentable'))).toBe(true);
});

test('keeps Node out of the page', async ({ desktop, page }) => {
  expect(await page.evaluate(() => [typeof require, typeof process, typeof module])).toEqual(
    Array(3).fill('undefined'),
  );
  const preferences = await desktop.evaluate(({ BrowserWindow }) => {
    // Not in Electron's types, but the only way to read what a window really got.
    const contents = BrowserWindow.getAllWindows()[0]!.webContents as unknown as {
      getLastWebPreferences(): Record<string, unknown>;
    };
    return contents.getLastWebPreferences();
  });
  expect(preferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true });
});

// What a database holds is shown in this page: it must not become code, or reach beyond the app.
test('runs no inline script and calls nothing but its own server', async ({ page }) => {
  const outcome = await page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'document.body.dataset.injected = "yes"';
    document.body.append(script);
    const refused: string[] = [];
    document.addEventListener('securitypolicyviolation', (event) => refused.push(event.effectiveDirective));
    // Another Origin on this machine: refused by the policy whether or not anything listens there.
    await fetch('http://127.0.0.1:1/', { mode: 'no-cors' }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { injected: document.body.dataset.injected ?? 'no', refused };
  });
  expect(outcome).toEqual({ injected: 'no', refused: ['script-src-elem', 'connect-src'] });
});

test("the policy blocks nothing of the app's own", async ({ page }) => {
  const complaints: string[] = [];
  page.on('console', (message) => message.text().includes('Content Security Policy') && complaints.push(message.text()));
  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark' }).click();
  // The editor brings styles of its own, which the policy would refuse as a `<style>` element or attribute.
  await page.evaluate(
    (path) =>
      fetch(path, { method: 'POST', headers: { 'x-agentable-token': sessionStorage.getItem('agentable-token')! } }),
    API_PATHS.sample,
  );
  await page.getByRole('button', { name: /^Back/ }).click();
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  await page.getByRole('button', { name: 'New console', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'SQL' });
  await editor.fill('SELECT 1 AS one');
  await editor.press('ControlOrMeta+Enter');
  await expect(page.getByRole('table', { name: 'Result' })).toContainText('one');
  await expect(editor).toHaveCSS('white-space', 'pre');
  expect(await editor.evaluate((element) => getComputedStyle(element).fontFamily)).toContain('JetBrains Mono');
  await page.evaluate(() => Promise.all([...document.fonts].map((font) => font.load())));
  expect(complaints).toEqual([]);
  // Typing over highlighted text, as a user does: left to itself, Chromium would try an inline style.
  await editor.press('ControlOrMeta+a');
  await editor.pressSequentially('SEL');
  // The completion popup, and the formatter, bring nothing the policy refuses either.
  await expect(page.getByRole('listbox')).toBeVisible();
  await editor.press('Escape');
  await editor.press('ControlOrMeta+a');
  await editor.pressSequentially('select 2 as two');
  await page.getByRole('button', { name: 'Format' }).click();
  await expect(editor.locator('.cm-line')).toHaveText(['select', '  2 as two']);
  expect(complaints).toEqual([]);
  // SQLite runs in a process of its own, here Electron's, and reads a result page by page.
  await editor.press('ControlOrMeta+a');
  await editor.fill('WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 600) SELECT n FROM c');
  await editor.press('ControlOrMeta+Enter');
  await page.getByRole('button', { name: 'Load more rows' }).click();
  await expect(page.getByRole('status', { name: 'Run status' })).toHaveText(/^600 rows · /);
  expect(complaints).toEqual([]);
});

test("grants the clipboard to the app's own page, and nothing else", async ({ desktop, page }) => {
  const states = await page.evaluate(async () => {
    const stateOf = async (name: string) => (await navigator.permissions.query({ name: name as PermissionName })).state;
    return {
      read: await stateOf('clipboard-read'),
      write: await stateOf('clipboard-write'),
      asked: await Notification.requestPermission(),
      location: await stateOf('geolocation'),
      // Asked of the permission, not of the device: a CI machine has no camera.
      camera: await stateOf('camera'),
    };
  });
  expect(states).toEqual({ read: 'granted', write: 'granted', asked: 'denied', location: 'denied', camera: 'denied' });

  // Another Origin in the same session gets none of it.
  const elsewhere = createServer((_req, res) => res.end('elsewhere'));
  elsewhere.listen(0, '127.0.0.1');
  await once(elsewhere, 'listening');
  const there = await desktop.evaluate(async ({ BrowserWindow }, url) => {
    const window = new BrowserWindow({ show: false });
    await window.loadURL(url);
    const state = (name: string) => window.webContents.executeJavaScript(`navigator.permissions.query({ name: '${name}' }).then(({ state }) => state)`);
    const states = [await state('clipboard-read'), await state('clipboard-write')];
    window.destroy();
    return states;
  }, `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/`);
  elsewhere.close();
  expect(there).toEqual(['denied', 'denied']);
});

// One test: side by side, two would fight over the computer's clipboard.
test('copies a cell from its menu, and pastes it into another', async ({ desktop, page }) => {
  await page.evaluate(
    (path) =>
      fetch(path, { method: 'POST', headers: { 'x-agentable-token': sessionStorage.getItem('agentable-token')! } }),
    API_PATHS.sample,
  );
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  await page.getByRole('button', { name: 'New console', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'SQL' });
  await editor.fill("SELECT 'copied from the menu' AS text");
  await editor.press('ControlOrMeta+Enter');
  // The clipboard is the computer's own: its text is put back.
  const before = await desktop.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await page.getByRole('table', { name: 'Result' }).getByText('copied from the menu').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy' }).click();
    await expect.poll(() => desktop.evaluate(({ clipboard }) => clipboard.readText())).toBe('copied from the menu');

    await page.getByRole('button', { name: 'Connect Sample shop', exact: true }).click();
    await page.getByRole('treeitem', { name: 'customers', exact: true }).dblclick();
    await expect(page.getByRole('toolbar', { name: 'Edit rows' })).toBeVisible();
    const customers = page.getByRole('table', { name: 'Rows of customers' });
    await customers.getByText('Lisbon').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Paste' }).click();
    await expect(customers.locator('td[data-changed]')).toHaveText('copied from the menu');
  } finally {
    await desktop.evaluate(({ clipboard }, text) => clipboard.writeText(text), before);
  }
});

// The AppImage's launcher adds --no-sandbox where it finds no user namespaces.
test('runs with the sandbox on', async ({ desktop }) => {
  expect(await desktop.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox'))).toBe(false);
});

test('refuses to navigate away from the app or to open another window', async ({ desktop, page }) => {
  let requests = 0;
  const elsewhere = createServer((_req, res) => {
    requests++;
    res.end('elsewhere');
  });
  elsewhere.listen(0, '127.0.0.1');
  await once(elsewhere, 'listening');
  const away = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/`;
  const here = page.url();

  await page.evaluate((to) => void window.open(to), away);
  await page.evaluate((to) => void setTimeout(() => location.assign(to)), away);
  // Nothing happens when it is refused, so there is only time to give it.
  await page.waitForTimeout(1000);

  expect(requests).toBe(0);
  expect(page.url()).toBe(here);
  expect(desktop.windows()).toHaveLength(1);
  elsewhere.close();

  // Its own pages are not "away".
  await page.reload();
  await expect(page.getByText(`Agentable ${version}`)).toBeVisible();
});

test('a second launch with the same profile quits and leaves the first as it was', async ({
  desktop,
  page,
  homeDir,
}) => {
  const { executablePath, args, env } = launch(homeDir);
  // Resolves on exit code 0. A second app that stays up is killed at the timeout and rejects; SIGKILL, because
  // Electron answers SIGTERM by quitting with 0.
  await promisify(execFile)(executablePath, args, { env, timeout: 20_000, killSignal: 'SIGKILL' });
  expect(desktop.windows()).toHaveLength(1);
  await expect(page.getByText(`Agentable ${version}`)).toBeVisible();
});

test('the packaged app carries its license and those of its fonts', async ({ desktop }) => {
  test.skip(!packaged, 'needs a packaged app (AGENTABLE_APP)');
  const resources = await desktop.evaluate(() => process.resourcesPath);
  expect(readFileSync(join(resources, 'LICENSE'), 'utf8')).toMatch(/Apache License\s+Version 2\.0/);
  for (const font of ['barlow', 'barlow-condensed', 'jetbrains-mono']) {
    expect(readFileSync(join(resources, `licenses/${font}-OFL.txt`), 'utf8')).toContain('SIL OPEN FONT LICENSE');
  }
});

test('node:sqlite works inside the shipped Electron', async ({ desktop, homeDir }) => {
  const result = await desktop.evaluate(({ app }, file) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const write = new DatabaseSync(file);
    write.exec('CREATE TABLE t (name TEXT)');
    write.prepare('INSERT INTO t VALUES (?)').run('kept');
    write.close();
    const read = new DatabaseSync(file);
    const row = read.prepare('SELECT name FROM t').get();
    read.close();
    return { electron: process.versions.electron, isPackaged: app.isPackaged, name: row?.name };
  }, join(homeDir, 'proof.sqlite'));

  expect(result).toEqual({
    electron: require('electron/package.json').version,
    isPackaged: Boolean(packaged),
    name: 'kept',
  });
});

// Native, so not part of the bundle. Loaded only: nothing here may reach the user's keychain.
test('the keyring library loads from where the main process looks for it', async ({ desktop }) => {
  const loaded = await desktop.evaluate(({ app }) => {
    const { createRequire } = process.getBuiltinModule('node:module');
    const { join } = process.getBuiltinModule('node:path');
    const library = createRequire(join(app.getAppPath(), 'dist/main.cjs'))('@napi-rs/keyring');
    return typeof library.AsyncEntry;
  });
  expect(loaded).toBe('function');
});

// The main process is one bundled file: the SQLite Driver's child process has to start from inside it.
test('tests a SQLite connection in a child process', async ({ page, homeDir }) => {
  const file = join(homeDir, 'probe.sqlite');
  new DatabaseSync(file).exec('CREATE TABLE t (id INTEGER)');

  await page.getByRole('button', { name: 'New connection' }).click();
  await page.getByRole('button', { name: /^SQLite/ }).click();
  await page.getByRole('textbox', { name: 'File' }).fill(file);
  await page.getByRole('button', { name: 'Test connection' }).click();

  await expect(page.getByRole('complementary', { name: 'Connection test' }).getByRole('status')).toHaveText(
    'The connection works.',
  );
});

test('opens the sample database, made in the data folder, and tests it', async ({ page, homeDir }) => {
  await page.getByRole('button', { name: /^Try the sample database/ }).click();
  await page.getByRole('button', { name: 'Test connection' }).click();

  await expect(page.getByRole('complementary', { name: 'Connection test' }).getByRole('status')).toHaveText(
    'The connection works.',
  );
  expect(existsSync(join(homeDir, '.agentable', 'sample-shop.sqlite'))).toBe(true);
});

test("fills a certificate path from the system's file picker", async ({ desktop, page, homeDir }) => {
  const file = join(homeDir, 'ca.pem');
  // The dialog itself is the system's and cannot be driven: it answers what a user who chose the file would.
  await desktop.evaluate(({ dialog }, chosen) => {
    let asked = 0;
    // The first time the user gives up.
    dialog.showOpenDialog = async () => ({ canceled: asked++ === 0, filePaths: asked === 1 ? [] : [chosen] });
  }, file);

  await page.getByRole('button', { name: 'New connection' }).click();
  await page.getByRole('button', { name: /^PostgreSQL/ }).click();
  const input = page.getByRole('textbox', { name: 'CA certificate' });
  await input.fill('typed.pem');
  const browse = page.getByRole('button', { name: 'Browse for CA certificate' });
  await browse.click();
  await expect(input).toHaveValue('typed.pem');
  await browse.click();
  await expect(input).toHaveValue(file);
});

test("opens a Project chosen in the system's folder picker", async ({ desktop, page, homeDir }) => {
  const project = join(homeDir, 'shop');
  mkdirSync(project);
  await desktop.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async (...args: unknown[]) => {
      // Only a folder is asked for.
      const { properties } = args.at(-1) as { properties: string[] };
      return { canceled: !properties.includes('openDirectory'), filePaths: [chosen] };
    };
  }, project);

  await page.getByRole('button', { name: 'Open project folder…' }).click();
  await expect(page.getByRole('list', { name: 'Projects' }).getByRole('listitem')).toContainText('shop');
  await expect(page.getByRole('heading', { name: 'shop' })).toBeVisible();
});

// A new launch is another port, so another Origin: nothing the page itself stored would be found.
test('has the open Console tabs and their text back after a restart', async ({ desktop, page, homeDir }) => {
  await page.evaluate(
    (path) =>
      fetch(path, { method: 'POST', headers: { 'x-agentable-token': sessionStorage.getItem('agentable-token')! } }),
    API_PATHS.sample,
  );
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  await page.getByRole('button', { name: 'New console', exact: true }).click();
  await page.getByRole('textbox', { name: 'SQL' }).fill('SELECT 1 AS kept');
  // Closed at once, as a user may: what was just typed must not be lost.
  const exited = once(desktop.process(), 'exit');
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await exited;

  const again = await _electron.launch({ ...launch(homeDir), chromiumSandbox: true });
  try {
    const window = await again.firstWindow();
    await window.getByRole('button', { name: 'Workbench', exact: true }).click();
    await expect(window.getByRole('tablist', { name: 'Open editors' }).getByRole('tab')).toHaveCount(1);
    await expect(window.getByRole('textbox', { name: 'SQL' })).toHaveText('SELECT 1 AS kept');
    await expect(window.getByRole('table', { name: 'Result' })).toBeHidden();
  } finally {
    await again.close();
  }
});

test('asks before it quits with an open transaction', async ({ desktop, page }) => {
  await page.evaluate(
    (path) =>
      fetch(path, { method: 'POST', headers: { 'x-agentable-token': sessionStorage.getItem('agentable-token')! } }),
    API_PATHS.sample,
  );
  await page.getByRole('button', { name: 'Workbench', exact: true }).click();
  await page.getByRole('button', { name: 'New console', exact: true }).click();
  await page.getByRole('textbox', { name: 'SQL' }).fill('BEGIN');
  await page.getByRole('textbox', { name: 'SQL' }).press('ControlOrMeta+Enter');
  await expect(page.getByRole('status', { name: 'Transaction' })).toHaveText('Transaction open');
  // The question is the system's and cannot be driven: it answers what the user would, first to stay.
  await desktop.evaluate(({ dialog }) => {
    const asked: string[] = [];
    Object.assign(globalThis, { asked });
    dialog.showMessageBoxSync = (...args: unknown[]) => {
      asked.push((args.at(-1) as { message: string }).message);
      return asked.length === 1 ? 1 : 0;
    };
  });
  const asked = () => desktop.evaluate(() => (globalThis as unknown as { asked: string[] }).asked);

  await desktop.evaluate(({ app }) => app.quit());
  await expect.poll(asked).toEqual(['A transaction is open']);
  await expect(page.getByRole('status', { name: 'Transaction' })).toHaveText('Transaction open');

  const exited = once(desktop.process(), 'exit');
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  expect((await exited)[0]).toBe(0);
});

test('closing the window quits the app and stops the server', async ({ desktop, page }) => {
  const { origin } = new URL(page.url());
  const child = desktop.process();
  const exited = once(child, 'exit');

  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());

  expect((await exited)[0]).toBe(0);
  await expect(fetch(origin)).rejects.toThrow();
});
