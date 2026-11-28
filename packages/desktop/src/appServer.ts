import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHandler, type HandlerOptions } from '@agentable/server';
import { TOKEN_QUERY_PARAM } from '@agentable/shared';
import sirv from 'sirv';

export interface AppServer {
  /** The page, with this launch's token. */
  url: string;
  close(): Promise<void>;
}

/** The built page and the Embedding API on one Origin: 127.0.0.1, a free port, a token made for this launch. */
export async function startAppServer({
  pageDir,
  ...options
}: Omit<HandlerOptions, 'token'> & { pageDir: string }): Promise<AppServer> {
  const token = randomBytes(32).toString('base64url');
  const handler = createHandler({ token, ...options });
  // Lists the folder once, so only the files found in it can ever be served.
  const page = sirv(pageDir);
  const server = createServer((req, res) => handler(req, res, () => page(req, res)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/?${TOKEN_QUERY_PARAM}=${token}`,
    close: async () => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
      await handler.close();
    },
  };
}
