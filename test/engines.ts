import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createConnection } from 'mysql2/promise';
import pg from 'pg';

export const ENGINES = ['mysql', 'mariadb', 'postgresql', 'sqlite'] as const;
export type Engine = (typeof ENGINES)[number];
type ServerEngine = Exclude<Engine, 'sqlite'>;

export interface Server {
  host: string;
  port: number;
  user: string;
  password: string;
}

/** The test engines of compose.yaml, and of the service containers in CI. */
export const SERVERS: Record<ServerEngine, Server> = {
  mysql: { host: '127.0.0.1', port: 43306, user: 'root', password: 'agentable' },
  mariadb: { host: '127.0.0.1', port: 43307, user: 'root', password: 'agentable' },
  postgresql: { host: '127.0.0.1', port: 45432, user: 'postgres', password: 'agentable' },
};
const LABELS: Record<ServerEngine, string> = { mysql: 'MySQL', mariadb: 'MariaDB', postgresql: 'PostgreSQL' };

type Row = Record<string, unknown>;

/**
 * The test engines' throwaway certificates (test/engines-tls.sh), copied into `dir`. The engines accept the
 * client one for the user `agentable_cert`; their own is for 127.0.0.1 and was not issued by `otherCa`.
 */
export function testCertificates(dir: string) {
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' });
  const copy = (name: string) => {
    try {
      const container = docker('ps', '-q', '--filter', `publish=${SERVERS.postgresql.port}`).trim();
      const file = join(dir, name);
      writeFileSync(file, docker('exec', container, 'cat', `/etc/agentable-tls/${name}`), { mode: 0o600 });
      return file;
    } catch (cause) {
      throw new Error('The test engines have no certificates. Run `pnpm engines:up` (needs Docker).', { cause });
    }
  };
  return {
    ca: copy('ca.crt'),
    otherCa: copy('other-ca.crt'),
    cert: copy('client.crt'),
    key: copy('client.key'),
  };
}

/**
 * The SSH test server, also from compose.yaml. From there the engines are reached by their service names, on
 * their own ports (`postgresql:5432`), here and in CI alike.
 */
export const SSH = { host: '127.0.0.1', port: 42222, user: 'agentable', password: 'agentable-ssh-password' };
export const SSH_PASSPHRASE = 'agentable passphrase';

/**
 * The SSH test server's throwaway client keys (test/engines-ssh.sh), copied into `dir`: `plain` has no
 * passphrase, `protected` has `SSH_PASSPHRASE`. `fingerprint` is the server's own, as `ssh-keygen` says it.
 */
export function sshKeys(dir: string) {
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' });
  try {
    const container = docker('ps', '-q', '--filter', `publish=${SSH.port}`).trim();
    const copy = (name: string) => {
      const file = join(dir, name);
      writeFileSync(file, docker('exec', container, 'cat', `/etc/agentable-ssh/${name}`), { mode: 0o600 });
      return file;
    };
    const host = docker('exec', container, 'ssh-keygen', '-lf', '/config/ssh_host_keys/ssh_host_ed25519_key.pub');
    return { plain: copy('plain'), protected: copy('protected'), fingerprint: host.split(' ')[1]! };
  } catch (cause) {
    throw new Error('The SSH test server is not ready. Run `pnpm engines:up` (needs Docker).', { cause });
  }
}

export interface WorkerDatabases {
  /** `e2e_w<index>_<run>`, the database on each server. */
  name: string;
  mysql: Server & { database: string };
  mariadb: Server & { database: string };
  postgresql: Server & { database: string };
  sqlite: { file: string };
  /** One statement on a connection of its own. */
  query(engine: Engine, sql: string): Promise<Row[]>;
  drop(): Promise<void>;
}

async function onServer(engine: ServerEngine, server: Server, database: string | undefined, sql: string): Promise<Row[]> {
  const options = { ...server, database };
  let run: () => Promise<unknown>;
  let end: () => Promise<void>;
  try {
    if (engine === 'postgresql') {
      const client = new pg.Client({ ...options, database: database ?? 'postgres', connectionTimeoutMillis: 5000 });
      await client.connect();
      run = async () => (await client.query(sql)).rows;
      end = () => client.end();
    } else {
      const connection = await createConnection({ ...options, connectTimeout: 5000 });
      run = async () => (await connection.query(sql))[0];
      end = () => connection.end();
    }
  } catch (cause) {
    throw new Error(
      `Cannot connect to the ${LABELS[engine]} test engine at ${server.host}:${server.port}. ` +
        `Start the test engines with \`pnpm engines:up\` (needs Docker). Cause: ${(cause as Error).message}`,
      { cause },
    );
  }
  try {
    const rows = await run();
    // MySQL and MariaDB answer a write with a summary object, not with rows.
    return Array.isArray(rows) ? (rows as Row[]) : [];
  } finally {
    await end();
  }
}

/**
 * A database of one test worker on every Engine. `run` keeps two test runs on one machine apart;
 * the global setup (test/testRun.ts) picks it.
 */
export async function createWorkerDatabases(
  index: number,
  run = process.env.AGENTABLE_TEST_RUN,
  servers = SERVERS,
): Promise<WorkerDatabases> {
  if (!run) throw new Error('No test run id: the global setup test/testRun.ts has not run.');
  const name = `e2e_w${index}_${run}`;
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  const file = join(dir, `${name}.sqlite`);
  // It exists from the start, as the other engines' databases do: a test may open it before anything has queried it.
  new DatabaseSync(file).close();
  const created: ServerEngine[] = [];

  const drop = async () => {
    rmSync(dir, { recursive: true, force: true });
    await Promise.all(
      created.splice(0).map((engine) => {
        // PostgreSQL refuses to drop a database somebody is still connected to.
        const force = engine === 'postgresql' ? ' WITH (FORCE)' : '';
        return onServer(engine, servers[engine], undefined, `DROP DATABASE ${name}${force}`);
      }),
    );
  };

  const results = await Promise.allSettled(
    (Object.keys(servers) as ServerEngine[]).map(async (engine) => {
      await onServer(engine, servers[engine], undefined, `CREATE DATABASE ${name}`);
      created.push(engine);
    }),
  );
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) {
    await drop();
    throw failed.reason;
  }

  return {
    name,
    mysql: { ...servers.mysql, database: name },
    mariadb: { ...servers.mariadb, database: name },
    postgresql: { ...servers.postgresql, database: name },
    sqlite: { file },
    query: async (engine, sql) => {
      if (engine !== 'sqlite') return onServer(engine, servers[engine], name, sql);
      const database = new DatabaseSync(file);
      try {
        return database.prepare(sql).all();
      } finally {
        database.close();
      }
    },
    drop,
  };
}
