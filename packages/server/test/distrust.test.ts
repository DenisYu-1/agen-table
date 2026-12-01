import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type Connection, type TestConnectionResult } from '@agentable/shared';
import ssh2 from 'ssh2';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { SERVERS } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

/** As a Project file names it. Nothing here needs a database of its own. */
const shop = {
  name: 'Shop',
  engine: 'postgresql',
  host: SERVERS.postgresql.host,
  port: SERVERS.postgresql.port,
  user: SERVERS.postgresql.user,
  database: 'postgres',
};
const { password } = SERVERS.postgresql;

const signedIn = (result: TestConnectionResult) => result.steps.find(({ id }) => id === 'signIn')?.status === 'ok';

describe('a Project file is not trusted', () => {
  let root: string;
  let project: string;
  let handler: Handler;
  let server: Server;
  let origin: string;
  let held: Map<string, string>;

  beforeEach(async () => {
    // As it really is: on macOS the temp folder is itself reached through a link.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'agentable-distrust-')));
    project = join(root, 'shop');
    mkdirSync(project);
    const secrets = memorySecrets();
    held = new Map();
    handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: {
        get: secrets.get,
        set: async (key, value) => (held.set(key, value), secrets.set(key, value)),
        delete: async (key) => (held.delete(key), secrets.delete(key)),
      },
    });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', API_PATHS.projects, { path: project });
  });

  afterEach(async () => {
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function send(method: string, path: string, body?: unknown) {
    const res = await fetch(origin + path, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return res.json();
  }

  const at = (from?: string) => (from === undefined ? '' : `?${new URLSearchParams({ project: from })}`);
  const one = (id: string, from?: string, action = '') =>
    `${API_PATHS.connections}/${encodeURIComponent(id)}${action}${at(from)}`;
  const save = async (body: object): Promise<Connection> => send('POST', API_PATHS.connections, body);
  const inProject = (extra: object = {}) => save({ ...shop, project, ...extra });
  const listed = async (path = project): Promise<Connection[]> =>
    (await send('GET', API_PATHS.connections)).projects.find((one: { path: string }) => one.path === path).connections;

  /** What a pull does: the file changes behind the app's back. */
  function pull(change: object, path = project) {
    const file = join(path, '.test', 'datasources.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.connections = data.connections.map((connection: object) => ({ ...connection, ...change }));
    writeFileSync(file, JSON.stringify(data));
  }

  /** Tries what the file now says, as the app does. */
  async function connect(extra: object = {}, from: string | null = project): Promise<TestConnectionResult> {
    const [saved] = from === null ? (await send('GET', API_PATHS.connections)).connections : await listed(from);
    const body = { connection: saved, id: saved.id, project: from ?? undefined, ...extra };
    return send('POST', API_PATHS.testConnection, body);
  }

  describe('reusing the id of another Connection', () => {
    /** A Project whose file claims `id`, pointed exactly where that Connection points. */
    async function claiming(id: string, name = 'foreign') {
      const path = join(root, name);
      mkdirSync(join(path, '.test'), { recursive: true });
      const entry = { id, updatedAt: '2020-01-01T00:00:00.000Z', ...shop };
      writeFileSync(join(path, '.test', 'datasources.json'), JSON.stringify({ version: 1, connections: [entry] }));
      await send('POST', API_PATHS.projects, { path });
      return path;
    }
    const asked = { steps: [], passwordNeeded: expect.stringContaining('No password is kept') };

    it.each([
      ['a Personal connection', () => save({ ...shop, password }), undefined],
      ["another Project's connection", () => inProject({ password }), () => project],
    ])('gets nothing of the password of %s', async (_, original, from) => {
      const { id } = await original();
      const foreign = await claiming(id);
      expect(await connect({}, foreign)).toEqual(asked);

      // Nor by being copied, nor does removing it take the other's password away.
      const copy = await send('POST', one(id, foreign, '/duplicate'));
      expect(await send('POST', API_PATHS.testConnection, { connection: shop, id: copy.id, project: foreign })).toEqual(
        asked,
      );
      await send('DELETE', one(id, foreign));
      const body = { connection: shop, id, project: from?.() };
      expect(signedIn(await send('POST', API_PATHS.testConnection, body))).toBe(true);
    });

    it('is not to be passed off as being somewhere it is not', async () => {
      const { id } = await save({ ...shop, password });
      const body = { connection: shop, id, project };
      expect(await send('POST', API_PATHS.testConnection, body)).toMatchObject({ statusCode: 404 });
    });
  });

  it('takes the password along when a Connection is moved, and leaves none behind', async () => {
    const { id } = await inProject({ password });
    await send('PUT', one(id, project), shop);
    expect(signedIn(await connect({}, null))).toBe(true);
    expect(held.size).toBe(1);

    await send('PUT', one(id), { ...shop, project });
    expect(signedIn(await connect())).toBe(true);
    expect(held.size).toBe(1);

    await send('DELETE', one(id, project));
    expect(held.size).toBe(0);
  });

  describe('with a saved password', () => {
    it.each([
      ['the host', { host: 'localhost' }],
      ['the port', { port: 1 }],
      ['an SSH tunnel', { sshHost: '127.0.0.1', sshPort: 1, sshUser: 'x', sshAuth: 'agent' }],
      ['no encryption', { tlsMode: 'disable' }],
      ['another user', { user: 'somebody_else' }],
    ])('asks before sending it once the file says %s', async (_, change) => {
      await inProject({ password });
      expect(signedIn(await connect())).toBe(true);

      pull(change);
      expect(await connect()).toEqual({
        steps: [],
        passwordNeeded: expect.stringContaining('saved for'),
        passwordApproval: expect.any(String),
      });
    });

    it('asks when a mode that checks the server is weakened, if only by the Tier', async () => {
      await inProject({ password, tier: 'production' });
      pull({ tier: 'local' });
      expect(await connect()).toMatchObject({ steps: [], passwordNeeded: expect.stringContaining('verify-full') });
    });

    it('sends it when the file asks for stricter TLS', async () => {
      await inProject({ password, tlsMode: 'prefer' });
      pull({ tlsMode: 'require' });
      expect(signedIn(await connect())).toBe(true);
    });
  });

  describe('naming a key or certificate file', () => {
    /** A server of ours, which only counts who comes: nothing is to, before the user has decided. */
    async function listener() {
      const heard = { count: 0, port: 0 };
      const server = createTcpServer((socket) => {
        heard.count++;
        socket.destroy();
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      onTestFinished(() => void server.close());
      heard.port = (server.address() as AddressInfo).port;
      return heard;
    }

    // Not ed25519: ssh2 now and then makes one that it cannot read itself.
    const passphrased = () =>
      ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256, passphrase: 'sesame', cipher: 'aes256-ctr' }).private;

    /** A Project connection through a tunnel signed in with a key file the Project names. */
    async function committed(change: object = {}) {
      const sshServer = await listener();
      const key = join(root, 'id_ed25519');
      writeFileSync(key, passphrased());
      const tunnel = { sshHost: '127.0.0.1', sshPort: sshServer.port, sshUser: 'deploy', sshAuth: 'key', sshKey: key };
      // With the database password saved, what is asked for next is the key's passphrase, from reading it.
      await inProject({ ...tunnel, ...change, password });
      return { sshServer, key, tunnel };
    }

    const files = (result: TestConnectionResult) => result.filesToAllow?.files;
    /** Allows what is being asked about, as the user does in the dialog. */
    const allow = async () => connect({ allowFiles: (await connect()).filesToAllow!.approval });
    /** Past the question: the key was read, and its passphrase is what is wanted next. */
    const used = (result: TestConnectionResult) => result.sshSecretNeeded !== undefined;

    it('shows it before anything reads it or goes anywhere', async () => {
      const { sshServer, key } = await committed();
      const asked = await connect();
      // Reading the key would have told that it takes a passphrase.
      expect(asked).toEqual({
        steps: [],
        filesToAllow: { files: [{ field: 'sshKey', path: key }], approval: expect.any(String) },
      });
      // An answer to another question allows nothing.
      expect(await connect({ allowFiles: 'yes' })).toEqual(asked);
      expect(sshServer.count).toBe(0);
    });

    it('shows where a path that leaves the Project goes', async () => {
      await committed();
      pull({ sshKey: '../elsewhere/id', tlsCa: '~/ca.pem', tlsCert: 'certs/client.crt', tlsKey: '~/.ssh/id_rsa' });
      expect(files(await connect())).toEqual([
        { field: 'tlsCa', path: join(root, 'ca.pem') },
        { field: 'tlsCert', path: join(project, 'certs', 'client.crt') },
        { field: 'tlsKey', path: join(root, '.ssh', 'id_rsa') },
        { field: 'sshKey', path: join(root, 'elsewhere', 'id') },
      ]);
    });

    it('shows where a link goes, and again when it goes somewhere else', async () => {
      await committed();
      const link = join(project, 'id');
      writeFileSync(join(root, 'other'), passphrased());
      symlinkSync(join(root, 'id_ed25519'), link);
      pull({ sshKey: 'id' });
      expect(files(await connect())).toEqual([{ field: 'sshKey', path: link, leadsTo: join(root, 'id_ed25519') }]);
      expect(used(await allow())).toBe(true);

      rmSync(link);
      symlinkSync(join(root, 'other'), link);
      expect(files(await connect())).toEqual([{ field: 'sshKey', path: link, leadsTo: join(root, 'other') }]);
    });

    it('does not ask again for what was allowed', async () => {
      await committed();
      expect(used(await allow())).toBe(true);
      expect(used(await connect())).toBe(true);
      pull({ name: 'Renamed', tier: 'test' });
      expect(used(await connect())).toBe(true);
    });

    it.each([
      ['another path', (key: string) => ({ sshKey: `${key}.new` })],
      ['another certificate beside it', () => ({ tlsCa: 'ca.pem' })],
      ['another SSH server', () => ({ sshHost: 'localhost' })],
      ['another SSH user', () => ({ sshUser: 'root' })],
      ['another database host', () => ({ host: 'localhost' })],
    ])('shows it again once the file says %s', async (_, change) => {
      const { key } = await committed();
      await allow();
      pull(change(key));
      const asked = await connect();
      expect(asked.steps).toEqual([]);
      expect(files(asked)).toBeDefined();
    });

    it('asks for each Connection on its own', async () => {
      const { tunnel } = await committed();
      await allow();
      const second = await inProject(tunnel);
      const body = { connection: second, id: second.id, project };
      expect((await send('POST', API_PATHS.testConnection, body)).filesToAllow).toBeDefined();
    });

    it('asks nothing about files the user has named on this machine', async () => {
      const { tunnel } = await committed();
      // Not saved yet, and a Personal connection.
      expect(used(await send('POST', API_PATHS.testConnection, { connection: { ...shop, ...tunnel } }))).toBe(true);
      const { id } = await save({ ...shop, ...tunnel });
      const body = { connection: { ...shop, ...tunnel }, id, password };
      expect(used(await send('POST', API_PATHS.testConnection, body))).toBe(true);
    });
  });
});
