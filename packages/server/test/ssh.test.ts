import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type SavedConnection, type TestConnectionResult, type TestStep } from '@agentable/shared';
import ssh2 from 'ssh2';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SERVERS, SSH, SSH_PASSPHRASE, sshKeys, testCertificates } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

/** `<step> <how it went>` of each step, in order. */
const outcome = (steps: TestStep[]) => steps.map(({ id, status }) => `${id} ${status}`);
const PASSED = ['resolve ok', 'tunnel ok', 'reach ok', 'signIn ok', 'version ok'];
const NO_TUNNEL = ['resolve ok', 'tunnel failed', 'reach skipped', 'signIn skipped', 'version skipped'];

describe('Test connection through an SSH tunnel', () => {
  let keyDir: string;
  let keys: ReturnType<typeof sshKeys>;
  let root: string;
  let handler: Handler;
  let server: Server;
  let origin: string;

  let certificates: ReturnType<typeof testCertificates>;

  beforeAll(() => {
    keyDir = mkdtempSync(join(tmpdir(), 'agentable-ssh-keys-'));
    keys = sshKeys(keyDir);
    certificates = testCertificates(keyDir);
  });
  afterAll(() => rmSync(keyDir, { recursive: true, force: true }));

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-ssh-'));
    handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: memorySecrets(),
    });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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

  /** PostgreSQL as the SSH server reaches it, through a tunnel signed in with the key without passphrase. */
  const through = (change: object = {}) => ({
    engine: 'postgresql',
    host: 'postgresql',
    port: 5432,
    user: SERVERS.postgresql.user,
    database: 'postgres',
    tlsMode: 'disable',
    sshHost: SSH.host,
    sshPort: SSH.port,
    sshUser: SSH.user,
    sshAuth: 'key',
    sshKey: keys.plain,
    ...change,
  });

  const test = async (connection: object, extra: object = {}) =>
    (await send('POST', API_PATHS.testConnection, {
      connection,
      password: SERVERS.postgresql.password,
      ...extra,
    })) as TestConnectionResult;

  it('shows an unknown host key and its fingerprint, and goes no further', async () => {
    const result = await test(through());
    expect(outcome(result.steps)).toEqual(NO_TUNNEL);
    expect(result.hostKey).toEqual({
      host: SSH.host,
      port: SSH.port,
      type: 'ssh-ed25519',
      fingerprint: keys.fingerprint,
    });
    // Seen is not accepted.
    expect((await test(through())).hostKey).toEqual(result.hostKey);
  });

  it('reaches the database once the user accepts the key, and from then on', async () => {
    const accepted = await test(through(), { trustHostKey: keys.fingerprint });
    expect(outcome(accepted.steps)).toEqual(PASSED);
    expect(accepted.steps[4]!.detail).toMatch(/^17\./);
    expect(outcome((await test(through())).steps)).toEqual(PASSED);
  });

  const trusted = () => ({ trustHostKey: keys.fingerprint });
  const byPassword = { sshAuth: 'password', sshKey: undefined };

  it.each(['mysql', 'mariadb'] as const)('reaches %s through the tunnel, with and without TLS', async (engine) => {
    const { user, password } = SERVERS[engine];
    for (const tlsMode of ['disable', 'require']) {
      const connection = through({ engine, host: engine, port: 3306, user, database: undefined, tlsMode });
      const { steps } = await test(connection, { password, ...trusted() });
      expect(outcome(steps)).toEqual(PASSED);
      expect(steps[3]!.detail).toMatch(tlsMode === 'require' ? /^TLSv1\./ : /^not encrypted$/);
    }
  });

  // The engines' certificate is for 127.0.0.1, which the near end of a tunnel could be taken for.
  it.each(['mysql', 'mariadb', 'postgresql'] as const)(
    'verify full checks the %s certificate against the database host, not the tunnel',
    async (engine) => {
      const { user, password } = SERVERS[engine];
      const port = engine === 'postgresql' ? 5432 : 3306;
      const database = engine === 'postgresql' ? 'postgres' : undefined;
      const asked = { engine, host: engine, port, user, database };
      const verifyCa = through({ ...asked, tlsMode: 'verify-ca', tlsCa: certificates.ca });
      expect(outcome((await test(verifyCa, { password, ...trusted() })).steps)).toEqual(PASSED);
      const { steps } = await test({ ...verifyCa, tlsMode: 'verify-full' }, { password });
      expect(steps[3]).toMatchObject({ status: 'failed', detail: expect.stringContaining(`Host: ${engine}.`) });
    },
  );

  it('says why the tunnel or the way through it failed', async () => {
    await test(through(), trusted());
    const wrongPassword = await test(through(byPassword), { sshSecret: 'wrong' });
    expect(outcome(wrongPassword.steps)).toEqual(NO_TUNNEL);
    expect(wrongPassword.steps[1]!.detail).toContain('authentication');
    const noKey = await test(through({ sshKey: join(root, 'missing') }));
    expect(noKey.steps[1]!.detail).toMatch(/private key .*missing: there is no such file/);
    const nothingThere = await test(through({ port: 1 }));
    expect(outcome(nothingThere.steps).slice(1, 3)).toEqual(['tunnel ok', 'reach failed']);
    expect(nothingThere.steps[2]!.detail).toContain('postgresql:1');
  });

  it('signs in to SSH with a password', async () => {
    const result = await test(through(byPassword), { sshSecret: SSH.password, ...trusted() });
    expect(outcome(result.steps)).toEqual(PASSED);
  });

  it('asks for the passphrase of a protected key, and takes the one typed', async () => {
    const connection = through({ sshKey: keys.protected });
    expect(await test(connection, trusted())).toEqual({
      steps: [],
      sshSecretNeeded: 'The private key is protected by a passphrase, and none is saved.',
    });
    const wrong = await test(connection, { sshSecret: 'wrong', ...trusted() });
    expect(outcome(wrong.steps)).toEqual(NO_TUNNEL);
    const right = await test(connection, { sshSecret: SSH_PASSPHRASE, ...trusted() });
    expect(outcome(right.steps)).toEqual(PASSED);
  });

  it('signs in with a key the SSH agent holds', async () => {
    const socket = join(root, 'agent.sock');
    const agent = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' });
    onTestFinished(() => void agent.kill());
    await vi.waitFor(() => execFileSync('ssh-add', [keys.plain], { env: { SSH_AUTH_SOCK: socket }, stdio: 'ignore' }));
    vi.stubEnv('SSH_AUTH_SOCK', socket);
    onTestFinished(() => void vi.unstubAllEnvs());
    const connection = through({ sshAuth: 'agent', sshKey: undefined });
    expect(outcome((await test(connection, trusted())).steps)).toEqual(PASSED);

    vi.stubEnv('SSH_AUTH_SOCK', '');
    expect((await test(connection)).steps[1]!.detail).toContain('SSH_AUTH_SOCK');
  });

  const save = async (connection: object, secrets: object = {}) =>
    (await send('POST', API_PATHS.connections, { name: 'Shop', ...connection, ...secrets })) as SavedConnection;

  it.each([
    ['passphrase', () => through({ sshKey: keys.protected }), SSH_PASSPHRASE],
    ['password', () => through(byPassword), SSH.password],
  ])('keeps the SSH %s in the secret store, never in a file', async (_, connection, sshSecret) => {
    const { id } = await save(connection(), { sshSecret });
    expect(outcome((await test(connection(), { id, ...trusted() })).steps)).toEqual(PASSED);
    for (const name of readdirSync(join(root, 'data'))) {
      expect(readFileSync(join(root, 'data', name), 'utf8')).not.toContain(sshSecret);
    }

    // A duplicate has its own copy, which outlives the original.
    const copy = (await send('POST', `${API_PATHS.connections}/${id}/duplicate`)) as SavedConnection;
    await send('DELETE', `${API_PATHS.connections}/${id}`);
    expect(outcome((await test(connection(), { id: copy.id })).steps)).toEqual(PASSED);
    expect(await test(connection(), { id })).toMatchObject({ statusCode: 404 });
  });

  it('sends neither secret to another SSH server than the one it was saved for', async () => {
    const connection = through(byPassword);
    const { id } = await save(connection, { password: SERVERS.postgresql.password, sshSecret: SSH.password });
    const moved = { ...connection, sshHost: 'localhost' };
    const asked = await send('POST', API_PATHS.testConnection, { connection: moved, id });
    expect(asked).toMatchObject({ passwordNeeded: expect.stringContaining(`through ${SSH.host}:${SSH.port}`) });
    expect((await test(moved, { id })).sshSecretNeeded).toContain(`saved for ${SSH.host}:${SSH.port}`);
    // Neither is the database password taken through no tunnel at all.
    const direct = { ...connection, sshHost: undefined };
    expect(await send('POST', API_PATHS.testConnection, { connection: direct, id })).toMatchObject({ steps: [] });
  });

  it('sends a saved SSH secret to another SSH server once the user approves, and from then on', async () => {
    const connection = through(byPassword);
    const { id } = await save(connection, { sshSecret: SSH.password });
    const moved = { ...connection, sshHost: 'localhost' };
    await send('PUT', `${API_PATHS.connections}/${id}`, { name: 'Shop', ...moved });
    const asked = await test(moved, { id, ...trusted() });
    expect(asked).toMatchObject({ steps: [], sshSecretApproval: expect.any(String) });

    const approved = { id, sendSavedSshSecret: asked.sshSecretApproval, keepSshSecret: true, ...trusted() };
    expect(outcome((await test(moved, approved)).steps)).toEqual(PASSED);
    expect(outcome((await test(moved, { id })).steps)).toEqual(PASSED);
  });

  /** A TCP relay on this machine: what is connected through it, and where it leads, can be seen and changed. */
  async function relayTo(port: number) {
    const open = new Set<Socket>();
    const state = { port, open };
    const relay = createTcpServer((client) => {
      const upstream = connect(state.port, '127.0.0.1');
      open.add(client);
      client.on('close', () => (open.delete(client), upstream.destroy()));
      upstream.on('close', () => client.destroy());
      client.on('error', () => {});
      upstream.on('error', () => {});
      client.pipe(upstream).pipe(client);
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => {
      open.forEach((socket) => socket.destroy());
      relay.close();
    });
    return Object.assign(state, { at: (relay.address() as AddressInfo).port });
  }

  /**
   * An SSH server with a host key of its own, which notes any attempt to sign in. Not an ed25519 key: ssh2 now
   * and then makes one that it cannot read itself.
   */
  async function impostor() {
    const attempts: string[] = [];
    const server = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] }, (client) => {
      client.on('authentication', (context) => {
        attempts.push(context.method);
        context.reject();
      });
      client.on('error', () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void server.close());
    return { attempts, port: (server.address() as AddressInfo).port };
  }

  it('shows a changed host key as changed, sends nothing, and takes it only when the user accepts it', async () => {
    const relay = await relayTo(SSH.port);
    const connection = through({ ...byPassword, sshPort: relay.at });
    const secret = { sshSecret: SSH.password };
    expect(outcome((await test(connection, { ...secret, ...trusted() })).steps)).toEqual(PASSED);

    const other = await impostor();
    relay.port = other.port;
    const changed = await test(connection, secret);
    expect(outcome(changed.steps)).toEqual(NO_TUNNEL);
    expect(changed.steps[1]!.detail).toContain('has changed');
    expect(changed.hostKey).toMatchObject({ previous: keys.fingerprint, type: 'ecdsa-sha2-nistp256' });
    expect(changed.hostKey!.fingerprint).not.toBe(keys.fingerprint);
    // Accepting what was accepted before does not accept this one.
    expect((await test(connection, { ...secret, ...trusted() })).hostKey).toEqual(changed.hostKey);
    expect(other.attempts).toEqual([]);

    const accepted = await test(connection, { ...secret, trustHostKey: changed.hostKey!.fingerprint });
    expect(accepted.hostKey).toBeUndefined();
    expect(other.attempts).toContain('password');
  });

  it('closes the tunnel after the test', async () => {
    const relay = await relayTo(SSH.port);
    for (const change of [{}, { database: 'no_such_database' }]) {
      await test(through({ sshPort: relay.at, ...change }), trusted());
      await vi.waitFor(() => expect(relay.open.size).toBe(0));
    }
  });

  it('closes a tunnel still in use when the handler closes', async () => {
    // A server that accepts the connection and never says a thing: the test is then under way.
    const silent = await relayTo(await silence());
    const pending = test(through({ sshPort: silent.at }));
    await vi.waitFor(() => expect(silent.open.size).toBe(1));
    await handler.close();
    await vi.waitFor(() => expect(silent.open.size).toBe(0));
    expect(outcome((await pending).steps)).toEqual(NO_TUNNEL);
  });

  async function silence() {
    const server = createTcpServer((socket) => void socket.on('error', () => {}));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void server.close());
    return (server.address() as AddressInfo).port;
  }

  it('keeps an SSH secret that was asked for, once it has opened the tunnel', async () => {
    const connection = through(byPassword);
    const { id } = await save(connection);
    const asked = { id, keepSshSecret: true };
    await test(connection, { ...asked, sshSecret: 'wrong', ...trusted() });
    expect((await test(connection, { id })).sshSecretNeeded).toContain('No SSH password is kept');
    await test(connection, { ...asked, sshSecret: SSH.password });
    expect(outcome((await test(connection, { id })).steps)).toEqual(PASSED);
  });

  it('asks every time when told to, and forgets what was saved', async () => {
    const connection = through(byPassword);
    const { id } = await save(connection, { sshSecret: SSH.password });
    const asking = { ...connection, sshAskSecret: true };
    await send('PUT', `${API_PATHS.connections}/${id}`, { name: 'Shop', ...asking, sshSecret: SSH.password });
    expect((await test(asking, { id })).sshSecretNeeded).toBe('This connection asks for the password every time.');
    // Switched back, there is nothing to find.
    expect((await test(connection, { id })).sshSecretNeeded).toContain('No SSH password is kept');
  });
});
