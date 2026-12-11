import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ConnectAnswers, ConnectionRef } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createWorkerDatabases, SERVERS, SSH, sshKeys, type WorkerDatabases } from '../../../test/engines.ts';
import { allowedFilesIn } from '../src/allowedFiles.ts';
import { connectionsFile } from '../src/connections.ts';
import { knownHostsFile } from '../src/knownHosts.ts';
import { sessionsFor } from '../src/openSession.ts';
import { passwordsIn } from '../src/passwords.ts';
import { memorySecrets } from '../src/secrets.ts';

describe('opening a session for a saved Connection', () => {
  let root: string;
  let closing: AbortController;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-open-session-'));
    closing = new AbortController();
  });
  afterEach(() => {
    closing.abort();
    rmSync(root, { recursive: true, force: true });
  });

  /** One install: its files of Connections, and what opens sessions for them. */
  function install(signInTimeoutMs?: number) {
    const personal = connectionsFile(join(root, 'connections.json'));
    const project = connectionsFile(join(root, 'project.json'));
    const sessions = sessionsFor({
      fileOf: (path) => (path === undefined ? personal : project),
      passwords: passwordsIn(memorySecrets()),
      knownHosts: knownHostsFile(join(root, 'known-hosts.json')),
      allowedFiles: allowedFilesIn(join(root, 'allowed-files.json')),
      signal: closing.signal,
      signInTimeoutMs,
    });
    const save = (connection: object, inProject?: string): ConnectionRef => {
      const { id } = (inProject ? project : personal).create({ name: 'Shop', ...connection });
      return { id, ...(inProject && { project: inProject }) };
    };
    /** The session; a test that expects one fails on a question instead. */
    const opened = async (ref: ConnectionRef, answers: ConnectAnswers = {}) => {
      const found = await sessions.open(ref, answers);
      if (!found.session) throw new Error(`asked ${JSON.stringify(found.asked)}`);
      const { session } = found;
      onTestFinished(() => session.close());
      return session;
    };
    return { ...sessions, save, opened };
  }

  /** A query that takes a few seconds on SQLite, and one that never ends. */
  const COUNT = (to: number) =>
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${to}) SELECT count(*) AS c FROM n`;

  describe('on sqlite', () => {
    const file = () => {
      const path = join(root, 'shop.sqlite');
      const database = new DatabaseSync(path);
      database.exec('CREATE TABLE t (id INTEGER)');
      database.close();
      return { engine: 'sqlite', file: path };
    };

    it('asks for nothing', async () => {
      const { opened, save } = install();
      const session = await opened(save(file()));
      expect(await session.query('SELECT count(*) AS c FROM t')).toEqual([{ c: 0 }]);
    });

    it('lets a query run for longer than signing in may take', async () => {
      const { opened, save } = install(500);
      const session = await opened(save(file()));
      expect(await session.query(COUNT(10_000_000))).toEqual([{ c: 10_000_000 }]);
    }, 60_000);

    it('fails what still waits for an answer when the session is closed', async () => {
      const { opened, save } = install();
      const session = await opened(save(file()));
      const waiting = expect(session.query(COUNT(30_000_000))).rejects.toThrow();
      await session.close();
      await waiting;
    }, 60_000);

    it('closes the session when the handler closes', async () => {
      const { opened, save } = install();
      const session = await opened(save(file()));
      closing.abort();
      await expect(session.query('SELECT 1')).rejects.toThrow();
    });

    it('runs what the Connection says to run on connect, before anything else', async () => {
      const { opened, save } = install();
      const session = await opened(save({ ...file(), runOnConnect: 'CREATE TEMP VIEW answer AS SELECT 42 AS n' }));
      expect(await session.query('SELECT n FROM answer')).toEqual([{ n: 42 }]);
    });

    it('fails to open when what runs on connect fails', async () => {
      const { open, save } = install();
      await expect(open(save({ ...file(), runOnConnect: 'SELECT * FROM nowhere' }))).rejects.toThrow('nowhere');
    });

    it('opens nothing once the handler has closed', async () => {
      const { open, save } = install();
      const ref = save(file());
      closing.abort();
      await expect(open(ref)).rejects.toThrow('closed');
    });
  });

  it('says that there is no such Connection', async () => {
    await expect(install().open({ id: 'gone' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('asks for the files a Project names to be allowed, before anything else', async () => {
    const { open, save } = install();
    const ca = join(root, 'ca.crt');
    writeFileSync(ca, 'not read');
    const ref = save({ engine: 'postgresql', host: '127.0.0.1', port: 1, tlsMode: 'verify-ca', tlsCa: ca }, root);
    const { asked } = await open(ref);
    expect(asked).toMatchObject({ filesToAllow: { files: [{ field: 'tlsCa', path: ca }], approval: expect.any(String) } });
    // Allowed, the next thing is the password.
    const allowed = await open(ref, { allowFiles: asked!.filesToAllow!.approval });
    expect(allowed.asked).toEqual({ passwordNeeded: expect.any(String) });
  });

  describe('on a server', () => {
    let databases: WorkerDatabases;

    beforeAll(async () => {
      databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    });
    afterAll(() => databases?.drop());

    type ServerEngine = keyof typeof SERVERS;
    const server = (engine: ServerEngine) => {
      const { host, port, user, database } = databases[engine];
      return { engine, host, port, user, database, tlsMode: 'disable' };
    };

    it('asks for the password it does not have, and keeps the one that signed in', async () => {
      const { open, opened, save } = install();
      const ref = save(server('postgresql'));
      expect(await open(ref)).toEqual({ asked: { passwordNeeded: expect.stringContaining('No password is kept') } });

      const session = await opened(ref, { password: databases.postgresql.password, keep: true });
      expect(await session.query('SELECT 1 AS one')).toEqual([{ one: 1 }]);
      await session.close();

      expect(await (await opened(ref)).query('SELECT 2 AS two')).toEqual([{ two: 2 }]);
    });

    it('throws why it could not sign in, and keeps no password', async () => {
      const { open, save } = install();
      const ref = save(server('postgresql'));
      await expect(open(ref, { password: 'wrong', keep: true })).rejects.toThrow('authentication failed');
      expect((await open(ref)).asked).toHaveProperty('passwordNeeded');
    });

    const SLEEP = {
      mysql: 'SELECT SLEEP(3) AS s',
      mariadb: 'SELECT SLEEP(3) AS s',
      postgresql: 'SELECT pg_sleep(3) AS s',
    };

    it.each(['mysql', 'mariadb', 'postgresql'] as const)(
      'lets a query on %s run for longer than signing in may take',
      async (engine) => {
        const { opened, save } = install(2000);
        const session = await opened(save(server(engine)), { password: databases[engine].password });
        await expect(session.query(SLEEP[engine])).resolves.toHaveLength(1);
      },
      20_000,
    );

    it.each(['mysql', 'mariadb', 'postgresql'] as const)(
      'fails what still waits for an answer from %s when the session is closed',
      async (engine) => {
        const { opened, save } = install();
        const session = await opened(save(server(engine)), { password: databases[engine].password });
        const waiting = expect(session.query(SLEEP[engine])).rejects.toThrow();
        const queued = expect(session.query('SELECT 1')).rejects.toThrow();
        await session.close();
        await Promise.all([waiting, queued]);
      },
      20_000,
    );

    const NOW_ZONE = {
      mysql: "SELECT @@session.time_zone AS zone",
      mariadb: "SELECT @@session.time_zone AS zone",
      postgresql: "SELECT current_setting('TimeZone') AS zone",
    };

    it.each(['mysql', 'mariadb', 'postgresql'] as const)('sets the time zone of a session on %s', async (engine) => {
      const { opened, save } = install();
      const session = await opened(save({ ...server(engine), timeZone: '+02:00' }), { password: databases[engine].password });
      const [row] = (await session.query(NOW_ZONE[engine])) as { zone: string }[];
      // PostgreSQL turns an offset into a POSIX one, with the sign the other way round.
      expect(row?.zone).toMatch(engine === 'postgresql' ? /02:00/ : /^\+02:00$/);
    });

    it.each(['mysql', 'postgresql'] as const)(
      'gives up a statement on %s that takes longer than the statement timeout',
      async (engine) => {
        const { opened, save } = install();
        const ref = save({ ...server(engine), statementTimeout: 1 });
        const session = await opened(ref, { password: databases[engine].password });
        const started = Date.now();
        await expect(session.query(SLEEP[engine])).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(2500);
      },
      20_000,
    );

    describe('through an SSH tunnel', () => {
      let keyDir: string;
      let keys: ReturnType<typeof sshKeys>;

      beforeAll(() => {
        keyDir = mkdtempSync(join(tmpdir(), 'agentable-ssh-keys-'));
        keys = sshKeys(keyDir);
      });
      afterAll(() => rmSync(keyDir, { recursive: true, force: true }));

      /** A TCP relay to the SSH server: whether the tunnel is still connected can be seen. */
      async function relay() {
        const open = new Set<Socket>();
        const listening = createServer((client) => {
          const upstream = connect(SSH.port, SSH.host);
          open.add(client);
          client.on('close', () => (open.delete(client), upstream.destroy()));
          upstream.on('close', () => client.destroy());
          client.on('error', () => {});
          upstream.on('error', () => {});
          client.pipe(upstream).pipe(client);
        });
        await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve));
        onTestFinished(() => {
          open.forEach((socket) => socket.destroy());
          listening.close();
        });
        return { open, port: (listening.address() as AddressInfo).port };
      }

      async function tunnelled() {
        const through = await relay();
        const installed = install();
        const ref = installed.save({
          engine: 'postgresql',
          host: 'postgresql',
          port: 5432,
          user: SERVERS.postgresql.user,
          database: databases.name,
          tlsMode: 'disable',
          sshHost: SSH.host,
          sshPort: through.port,
          sshUser: SSH.user,
          sshAuth: 'key',
          sshKey: keys.plain,
        });
        const answers = { password: SERVERS.postgresql.password, trustHostKey: keys.fingerprint };
        return { ...installed, ref, answers, sockets: through.open };
      }

      it('asks about a host key it does not know, and leaves nothing connected', async () => {
        const { open, ref, answers, sockets } = await tunnelled();
        const found = await open(ref, { password: answers.password });
        expect(found).toEqual({ asked: { hostKey: expect.objectContaining({ fingerprint: keys.fingerprint }) } });
        await vi.waitFor(() => expect(sockets.size).toBe(0));
      });

      it('keeps the tunnel open with the session, and closes it with the session', async () => {
        const { opened, ref, answers, sockets } = await tunnelled();
        const session = await opened(ref, answers);
        expect(await session.query('SELECT 1 AS one')).toEqual([{ one: 1 }]);
        expect(sockets.size).toBe(1);
        await session.close();
        await vi.waitFor(() => expect(sockets.size).toBe(0));
      });

      it('closes the tunnel when the handler closes', async () => {
        const { opened, ref, answers, sockets } = await tunnelled();
        const session = await opened(ref, answers);
        closing.abort();
        await vi.waitFor(() => expect(sockets.size).toBe(0));
        await expect(session.query('SELECT 1')).rejects.toThrow();
      });
    });
  });
});
