import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { execFileSync } from 'node:child_process';
import { chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type TestStep } from '@agentable/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createWorkerDatabases, SSH, sshKeys, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('Test connection', () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let url: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-test-connection-'));
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: memorySecrets(),
    });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_PATHS.testConnection}`;
  });

  afterAll(async () => {
    server.close();
    await handler.close();
    await databases.drop();
    rmSync(root, { recursive: true, force: true });
  });

  async function send(body: unknown) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as { steps: TestStep[]; message?: string } };
  }

  /** `<step> <how it went>` of each step, in order. */
  const outcome = (steps: TestStep[]) => steps.map(({ id, status }) => `${id} ${status}`);

  const target = (engine: 'mysql' | 'mariadb' | 'postgresql') => {
    const { host, port, user, password, database } = databases[engine];
    return { connection: { engine, host, port, user, database }, password };
  };

  describe.each([
    ['mysql', /^8\./],
    ['mariadb', /MariaDB/],
    ['postgresql', /^17\./],
  ] as const)('on %s', (engine, version) => {
    it('passes every step and says the server version', async () => {
      const { status, body } = await send(target(engine));
      expect(status).toBe(200);
      expect(outcome(body.steps)).toEqual(['resolve ok', 'reach ok', 'signIn ok', 'version ok']);
      expect(body.steps[0]!.detail).toBe('127.0.0.1');
      expect(body.steps[3]!.detail).toMatch(version);
    });

    /** The steps for the engine's database with something about it changed. */
    const failing = async (change: object, password?: string) => {
      const asked = target(engine);
      const { body } = await send({
        connection: { ...asked.connection, ...change },
        password: password ?? asked.password,
      });
      return body.steps;
    };

    it('stops at resolve for a wrong host', async () => {
      const steps = await failing({ host: 'no-such-host.invalid' });
      expect(outcome(steps)).toEqual(['resolve failed', 'reach skipped', 'signIn skipped', 'version skipped']);
      expect(steps[0]!.detail).toContain('ENOTFOUND');
    });

    it('stops at reach for a wrong port', async () => {
      const steps = await failing({ port: 1 });
      expect(outcome(steps)).toEqual(['resolve ok', 'reach failed', 'signIn skipped', 'version skipped']);
      expect(steps[1]!.detail).toContain('ECONNREFUSED');
    });

    it('stops at sign in for a wrong password', async () => {
      const steps = await failing({}, 'wrong-hunter2');
      expect(outcome(steps)).toEqual(['resolve ok', 'reach ok', 'signIn failed', 'version skipped']);
      expect(steps[2]!.detail).toMatch(/access denied|authentication failed/i);
    });

    it('stops at sign in when no password is typed and the server wants one', async () => {
      const { body } = await send({ connection: target(engine).connection });
      expect(outcome(body.steps)).toEqual(['resolve ok', 'reach ok', 'signIn failed', 'version skipped']);
      expect(body.steps[2]!.detail).toMatch(/password/i);
    });
  });

  // The alias lives in a private ssh_config that only the Connection's own `ssh` path (a wrapper) knows of.
  it.skipIf(process.platform === 'win32')('goes through a system ssh tunnel run from the Connection\'s ssh path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentable-test-system-ssh-'));
    try {
      const keys = sshKeys(dir);
      const scanned = execFileSync('ssh-keyscan', ['-t', 'ed25519', '-p', String(SSH.port), SSH.host], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const [, type, key] = scanned.split('\n').find((line) => !line.startsWith('#'))!.split(/\s+/);
      const known = join(dir, 'known_hosts');
      writeFileSync(known, `[${SSH.host}]:${SSH.port} ${type} ${key}\n`);
      const config = join(dir, 'ssh_config');
      writeFileSync(
        config,
        `Host *\n  UserKnownHostsFile ${known}\n  GlobalKnownHostsFile /dev/null\n  StrictHostKeyChecking yes\n` +
          `Host mybastion\n  HostName ${SSH.host}\n  Port ${SSH.port}\n  User ${SSH.user}\n  IdentityFile ${keys.plain}\n  IdentitiesOnly yes\n`,
      );
      const wrapper = join(dir, 'my-ssh');
      writeFileSync(wrapper, `#!/bin/sh\nexec ssh -F '${config}' "$@"\n`);
      chmodSync(wrapper, 0o755);
      const { database, user, password } = databases.postgresql;
      const connection = {
        engine: 'postgresql',
        host: 'postgresql',
        port: 5432,
        user,
        database,
        tlsMode: 'disable',
        sshHost: 'mybastion',
        sshAuth: 'system',
      };
      const { body } = await send({ connection: { ...connection, sshPath: wrapper }, password });
      expect(outcome(body.steps)).toEqual(['tunnel ok', 'reach ok', 'signIn ok', 'version ok']);
      expect(body.steps[0]!.detail).toBe('signed in with system ssh');
      // The alias is not a name to look up, and without the wrapper `ssh` does not know it.
      const bad = await send({ connection: { ...connection, sshPath: join(dir, 'no-such-ssh') }, password });
      expect(outcome(bad.body.steps)[0]).toBe('tunnel failed');
      expect(bad.body.steps[0]!.detail).toContain('no-such-ssh');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  // A server that takes the connection and then says nothing, which is how a stuck one looks.
  it.each(['mysql', 'postgresql'] as const)(
    'gives up on a %s server that hangs',
    async (engine) => {
      const sockets: Socket[] = [];
      const silent = createTcpServer((socket) => sockets.push(socket));
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const { port } = silent.address() as AddressInfo;
      try {
        const { body } = await send({ connection: { engine, host: '127.0.0.1', port, user: 'app' }, password: 'x' });
        expect(outcome(body.steps)).toEqual(['resolve ok', 'reach ok', 'signIn failed', 'version skipped']);
        expect(body.steps[2]!.detail).toBe('no answer within 10 seconds');
      } finally {
        sockets.forEach((socket) => socket.destroy());
        silent.close();
      }
    },
    20_000,
  );

  describe('on sqlite', () => {
    const steps = async (file: string) => (await send({ connection: { engine: 'sqlite', file } })).body.steps;

    it('opens the file and says the version, with no network steps', async () => {
      await databases.query('sqlite', 'CREATE TABLE t (id INTEGER)');
      const found = await steps(databases.sqlite.file);
      expect(outcome(found)).toEqual(['open ok', 'version ok']);
      expect(found[1]!.detail).toMatch(/^3\.\d+\.\d+$/);
    });

    it('does not create a file that is not there', async () => {
      const file = join(root, 'missing.sqlite');
      const found = await steps(file);
      expect(outcome(found)).toEqual(['open failed', 'version skipped']);
      expect(found[0]!.detail).toBe('there is no such file');
      expect(existsSync(file)).toBe(false);
    });

    it('refuses a file that is not a database, and leaves it alone', async () => {
      const file = join(root, 'notes.txt');
      const text = 'These are notes, long enough to be taken for no database at all.\n'.repeat(4);
      writeFileSync(file, text);
      const found = await steps(file);
      expect(outcome(found)).toEqual(['open failed', 'version skipped']);
      expect(found[0]!.detail).toContain('not a database');
      expect(readFileSync(file, 'utf8')).toBe(text);
    });

    it.each([
      ['relative.sqlite', 'absolute'],
      [tmpdir(), 'not a file'],
    ])('refuses the path %s', async (file, problem) => {
      expect((await steps(file))[0]).toMatchObject({ status: 'failed', detail: expect.stringContaining(problem) });
    });
  });

  it('lets the typed password reach no file and no log', async () => {
    const password = 'typed-pa55-9c1e';
    const written: string[] = [];
    const record = (...args: unknown[]) => void written.push(args.map(String).join(' '));
    const spies = [
      ...[process.stdout, process.stderr].map((stream) =>
        vi.spyOn(stream, 'write').mockImplementation((chunk) => (record(chunk), true)),
      ),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(record),
      ),
    ];
    try {
      for (const engine of ['mysql', 'mariadb', 'postgresql'] as const) {
        const { body } = await send({ connection: target(engine).connection, password });
        expect(JSON.stringify(body)).not.toContain(password);
      }
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    expect(written.join('\n')).not.toContain(password);
    for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      const file = join(root, path);
      if (statSync(file).isFile()) expect(readFileSync(file, 'utf8')).not.toContain(password);
    }
  });

  it.each([
    [{}, 'engine'],
    [{ connection: { engine: 'redis' } }, 'engine'],
    [{ connection: { engine: 'mysql', port: 3306 } }, 'host'],
    [{ connection: { engine: 'mysql', host: 'localhost', port: 0 } }, 'port'],
    [{ connection: { engine: 'sqlite', file: '/x' }, password: 7 }, 'password'],
  ])('refuses to try %j', async (request, problem) => {
    expect(await send(request)).toMatchObject({ status: 400, body: { message: expect.stringContaining(problem) } });
  });
});
