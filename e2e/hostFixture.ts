/** A stand-in for a host program: the pages in packages/app/host, served with the handler under `/agentable`. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler, launchToken, memorySecrets } from '@agentable/server';
import { test as base } from '@playwright/test';
import { build, preview } from 'vite';

const repo = fileURLToPath(new URL('..', import.meta.url));
export const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));

interface Host {
  /** The host's page; `localhost` is an Origin the handler was told about, not its default. */
  url: string;
  dataDir: string;
  /** The handler's token, for requests of a test's own. */
  token: string;
  /** Where the handler is, for those requests. */
  api: string;
  /** A folder the test may make Projects in. */
  root: string;
}

/** One per worker: the host page in packages/app/host, served with the handler under `/agentable`. */
export const test = base.extend<object, { host: Host }>({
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
        build: {
          outDir: join(root, 'page'),
          emptyOutDir: true,
          rolldownOptions: { input: ['index.html', 'parts.html'].map((page) => join(repo, 'packages/app/host', page)) },
        },
      };
      await build(vite);

      // The port is known only once something listens, and the handler needs the Origin up front.
      const mounted: { handler?: ReturnType<typeof createHandler> } = {};
      const token = launchToken();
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
        store: { id: 'host', label: 'A host', projectFolder: '.host/modules/database' },
        secrets: memorySecrets(),
        origin,
      }));

      await use({ url: `${origin}/?token=${token}`, dataDir, token, api: `${origin}/agentable`, root });

      await web.close();
      await handler.close();
      rmSync(root, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});
