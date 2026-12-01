import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import {
  API_PATHS,
  LAYOUTS,
  THEMES,
  TOKEN_HEADER,
  type AppInfo,
  type Connection,
  type ConnectionList,
  type HomeChange,
  type PasswordOutcome,
  type ProjectConnections,
  type SavedConnection,
  type Settings,
  type TestConnectionResult,
} from '@agentable/shared';
import Fastify from 'fastify';
import product from '../../../package.json' with { type: 'json' };
import { connectionsFile, inputOf } from './connections.ts';
import { homeFile } from './home.ts';
import { passwordsIn } from './passwords.ts';
import { projectsIn } from './projects.ts';
import { keychainSecrets, type SecretStore } from './secrets.ts';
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
  /** Where passwords are kept. Left out, the OS keychain, under the service `agentable:<store.id>`. */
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

export function createHandler(options: HandlerOptions): Handler {
  const { token, dataDir, homeDir, store, secrets, origin: allowed } = options;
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
  const home = homeFile(dataDir, store.projectFolder);
  app.get(API_PATHS.home, async () => home.read());
  const text = { type: 'string' };
  const homeChange = {
    type: 'object',
    properties: {
      layout: { enum: LAYOUTS },
      connection: { type: 'object', required: ['id'], properties: { id: text, project: text } },
      pinned: { type: 'boolean' },
      tested: { const: true },
      serverVersion: text,
    },
  };
  app.put<{ Body: HomeChange }>(API_PATHS.home, { schema: { body: homeChange } }, async (req) =>
    home.change(req.body),
  );
  const personal = connectionsFile(join(dataDir, 'connections.json'));
  const projects = projectsIn(dataDir, homeDir, store.projectFolder);
  // The body is checked by the file's own schema, which the files read from disk go through as well.
  const withBody = { schema: { body: { type: 'object' } } };
  const one = `${API_PATHS.connections}/:id`;
  type One = { Params: { id: string }; Querystring: { project?: string } };
  /** The file a request means: a Project's, or with none named the Personal one. */
  const fileOf = (project: unknown) => (project === undefined ? personal : projects.file(project));
  /** What is wrong with one file is reported beside the rest, not instead of it. */
  const read = <T>(list: () => T[]): { found: T[]; problem?: string } => {
    try {
      return { found: list() };
    } catch (error) {
      return { found: [], problem: (error as Error).message };
    }
  };
  app.get(API_PATHS.connections, async (): Promise<ConnectionList> => {
    const mine = read(personal.list);
    const opened = read(projects.list);
    return {
      connections: mine.found,
      ...(mine.problem && { problem: mine.problem }),
      projects: opened.found.map((path): ProjectConnections => {
        const { found, problem } = read(() => projects.file(path).list());
        return { path, file: projects.fileOf(path), connections: found, ...(problem && { problem }) };
      }),
      ...(opened.problem && { projectsProblem: opened.problem }),
    };
  });
  const passwords = passwordsIn(secrets ?? keychainSecrets(`agentable:${store.id}`));
  const outcome = (problem: string | undefined): PasswordOutcome => (problem ? { passwordProblem: problem } : {});
  type Body = { Body: Record<string, unknown> };
  app.post<Body>(API_PATHS.projects, withBody, async (req) => ({ path: projects.open(req.body.path) }));
  app.delete<{ Querystring: { path?: string } }>(API_PATHS.projects, async (req) => {
    projects.close(req.query.path);
    return {};
  });
  /** The password a body carries, apart from the Connection: it never goes into a file. */
  const typed = ({ password }: Record<string, unknown>): string | undefined => {
    if (password !== undefined && typeof password !== 'string') throw httpError(400, 'password must be text');
    return password;
  };
  /** After a Connection was written: its password follows what was decided. */
  const keep = async (saved: Connection, password: string | undefined, isNew = false): Promise<SavedConnection> => {
    let problem;
    if (saved.engine !== 'sqlite') {
      // A new one has no password to remove.
      if (saved.askPassword) problem = isNew ? undefined : await passwords.remove(saved.id);
      else if (password) problem = await passwords.save(saved.id, saved, password);
    }
    return { ...saved, ...outcome(problem) };
  };
  app.post<Body>(API_PATHS.connections, withBody, async (req) => {
    const password = typed(req.body);
    return keep(fileOf(req.body.project).create(req.body), password, true);
  });
  app.put<One & Body>(one, withBody, async (req) => {
    const password = typed(req.body);
    const { id } = req.params;
    const { project: from } = req.query;
    const { project: to } = req.body;
    if (to === from) return keep(fileOf(from).update(id, req.body), password);
    // Written where it goes first: a failure in between leaves two of it rather than none.
    const source = fileOf(from);
    const moved = fileOf(to).adopt(source.entry(id), req.body);
    source.remove(id);
    home.moved({ id, project: from }, to as string | undefined);
    return keep(moved, password);
  });
  /** Whether a password may be kept for it. */
  const keeps = (connection: Connection) => connection.engine !== 'sqlite' && !connection.askPassword;
  app.delete<One>(one, async (req) => {
    const gone = fileOf(req.query.project).remove(req.params.id);
    return outcome(keeps(gone) ? await passwords.remove(gone.id) : undefined);
  });
  app.post<One>(`${one}/duplicate`, async (req): Promise<SavedConnection> => {
    const copy = fileOf(req.query.project).duplicate(req.params.id);
    return { ...copy, ...outcome(keeps(copy) ? await passwords.copy(req.params.id, copy.id) : undefined) };
  });
  // Fastify has no logger here, and must not get one that records bodies: these carry passwords.
  app.post<Body>(API_PATHS.testConnection, withBody, async (req): Promise<TestConnectionResult> => {
    const { connection, id, keep: toKeep } = req.body;
    const entered = typed(req.body);
    let password = entered;
    if (id !== undefined && typeof id !== 'string') throw httpError(400, 'id must be text');
    let target;
    try {
      // A test needs no name.
      target = inputOf({ ...(connection as object), name: 'Test' });
    } catch (error) {
      throw httpError(400, (error as Error).message);
    }
    if (password === undefined && target.engine !== 'sqlite') {
      const found = await passwords.find(id, target);
      if (found.needed) return { steps: [], passwordNeeded: found.needed };
      password = found.password;
    }
    const result = await testConnection(target, password);
    // Asked for once: what the user typed because none was kept is kept, if it turned out to be right.
    const signedIn = result.steps.some((step) => step.id === 'signIn' && step.status === 'ok');
    if (toKeep !== true || !signedIn || id === undefined || entered === undefined || target.engine === 'sqlite') {
      return result;
    }
    if (!(await passwords.find(id, target)).missing) return result;
    return { ...result, ...outcome(await passwords.save(id, target, entered)) };
  });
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
