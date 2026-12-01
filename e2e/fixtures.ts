import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler, launchToken, memorySecrets } from '@agentable/server';
import { AGENTABLE_STORE, TOKEN_QUERY_PARAM } from '@agentable/shared';
import { test as base } from '@playwright/test';
import { preview } from 'vite';
import { createWorkerDatabases, type WorkerDatabases } from '../test/engines.ts';

export { expect } from '@playwright/test';

export interface TestServer {
  /** The page, with this server's token. */
  url: string;
  origin: string;
  token: string;
  dataDir: string;
  homeDir: string;
}

const appRoot = fileURLToPath(new URL('../packages/app', import.meta.url));

export const test = base.extend<{ noOpenTabs: void }, { server: TestServer; databases: WorkerDatabases }>({
  /** The Console tabs a test left open would be there again in the next one of its worker. */
  noOpenTabs: [
    async ({ server }, use) => {
      rmSync(join(server.dataDir, 'consoles.json'), { force: true });
      await use();
    },
    { auto: true },
  ],

  /** One per worker: a database of its own on every Engine. Needs the test engines (`pnpm engines:up`). */
  databases: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, workerInfo) => {
      const databases = await createWorkerDatabases(workerInfo.workerIndex);
      await use(databases);
      await databases.drop();
    },
    { scope: 'worker' },
  ],

  /** One per worker: the built app and the Embedding API on a free port, with folders and secrets of its own. */
  server: [
    // Playwright reads the fixtures a fixture needs from this pattern, even when there are none.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      if (!existsSync(join(appRoot, 'dist/index.html'))) throw new Error('The app is not built: run `pnpm test:e2e`.');
      const root = mkdtempSync(join(tmpdir(), 'agentable-e2e-'));
      const dataDir = join(root, 'data');
      const homeDir = join(root, 'home');
      mkdirSync(dataDir);
      mkdirSync(homeDir);
      const token = launchToken();
      const handler = createHandler({
        token,
        dataDir,
        homeDir,
        store: AGENTABLE_STORE,
        secrets: memorySecrets(),
        // Another Store's, for the Cross-check: never the user's own keychain.
        keychain: () => memorySecrets(),
      });
      const web = await preview({
        root: appRoot,
        preview: { host: '127.0.0.1', port: 0, open: false },
        plugins: [{ name: 'agentable-api', configurePreviewServer: (s) => void s.middlewares.use(handler) }],
      });
      const origin = `http://127.0.0.1:${(web.httpServer.address() as AddressInfo).port}`;

      await use({ url: `${origin}/?${TOKEN_QUERY_PARAM}=${token}`, origin, token, dataDir, homeDir });

      await web.close();
      await handler.close();
      rmSync(root, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});
