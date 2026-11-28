import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHandler, launchToken, type HandlerOptions } from '@agentable/server';
import { TOKEN_QUERY_PARAM } from '@agentable/shared';
import sirv from 'sirv';

/**
 * What the page may load and call: its own files and server, nothing else. Database content is untrusted,
 * so even content that reached the DOM as markup must neither run nor send anything away.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  // The build inlines the smallest font files.
  "font-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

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
  const token = launchToken();
  const handler = createHandler({ token, ...options });
  // Lists the folder once, so only the files found in it can ever be served.
  const page = sirv(pageDir, {
    setHeaders: (res) => void res.setHeader('content-security-policy', CONTENT_SECURITY_POLICY),
  });
  const server = createServer((req, res) =>
    handler(req, res, (error) => (error ? void res.writeHead(500).end() : page(req, res))),
  );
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
