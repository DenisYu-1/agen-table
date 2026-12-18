import { randomBytes, timingSafeEqual } from 'node:crypto';
import { setMaxListeners } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import {
  API_PATHS,
  LAYOUTS,
  THEMES,
  TOKEN_HEADER,
  type AppInfo,
  type ConnectAnswers,
  type Connection,
  type ConnectionList,
  type ConnectionRef,
  type HomeChange,
  type PasswordOutcome,
  type ProjectConnections,
  type SavedConnection,
  type Settings,
  type SshPromptState,
  type TestConnectionResult,
  type TestStepId,
} from '@agentable/shared';
import Fastify from 'fastify';
import product from '../../../package.json' with { type: 'json' };
import { allowedFilesIn } from './allowedFiles.ts';
import { connectionsFile, inputOf } from './connections.ts';
import { consoleRoutes } from './consoles.ts';
import { crossCheckRoutes } from './crossCheck.ts';
import { explorerRoutes } from './explorer.ts';
import { exportRoutes } from './export.ts';
import { gridRoutes } from './grid.ts';
import { changeRoutes } from './gridChanges.ts';
import { scanEnv, scanEnvFile } from './envImport.ts';
import { historyIn, historyRoutes } from './history.ts';
import { homeFile } from './home.ts';
import { importRoutes } from './importing.ts';
import { openConsoleRoutes } from './openConsoles.ts';
import { tabStateRoutes } from './tabStates.ts';
import { scanPhpStorm } from './phpstormImport.ts';
import { knownHostsFile } from './knownHosts.ts';
import type { McpTools } from './mcpContract.ts';
import { mcpTools } from './mcpTools.ts';
import { passwordsIn, secretsKeptBy, type Owner, type SecretKind } from './passwords.ts';
import { projectsIn } from './projects.ts';
import { schemaRoutes } from './schemaApply.ts';
import { migrationRunRoutes } from './migrationRun.ts';
import { schemaFileRoutes } from './schemaFile.ts';
import { savedQueryRoutes } from './savedQueries.ts';
import { sessionsFor } from './openSession.ts';
import { sshPromptRelay } from './sshPrompts.ts';
import { openSample } from './sample.ts';
import { keychainSecrets, type SecretStore } from './secrets.ts';
import { httpError } from './jsonFile.ts';
import { settingsFile } from './settings.ts';
import { isFolderPath, KEYCHAIN_PREFIX, realPath, storesFile } from './stores.ts';
import { testConnection } from './testConnection.ts';

export { memorySecrets, type SecretStore } from './secrets.ts';
export type { McpConnectionInfo, McpLevel, McpScope, McpTool, McpTools } from './mcpContract.ts';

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
  /**
   * Where passwords are kept. Left out, the OS keychain, under the service `agentable:<store.id>`. Given, other
   * installs are told that no password of this Store is in the system keychain, so none is copied by them.
   */
  secrets?: SecretStore;
  /**
   * The secrets of a keychain service: another Store's, for the Cross-check, and this one's without
   * `secrets`. Left out, the OS keychain.
   */
  keychain?: (service: string) => SecretStore;
  /**
   * The Origin of the page that calls the API, as a browser sends it (`https://host.example`). It replaces
   * the default, this server's own `http://127.0.0.1:<port>`. CORS, for a page on another Origin than
   * the API, is the host's job.
   */
  origin?: string;
  /**
   * Whether the app compares this Store with the others when it starts (ADR 0002). Default `true`; `false`
   * leaves the Cross-check to when the user asks for it.
   */
  launchCrossCheck?: boolean;
  /**
   * Whether a folder may be opened as a Project, asked with its absolute path each time one is opened (opening
   * writes this Store's folder into it later). Refused, the request is a 403. Left out, any folder may be.
   */
  allowProject?: (folder: string) => boolean | Promise<boolean>;
  /** How long one call of the `mcp` tools may take before it is cancelled. Default 50 s. */
  toolTimeoutMs?: number;
}

