import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { TOKEN_HEADER, TOKEN_QUERY_PARAM } from '@agentable/shared';
import { createServer } from 'vite';
import { createHandler, launchToken, type HandlerOptions } from '@agentable/server';
import { nativePicker, type Picker } from './nativePicker.ts';

/**
 * The pickers the Desktop app's preload offers, for a page in a browser: it cannot learn a file's path, so this
 * process, on the same machine, shows the dialog. Only the dev server does this, never the library.
 */
const BRIDGE = `
  const pick = (kind) => async () => {
    const token = sessionStorage.getItem('agentable-token');
    const res = await fetch('/dev/pick/' + kind, { method: 'POST', headers: { '${TOKEN_HEADER}': token } });
    if (!res.ok) throw new Error('the file dialog did not open');
    return (await res.json()).path;
  };
  window.agentableDesktop = { pickFile: pick('file'), pickFolder: pick('folder') };
`;

function pickRoute(pick: Picker, token: string) {
  const expected = Buffer.from(token);
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const kind = /^\/dev\/pick\/(file|folder)$/.exec(req.url ?? '')?.[1] as 'file' | 'folder' | undefined;
    if (!kind || req.method !== 'POST') return next();
    const given = Buffer.from(String(req.headers[TOKEN_HEADER] ?? ''));
    const ours = req.headers.origin === `http://127.0.0.1:${req.socket.localPort}`;
    if (!ours || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return void res.writeHead(403).end();
    }
    pick(kind).then(
      (path) => res.setHeader('content-type', 'application/json').end(JSON.stringify({ path })),
      (error) => {
        console.error(error);
        res.writeHead(500).end();
      },
    );
  };
}

export interface DevServer {
  /** The page, with this launch's token. */
  url: string;
  address: AddressInfo;
  openBrowser(): void;
  close(): Promise<void>;
}

/** Vite serving the app, with the Embedding API mounted in front of it: one process, one Origin. */
export async function startDevServer({
  pick = nativePicker(),
  ...options
}: Omit<HandlerOptions, 'token'> & { pick?: Picker }): Promise<DevServer> {
  const token = launchToken();
  const page = `/?${TOKEN_QUERY_PARAM}=${token}`;
  const handler = createHandler({ token, ...options });
  const vite = await createServer({
    root: fileURLToPath(new URL('../packages/app', import.meta.url)),
    server: { host: '127.0.0.1', port: 0, open: false },
    plugins: [
      {
        name: 'agentable-api',
        configureServer: (server) => {
          if (pick) server.middlewares.use(pickRoute(pick, token));
          server.middlewares.use(handler);
        },
        transformIndexHtml: () => (pick ? [{ tag: 'script', children: BRIDGE, injectTo: 'head' }] : []),
      },
    ],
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
