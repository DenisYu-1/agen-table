import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import {
  API_PATHS,
  THEMES,
  TOKEN_HEADER,
  type AppInfo,
  type ConnectionList,
  type Settings,
  type TestConnectionResult,
} from '@agentable/shared';
import Fastify from 'fastify';
import product from '../../../package.json' with { type: 'json' };
import { connectionsFile, inputOf } from './connections.ts';
import type { SecretStore } from './secrets.ts';
import { httpError } from './jsonFile.ts';
import { settingsFile } from './settings.ts';
import { testConnection } from './testConnection.ts';

export { memorySecrets, type SecretStore } from './secrets.ts';

/** A new random `token` for `createHandler`; whoever starts the server makes one for each launch. */
export const launchToken = (): string => randomBytes(32).toString('base64url');

export interface HandlerOptions {
  token: string;
  /** Where this install keeps its own files. No default: the library never picks a folder. */
  dataDir: string;
  /** The home folder holding `.agentable/stores.json`. No default either. */
  homeDir: string;
  /** Who this install is among the Stores on this machine. */
  store: StoreIdentity;
  /** Where passwords are kept. The OS keychain becomes the default with the connections spec. */
  secrets?: SecretStore;
  /**
   * The Origin of the page that calls the API, as a browser sends it (`https://host.example`). It replaces
   * the default, this server's own `http://127.0.0.1:<port>`. CORS, for a page on another Origin than
   * the API, is the host's job.
   */
  origin?: string;
}

export interface StoreIdentity {
  id: string;
  /** What the user is shown. */
  label: string;
  /** The folder name this install uses inside a Project, such as `.agentable`. */
  projectFolder: string;
}

/**
 * A `(req, res, next)` handler for `/api/` paths. Mounted under a prefix, the prefix must already be
 * stripped from `req.url`, as Express's `app.use` does.
 */
export interface Handler {
  (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void): void;
  close(): Promise<void>;
}

const API_PREFIX = '/api/';

/** An Origin written any other way than a browser writes it would refuse every request. */
const isOrigin = (value: string) => URL.canParse(value) && new URL(value).origin === value;

export function createHandler({ token, dataDir, homeDir, store, origin: allowed }: HandlerOptions): Handler {
  const required = {
    token,
    dataDir,
    homeDir,
    store,
    'store.id': store?.id,
    'store.label': store?.label,
    'store.projectFolder': store?.projectFolder,
  };
  for (const [name, value] of Object.entries(required)) {
    if (!value) throw new Error(`createHandler needs a ${name}`);
  }
  if (/[/\\]|^\.\.?$/.test(store.projectFolder)) {
    throw new Error('createHandler needs store.projectFolder to be one folder name');
  }
  if (allowed !== undefined && !isOrigin(allowed)) {
    throw new Error(`createHandler needs an origin such as https://host.example, not ${JSON.stringify(allowed)}`);
  }
  const expected = Buffer.from(token);

  const app = Fastify();
  app.addHook('onRequest', async (req, reply) => {
    const given = Buffer.from(String(req.headers[TOKEN_HEADER] ?? ''));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    // One Origin is allowed: the host's, or else that of a page this server serves, taken from the socket,
    // not from Host, which a rebound DNS name controls. A same-origin GET carries no Origin at all.
    const { origin } = req.headers;
    if (origin !== undefined && origin !== (allowed ?? `http://127.0.0.1:${req.socket.localPort}`)) {
      return reply.code(403).send({ error: 'forbidden origin' });
    }
  });
  app.get(API_PATHS.info, async (): Promise<AppInfo> => ({ name: 'Agentable', version: product.version }));
  const settings = settingsFile(dataDir);
  app.get(API_PATHS.settings, async () => settings.read());
  app.put<{ Body: Settings }>(
    API_PATHS.settings,
    { schema: { body: { type: 'object', required: ['theme'], properties: { theme: { enum: THEMES } } } } },
    async (req) => settings.save({ theme: req.body.theme }),
  );
  const personal = connectionsFile(join(dataDir, 'connections.json'));
  // The body is checked by the file's own schema, which the files read from disk go through as well.
  const withBody = { schema: { body: { type: 'object' } } };
  const one = `${API_PATHS.connections}/:id`;
  type One = { Params: { id: string } };
  app.get(API_PATHS.connections, async (): Promise<ConnectionList> => ({ connections: personal.list() }));
  app.post(API_PATHS.connections, withBody, async (req) => personal.create(req.body));
  app.put<One>(one, withBody, async (req) => personal.update(req.params.id, req.body));
  app.delete<One>(one, async (req) => {
    personal.remove(req.params.id);
    return {};
  });
  app.post<One>(`${one}/duplicate`, async (req) => personal.duplicate(req.params.id));
  // Fastify has no logger here, and must not get one that records bodies: this one carries a password.
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.testConnection,
    withBody,
    async (req): Promise<TestConnectionResult> => {
      const { connection, password } = req.body;
      if (password !== undefined && typeof password !== 'string') throw httpError(400, 'password must be text');
      let target;
      try {
        // A test needs no name.
        target = inputOf({ ...(connection as object), name: 'Test' });
      } catch (error) {
        throw httpError(400, (error as Error).message);
      }
      return testConnection(target, password);
    },
  );
  const ready = app.ready();
  // A failure to start is answered request by request; before the first one it must not end the process.
  ready.then(undefined, () => {});

  const handle = (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void) => {
    if (!req.url?.startsWith(API_PREFIX)) {
      if (next) return next();
      res.writeHead(404).end();
      return;
    }
    void ready.then(
      () => app.routing(req, res),
      (error: unknown) => (next ? next(error) : void res.writeHead(500).end()),
    );
  };
  return Object.assign(handle, { close: async () => app.close() });
}
