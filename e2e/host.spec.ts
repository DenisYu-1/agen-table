import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler, memorySecrets } from '@agentable/server';
import { API_PATHS } from '@agentable/shared';
import { test as base, expect, type Page } from '@playwright/test';
import { build, preview } from 'vite';

// The design's page backgrounds.
const LIGHT = 'rgb(242, 242, 243)';
const DARK = 'rgb(21, 23, 26)';

const repo = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));

interface Host {
  /** The host's page; `localhost` is an Origin the handler was told about, not its default. */
  url: string;
  dataDir: string;
}

/** One per worker: the host page in packages/app/host, served with the handler under `/agentable`. */
const test = base.extend<object, { host: Host }>({
  host: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      if (!existsSync(join(repo, 'dist/library/package/react.js'))) {
        throw new Error('The library is not built: run `pnpm test:e2e`.');
      }
      const root = mkdtempSync(join(tmpdir(), 'agentable-host-e2e-'));
      const dataDir = join(root, 'data');
      const vite = {
        root: join(repo, 'packages/app/host'),
        configFile: false as const,
        logLevel: 'error' as const,
        // The library's own imports are found from here, as from a host that installed it.
        resolve: { dedupe: ['react', 'react-dom', 'lucide-react'] },
        build: { outDir: join(root, 'page'), emptyOutDir: true },
      };
      await build(vite);

      // The port is known only once something listens, and the handler needs the Origin up front.
      const mounted: { handler?: ReturnType<typeof createHandler> } = {};
      const token = randomBytes(32).toString('base64url');
      const web = await preview({
        ...vite,
        preview: { host: '127.0.0.1', port: 0, open: false },
        plugins: [
          {
            name: 'agentable-api',
            // `use` strips the prefix from req.url, which is what the handler asks of its host.
            configurePreviewServer: (server) =>
              void server.middlewares.use('/agentable', (req, res, next) => mounted.handler!(req, res, next)),
          },
        ],
      });
      const origin = `http://localhost:${(web.httpServer.address() as AddressInfo).port}`;
      const handler = (mounted.handler = createHandler({
        token,
        dataDir,
        homeDir: root,
        store: { id: 'host', label: 'A host', projectFolder: '.host' },
        secrets: memorySecrets(),
        origin,
      }));

      await use({ url: `${origin}/?token=${token}`, dataDir });

      await web.close();
      await handler.close();
      rmSync(root, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});

const shell = (page: Page) => page.locator('.agentable');

async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByText(`Agentable ${version}`)).toBeVisible();
}

test("leaves the host's own elements as they were", async ({ page, host }) => {
  await open(page, host.url);
  const looks = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('html, body, body *:not(#root, #root *)')].map((element) => {
        const style = getComputedStyle(element);
        // Not ours: a registered variable has its default everywhere, and no host rule reads that name.
        const names = [...style].filter((name) => !name.startsWith('--agentable-'));
        return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
      }),
    );
  const styled = await looks();
  await page.evaluate(() => [...document.styleSheets].forEach((sheet) => (sheet.disabled = true)));
  await expect(shell(page)).not.toHaveCSS('display', 'flex'); // the stylesheet really is off
  expect(styled).toEqual(await looks());
});

test('keeps every rule, font family and registered variable to itself', async ({ page, host }) => {
  await open(page, host.url);
  const names = await page.evaluate(() => {
    const found = { selectors: [] as string[], families: [] as string[], variables: [] as string[] };
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSStyleRule) found.selectors.push(...rule.selectorText.split(/,\s*/));
        else if (rule instanceof CSSFontFaceRule) found.families.push(rule.style.getPropertyValue('font-family'));
        else if (rule instanceof CSSPropertyRule) found.variables.push(rule.name);
        else if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
        else if (!(rule instanceof CSSLayerStatementRule)) found.selectors.push(rule.cssText);
      }
    };
    for (const sheet of document.styleSheets) walk(sheet.cssRules);
    return found;
  });
  expect(names.selectors.length).toBeGreaterThan(50);
  expect(names.selectors.filter((selector) => !selector.startsWith('.agentable'))).toEqual([]);
  expect(names.families.length).toBeGreaterThan(5);
  expect(names.families.filter((family) => !/^"?Agentable /.test(family))).toEqual([]);
  expect(names.variables.filter((name) => !name.startsWith('--agentable-'))).toEqual([]);

  // Still drawn: utilities that lean on the renamed variables, and the app's own fonts.
  await expect(page.getByRole('complementary', { name: 'Groups' })).toHaveCSS('border-right-style', 'solid');
  await expect
    .poll(() => page.evaluate(() => document.fonts.check('600 28px "Agentable Barlow Condensed"')))
    .toBe(true);
});

test("fills the host's panel, however small", async ({ page, host }) => {
  await open(page, host.url);
  expect(await shell(page).boundingBox()).toMatchObject({ width: 600, height: 400 });
});

test("shows the host's theme and tells the host what the user picked", async ({ page, host }) => {
  const settings: string[] = [];
  page.on('request', (req) => req.url().includes(API_PATHS.settings) && settings.push(req.method()));
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page, host.url);
  await expect(shell(page)).toHaveCSS('background-color', DARK);

  await page.getByRole('button', { name: 'Toggle dark theme' }).click();
  await expect(shell(page)).toHaveCSS('background-color', LIGHT);
  await expect(page.locator('output')).toHaveText('light');
  expect(settings).toEqual([]);
});

test('saves its own theme through the prefix, from the Origin the handler was told about', async ({ page, host }) => {
  rmSync(join(host.dataDir, 'settings.json'), { force: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page, `${host.url}&ownTheme`);
  const saved = page.waitForResponse((res) => res.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Toggle dark theme' }).click();
  const response = await saved;
  expect(new URL(response.url()).pathname).toBe(`/agentable${API_PATHS.settings}`);
  expect(await response.request().headerValue('origin')).toBe(new URL(host.url).origin);
  expect(response.status()).toBe(200);
  expect(JSON.parse(readFileSync(join(host.dataDir, 'settings.json'), 'utf8')).theme).toBe('dark');
});
