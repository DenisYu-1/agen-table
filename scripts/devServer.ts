import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { TOKEN_QUERY_PARAM } from '@agentable/shared';
import { createServer } from 'vite';
import { createHandler, type HandlerOptions } from '@agentable/server';

export interface DevServer {
  /** The page, with this launch's token. */
  url: string;
  address: AddressInfo;
  openBrowser(): void;
  close(): Promise<void>;
}

/** Vite serving the app, with the Embedding API mounted in front of it: one process, one Origin. */
export async function startDevServer(options: Omit<HandlerOptions, 'token'>): Promise<DevServer> {
  const token = randomBytes(32).toString('base64url');
  const page = `/?${TOKEN_QUERY_PARAM}=${token}`;
  const handler = createHandler({ token, ...options });
  const vite = await createServer({
    root: fileURLToPath(new URL('../packages/app', import.meta.url)),
    server: { host: '127.0.0.1', port: 0, open: false },
    plugins: [{ name: 'agentable-api', configureServer: (server) => void server.middlewares.use(handler) }],
  });
  await vite.listen();
  const address = vite.httpServer!.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}${page}`,
    address,
    openBrowser: () => {
      vite.config.server.open = page;
      vite.openBrowser();
    },
    close: async () => {
      await vite.close();
      await handler.close();
    },
  };
}