export interface StoreIdentity {
  id: string;
  /** What the user is shown. */
  label: string;
  /**
   * The folder this install uses inside a Project, such as `.agentable`, or a relative path of plain folder
   * names such as `.host/modules/database`.
   */
  projectFolder: string;
}

/**
 * A `(req, res, next)` handler for `/api/` paths. Mounted under a prefix, the prefix must already be
 * stripped from `req.url`, as Express's `app.use` does.
 */
export interface Handler {
  (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void): void;
  close(): Promise<void>;
  /** The tools an AI client is lent; they read the same Store as this handler. */
  mcp: McpTools;
}

const API_PREFIX = '/api/';

/** An Origin written any other way than a browser writes it would refuse every request. */
const isOrigin = (value: string) => URL.canParse(value) && new URL(value).origin === value;

export function createHandler(options: HandlerOptions): Handler {
  const { token, dataDir, homeDir, store, secrets, keychain = keychainSecrets, origin: allowed, launchCrossCheck, allowProject } = options;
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
  if (!isFolderPath(store.projectFolder)) {
    throw new Error('createHandler needs store.projectFolder to be a relative path of plain folder names');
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
  app.get(
    API_PATHS.info,
    async (): Promise<AppInfo> => ({
      name: 'Agentable',
      version: product.version,
      ...(launchCrossCheck === false && { launchCrossCheck }),
    }),
  );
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
  const service = `${KEYCHAIN_PREFIX}${store.id}`;
  const own = {
    id: store.id,
    label: store.label,
    dataDir: realPath(dataDir),
    projectFolder: store.projectFolder,
    // Named even when there is none, so that one recorded earlier goes.
    keychainService: secrets ? undefined : service,
  };
  const ownSecrets = secrets ?? keychain(service);
  const passwords = passwordsIn(ownSecrets);
  const stores = storesFile(homeDir);
  try {
    stores.record(own);
  } catch {
    // Not a reason not to start: the Cross-check tries again, and says why it cannot.
  }
  const outcome = (problem: string | undefined): PasswordOutcome => (problem ? { passwordProblem: problem } : {});
  type Body = { Body: Record<string, unknown> };
  app.post<Body>(API_PATHS.projects, withBody, async (req) => ({
    path: await projects.open(req.body.path, allowProject),
  }));
  app.delete<{ Querystring: { path?: string } }>(API_PATHS.projects, async (req) => {
    projects.close(req.query.path);
    return {};
  });
  /** A text a body carries apart from the Connection: a secret never goes into a file. */
  const typed = (body: Record<string, unknown>, field = 'password'): string | undefined => {
    const text = body[field];
    if (text !== undefined && typeof text !== 'string') throw httpError(400, `${field} must be text`);
    return text;
  };
  const secretsIn = (body: Record<string, unknown>) => ({
    password: typed(body),
    sshSecret: typed(body, 'sshSecret'),
  });
  /** The first thing that went wrong with the keychain, of changes made one after the other. */
  const inTurn = async (changes: (() => Promise<string | undefined>)[]) => {
    let problem;
    for (const change of changes) {
      const failed = await change();
      problem ??= failed;
    }
    return problem;
  };
  /** Whose secrets are meant. `project` has been through `fileOf`. */
  const ownerOf = (id: string, project: unknown): Owner => ({ id, project: project as string | undefined });
  /** After a Connection was written: its secrets follow what was decided. `before`: what and where it was. */
  const keepSecrets = async (
    saved: Connection,
    project: unknown,
    { password, sshSecret }: ReturnType<typeof secretsIn>,
    before?: { connection: Connection; project: unknown },
  ): Promise<SavedConnection> => {
    const owner = ownerOf(saved.id, project);
    const kept = secretsKeptBy(saved);
    const had = before ? secretsKeptBy(before.connection) : [];
    const source = ownerOf(saved.id, before?.project);
    const typedFor = (kind: SecretKind) => (kind === 'password' ? password : sshSecret);
    const moved = before !== undefined && before.project !== project;
    const stays = (kind: SecretKind) => moved && kept.includes(kind) && !typedFor(kind);
    const problem = await inTurn([
      // What is no longer kept where it was goes; a new one has nothing to remove.
      ...had
        .filter((kind) => (moved ? !stays(kind) : !kept.includes(kind)))
        .map((kind) => () => passwords.remove(source, kind)),
      ...had.filter(stays).map((kind) => () => passwords.move(source, owner, kind)),
      ...kept.flatMap((kind) => {
        const secret = typedFor(kind);
        return secret ? [() => passwords.save(owner, saved, secret, kind)] : [];
      }),
    ]);
    return { ...saved, ...outcome(problem) };
  };
  const places = { personal, projectFile: projects.file, keepSecrets };
  importRoutes(app, API_PATHS.importEnv, scanEnv, places);
  app.get<{ Querystring: { file?: string } }>(API_PATHS.importEnvFile, async (req) => scanEnvFile(req.query.file));
  importRoutes(app, API_PATHS.importPhpStorm, (project) => scanPhpStorm(project, homeDir), places);
  app.post(API_PATHS.sample, async (): Promise<SavedConnection> => openSample(dataDir, personal));
  app.post<Body>(API_PATHS.connections, withBody, async (req) => {
    const given = secretsIn(req.body);
    return keepSecrets(fileOf(req.body.project).create(req.body), req.body.project, given);
  });
  app.put<One & Body>(one, withBody, async (req) => {
    const given = secretsIn(req.body);
    const { id } = req.params;
    const { project: from } = req.query;
    const { project: to } = req.body;
    const source = fileOf(from);
    const found = source.list().find((connection) => connection.id === id);
    const before = found && { connection: found, project: from };
    if (to === from) return keepSecrets(source.update(id, req.body), to, given, before);
    // Written where it goes first: a failure in between leaves two of it rather than none.
    const moved = fileOf(to).adopt(source.entry(id), req.body);
    source.remove(id);
    home.moved({ id, project: from }, to as string | undefined);
    return keepSecrets(moved, to, given, before);
  });
  app.delete<One>(one, async (req) => {
    const gone = fileOf(req.query.project).remove(req.params.id);
    const owner = ownerOf(gone.id, req.query.project);
    return outcome(await inTurn(secretsKeptBy(gone).map((kind) => () => passwords.remove(owner, kind))));
  });
  app.post<One>(`${one}/duplicate`, async (req): Promise<SavedConnection> => {
    const copy = fileOf(req.query.project).duplicate(req.params.id);
    const { project } = req.query;
    const copies = secretsKeptBy(copy).map(
      (kind) => () => passwords.copy(ownerOf(req.params.id, project), ownerOf(copy.id, project), kind),
    );
    return { ...copy, ...outcome(await inTurn(copies)) };
  });
  savedQueryRoutes(app, { dataDir, projects, projectFolder: store.projectFolder });
  const knownHosts = knownHostsFile(join(dataDir, 'known-hosts.json'));
  const allowedFiles = allowedFilesIn(join(dataDir, 'allowed-files.json'));
  crossCheckRoutes(app, API_PATHS.crossCheck, {
    own,
    dataDir,
    stores,
    personal,
    projects,
    secrets: ownSecrets,
    keychain,
    allowedFiles,
    inTurn,
  });
  // Aborted when the handler closes: no tunnel outlives it.
  const closing = new AbortController();
  // Each tunnel listens until it closes, and many may be open.
  setMaxListeners(0, closing.signal);
  app.addHook('onClose', async () => closing.abort(new Error('Agentable is closing')));
  const prompts = sshPromptRelay();
  const sessions = sessionsFor({ fileOf, passwords, knownHosts, allowedFiles, signal: closing.signal, prompts });
  // Held until the prompt shown changes: the dialog asks again at once, so it hears of the next without polling.
  app.get<{ Querystring: { shown?: string } }>(API_PATHS.sshPrompt, async (req): Promise<SshPromptState> => {
    const aborted = new AbortController();
    req.raw.once('close', () => aborted.abort());
    const prompt = await prompts.next(req.query.shown, AbortSignal.any([aborted.signal, closing.signal]), 20_000);
    return prompt ? { prompt } : {};
  });
  app.post<Body>(API_PATHS.sshPrompt, withBody, async (req) => {
    const { id, answer } = req.body;
    if (typeof id !== 'string' || (answer !== undefined && typeof answer !== 'string')) {
      throw httpError(400, 'id and answer must be text');
    }
    // One that is gone (the connect ended) is no error.
    prompts.answer(id, answer);
    return {};
  });
  /** What a body says the user gave for connecting. */
  const answersIn = (body: Record<string, unknown>): ConnectAnswers => ({
    ...secretsIn(body),
    trustHostKey: typed(body, 'trustHostKey'),
    sendSaved: typed(body, 'sendSaved'),
    sendSavedSshSecret: typed(body, 'sendSavedSshSecret'),
    allowFiles: typed(body, 'allowFiles'),
    keep: body.keep === true,
    keepSshSecret: body.keepSshSecret === true,
  });
  const connectionOf = ({ id, project }: ConnectionRef) => {
    const found = fileOf(project)
      .list()
      .find((connection) => connection.id === id);
    return found && inputOf(found);
  };
  const { sessionOf } = explorerRoutes(app, { sessions, connectionOf, answersIn });
  gridRoutes(app, sessionOf);
  exportRoutes(app, homeDir, sessionOf);
  changeRoutes(app, sessionOf);
  schemaRoutes(app, sessionOf);
  schemaFileRoutes(app, { settingsFile: join(dataDir, 'sql-files.json'), projects });
  migrationRunRoutes(app, { commandsFile: join(dataDir, 'run-commands.json'), projects, connectionOf });
  const history = historyIn(dataDir);
  historyRoutes(app, history);
  consoleRoutes(app, { sessions, connectionOf, answersIn }, history);
  openConsoleRoutes(app, API_PATHS.consoleTabs, dataDir);
  tabStateRoutes(app, API_PATHS.tabStates, dataDir);
  // Fastify has no logger here, and must not get one that records bodies: these carry passwords.
  app.post<Body>(API_PATHS.testConnection, withBody, async (req): Promise<TestConnectionResult> => {
    const { connection, id, project } = req.body;
    const answers = answersIn(req.body);
    if (id !== undefined && typeof id !== 'string') throw httpError(400, 'id must be text');
    // Only a Connection that is where the request says it is has anything of its own. A Project must be open.
    const saved = id === undefined ? undefined : inputOf(fileOf(project).entry(id));
    if (id === undefined && project !== undefined) projects.file(project);
    let target;
    try {
      // A test needs no name.
      target = inputOf({ ...(connection as object), name: 'Test' });
    } catch (error) {
      throw httpError(400, (error as Error).message);
    }
    const wanted = { target, id, project: project as string | undefined, saved };
    const prepared = await sessions.prepare(wanted, answers);
    if (!prepared.link) return { steps: [], ...prepared.asked };
    const result = await testConnection(target, prepared.link);
    const passed = (step: TestStepId) => result.steps.some((done) => done.id === step && done.status === 'ok');
    return { ...result, ...outcome(await prepared.keep({ tunnel: passed('tunnel'), signIn: passed('signIn') })) };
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
  // No prompts: nobody watches a tool's session, so what `ssh` would ask is refused rather than waited for.
  const mcp = mcpTools({
    personal,
    projects,
    allowProject,
    passwords,
    closing: closing.signal,
    timeoutMs: options.toolTimeoutMs,
    sessions: (signal) => sessionsFor({ fileOf, passwords, knownHosts, allowedFiles, signal }),
  });
  return Object.assign(handle, { close: async () => app.close(), mcp });
}
