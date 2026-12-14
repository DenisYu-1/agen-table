import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { createServer as createTcp, type AddressInfo, type Server as TcpServer } from 'node:net';
import { API_PATHS, TOKEN_HEADER, type SshPromptState, type TestConnectionResult } from '@agentable/shared';
import type { Duplex } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SSH, sshKeys } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';
import { openTunnel, type TunnelOptions } from '../src/ssh.ts';
import { parseLocalForwards, throughForward } from '../src/systemSsh.ts';
import { fakeSsh } from './fakeSsh.ts';
import { sshPromptRelay } from '../src/sshPrompts.ts';
import { knownHostsFile } from '../src/knownHosts.ts';

/** Wait for the first bytes of a stream, or for its end. */
const firstChunk = (stream: Duplex) =>
  new Promise<Buffer>((resolve, reject) => {
    stream.once('data', resolve);
    stream.once('error', reject);
    stream.once('close', () => reject(new Error('closed without an answer')));
  });

/** The PostgreSQL SSLRequest: the server answers `S` or `N`, one byte, to whoever speaks it. */
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

describe.skipIf(process.platform === 'win32')('System ssh tunnel', () => {
  let dir: string;
  let config: string;
  let noKnownHosts: string;
  // Held for the whole run: the user's terminal ssh has the forward's local port, so the master must not bind it.
  let held: TcpServer;
  let heldPort: number;

  beforeAll(async () => {
    held = createTcp();
    await new Promise<void>((resolve) => held.listen(0, '127.0.0.1', resolve));
    heldPort = (held.address() as AddressInfo).port;
    dir = mkdtempSync(join(tmpdir(), 'agentable-system-ssh-'));
    const keys = sshKeys(dir);
    const scanned = execFileSync('ssh-keyscan', ['-t', 'ed25519', '-p', String(SSH.port), SSH.host], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const [, type, key] = scanned
      .split('\n')
      .find((line) => !line.startsWith('#'))!
      .split(/\s+/);
    const known = join(dir, 'known_hosts');
    // The alias `db` is reached through `jump`: the same server, whose own sshd listens on 2222 inside.
    writeFileSync(known, `[127.0.0.1]:${SSH.port} ${type} ${key}\n[127.0.0.1]:2222 ${type} ${key}\n`);
    const common = `  User ${SSH.user}\n  IdentityFile ${keys.plain}\n  IdentitiesOnly yes\n  StrictHostKeyChecking yes\n`;
    config = join(dir, 'ssh_config');
    writeFileSync(
      config,
      `Host *\n  UserKnownHostsFile ${known}\n  GlobalKnownHostsFile /dev/null\n  ForwardAgent no\n` +
        `Host jump\n  HostName ${SSH.host}\n  Port ${SSH.port}\n${common}` +
        `Host fwd\n  HostName ${SSH.host}\n  Port ${SSH.port}\n  LocalForward ${heldPort} postgresql:5432\n${common}` +
        `Host db\n  HostName ${SSH.host}\n  Port 2222\n  ProxyJump jump\n${common}`,
    );
    noKnownHosts = join(dir, 'ssh_config_unknown');
    writeFileSync(
      noKnownHosts,
      `Host *\n  UserKnownHostsFile ${join(dir, 'empty')}\n  GlobalKnownHostsFile /dev/null\n` +
        `Host jump\n  HostName ${SSH.host}\n  Port ${SSH.port}\n${common}`,
    );
  });
  afterAll(() => {
    held.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const options = (change: Partial<TunnelOptions> = {}, file = config): TunnelOptions => ({
    timeoutMs: 20000,
    knownHosts: knownHostsFile(join(dir, 'agentable-known-hosts.json')),
    signal: new AbortController().signal,
    sshArgs: ['-F', file],
    ...change,
  });
  const target = (sshHost: string) =>
    ({
      name: 'db',
      engine: 'postgresql',
      host: 'postgresql',
      port: 5432,
      sshHost,
      sshAuth: 'system',
    }) as const;
  const sockets = () => readdirSync('/tmp').filter((name) => name.startsWith('agentable-ssh-'));

  it('carries a stream through a ProxyJump alias to what the SSH server reaches', async () => {
    const tunnel = await openTunnel(target('db'), options());
    try {
      const stream = await tunnel.open('postgresql', 5432);
      stream.write(SSL_REQUEST);
      expect(['S', 'N']).toContain((await firstChunk(stream)).toString());
      stream.destroy();
    } finally {
      tunnel.close();
    }
  });

  it('reaches the target of a LocalForward when given its local side, even with that port taken', async () => {
    const tunnel = await openTunnel(target('fwd'), options());
    try {
      for (const host of ['localhost', '127.0.0.1']) {
        const stream = await tunnel.open(host, heldPort);
        stream.write(SSL_REQUEST);
        expect(['S', 'N']).toContain((await firstChunk(stream)).toString());
        stream.destroy();
      }
    } finally {
      tunnel.close();
    }
  });

  it('hints that host and port are the SSH server\'s side when a local name is refused', async () => {
    const refuse = join(dir, 'refusing-ssh');
    writeFileSync(
      refuse,
      `#!/bin/sh\ncase " $* " in *" -W "*) echo "Stdio forwarding request failed: Session open refused by peer" >&2; exit 255;; esac\nexec ssh "$@"\n`,
      { mode: 0o755 },
    );
    const tunnel = await openTunnel(target('db'), options({ sshPath: refuse }));
    try {
      const stream = await tunnel.open('localhost', 33071);
      await expect(firstChunk(stream)).rejects.toThrow(/Session open refused[\s\S]*SSH server's side/);
    } finally {
      tunnel.close();
    }
  });

  it('never lets the alias be read as an ssh option', async () => {
    const marker = join(dir, 'marker');
    const alias = `-oProxyCommand=touch ${marker}`;
    await expect(openTunnel(target(alias), options())).rejects.toThrow();
    expect(existsSync(marker)).toBe(false);
    // `--` also protects a spelling the check lets through.
    const sneaky = `-oProxyCommand=touch${'\u00a0'}${marker}`;
    await expect(openTunnel(target(sneaky), options())).rejects.toThrow();
    expect(existsSync(marker)).toBe(false);
  });

  it('keeps its socket in a short folder, and removes it on close', async () => {
    const before = sockets();
    const tunnel = await openTunnel(target('db'), options());
    const during = sockets().filter((name) => !before.includes(name));
    expect(during).toHaveLength(1);
    tunnel.close();
    await settled(() => expect(sockets().filter((name) => !before.includes(name))).toEqual([]));
  });

  it('kills the master when aborted before it is signed in', async () => {
    const before = sockets();
    const abort = new AbortController();
    const pending = openTunnel(target('db'), options({ signal: abort.signal }));
    abort.abort();
    await expect(pending).rejects.toThrow();
    await settled(() => expect(sockets().filter((name) => !before.includes(name))).toEqual([]));
  });

  it('fails an unknown host key with the hint to connect once in a terminal', async () => {
    await expect(openTunnel(target('jump'), options({}, noKnownHosts))).rejects.toThrow(
      /Host key verification failed[\s\S]*connect once in a terminal first/,
    );
  });

  it('says which ssh it tried when it cannot start', async () => {
    await expect(openTunnel(target('db'), options({ sshPath: '/nonexistent/ssh' }))).rejects.toThrow(
      /\/nonexistent\/ssh/,
    );
  });

  it('runs the ssh at sshPath, not the one on PATH', async () => {
    const wrapper = join(dir, 'wrapped-ssh');
    const used = join(dir, 'wrapper-used');
    writeFileSync(wrapper, `#!/bin/sh\necho used >> '${used}'\nexec ssh "$@"\n`, { mode: 0o755 });
    const tunnel = await openTunnel(target('db'), options({ sshPath: wrapper }));
    try {
      const stream = await tunnel.open('postgresql', 5432);
      stream.write(SSL_REQUEST);
      expect(['S', 'N']).toContain((await firstChunk(stream)).toString());
      stream.destroy();
    } finally {
      tunnel.close();
    }
    // The version check, the master, its checks and the stream all went through it.
    expect(readFileSync(used, 'utf8').trim().split('\n').length).toBeGreaterThanOrEqual(4);
  });

  it('refuses an ssh older than 8.4, naming the version found', async () => {
    const old = join(dir, 'old-ssh');
    writeFileSync(old, '#!/bin/sh\necho "OpenSSH_8.3p1, OpenSSL 1.1.1" >&2\n', {
      mode: 0o755,
    });
    await expect(openTunnel(target('db'), options({ sshPath: old }))).rejects.toThrow(/8\.4.*8\.3|8\.3.*8\.4/);
  });

  it('fails a stream to a host the SSH server cannot reach', async () => {
    const before = sockets();
    const tunnel = await openTunnel(target('db'), options());
    try {
      const stream = await tunnel.open('no-such-host.invalid', 5432);
      await expect(firstChunk(stream)).rejects.toThrow();
    } finally {
      tunnel.close();
      await settled(() => expect(sockets().filter((name) => !before.includes(name))).toEqual([]));
    }
  });
});

/**
 * An `ssh` that signs in by asking its askpass for a PIN (right one: 1234), after a touch notice if told, and
 * keeps the master's socket until it ends.
 */
describe.skipIf(process.platform === 'win32')('System ssh prompts', () => {
  let dir: string;
  let stub: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentable-askpass-'));
    stub = fakeSsh(dir);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const target = {
    name: 'db',
    engine: 'postgresql',
    host: 'db',
    port: 5432,
    sshHost: 'alias',
    sshAuth: 'system',
  } as const;
  const open = (relay: ReturnType<typeof sshPromptRelay>, signal = new AbortController().signal) =>
    openTunnel(target, {
      timeoutMs: 3000,
      knownHosts: knownHostsFile(join(dir, 'known.json')),
      signal,
      sshPath: stub,
      prompts: relay,
    });
  const shown = async (relay: ReturnType<typeof sshPromptRelay>) => {
    await settled(() => expect(relay.current()).toBeDefined());
    return relay.current()!;
  };

  it('asks the dialog for the PIN and signs in with the answer', async () => {
    const relay = sshPromptRelay();
    const opening = open(relay);
    const prompt = await shown(relay);
    expect(prompt).toMatchObject({
      kind: 'secret',
      text: 'Enter PIN for ED25519-SK key: ',
    });
    relay.answer(prompt.id, '1234');
    (await opening).close();
    expect(relay.current()).toBeUndefined();
  });

  it('shows a touch notice until ssh goes on, then asks for the PIN', async () => {
    process.env.STUB_TOUCH = '1';
    try {
      const relay = sshPromptRelay();
      const opening = open(relay);
      expect((await shown(relay)).kind).toBe('touch');
      await settled(() => expect(relay.current()?.kind).toBe('secret'));
      relay.answer(relay.current()!.id, '1234');
      (await opening).close();
    } finally {
      delete process.env.STUB_TOUCH;
    }
  });

  it('shows ssh its own error after a wrong PIN, which is asked again first', async () => {
    const relay = sshPromptRelay();
    const opening = open(relay);
    opening.catch(() => {});
    relay.answer((await shown(relay)).id, 'wrong');
    await settled(() => expect(relay.current()).toBeDefined());
    relay.answer(relay.current()!.id, 'wrong');
    await expect(opening).rejects.toThrow(/Permission denied \(publickey\)/);
  });

  it('ends the master when the user cancels', async () => {
    const relay = sshPromptRelay();
    const opening = open(relay);
    opening.catch(() => {});
    relay.answer((await shown(relay)).id, undefined);
    await expect(opening).rejects.toThrow(/cancel/i);
  });

  it('withdraws the prompt and ends when aborted while asking', async () => {
    const relay = sshPromptRelay();
    const abort = new AbortController();
    const opening = open(relay, abort.signal);
    opening.catch(() => {});
    await shown(relay);
    abort.abort();
    await expect(opening).rejects.toThrow();
    await settled(() => expect(relay.current()).toBeUndefined());
  });

  it('does not count the time the user takes to type against the sign-in time', async () => {
    const relay = sshPromptRelay();
    const opening = open(relay);
    const prompt = await shown(relay);
    await new Promise((resolve) => setTimeout(resolve, 3500));
    relay.answer(prompt.id, '1234');
    (await opening).close();
  });
});

// In this file, as the tunnel tests count the socket folders in /tmp and would see those of another file.
describe.skipIf(process.platform === 'win32')('SSH prompts over the API', () => {
  let root: string;
  let handler: Handler;
  let server: Server;
  let origin: string;
  let path: string | undefined;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-prompt-route-'));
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
    // The fake `ssh` is the one found first.
    path = process.env.PATH;
    process.env.PATH = `${root}:${path}`;
    fakeSsh(root);
  });

  afterAll(async () => {
    process.env.PATH = path;
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  const send = (route: string, body?: unknown) =>
    fetch(origin + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const test = async (answers: object = {}) =>
    (await (
      await send(API_PATHS.testConnection, {
        connection: { engine: 'postgresql', host: 'db', port: 5432, sshHost: 'localhost', sshAuth: 'system' },
        ...answers,
      })
    ).json()) as TestConnectionResult;

  it('relays the PIN prompt of a test to the dialog and the answer back to ssh', async () => {
    const testing = test();
    const state = (await (await send(API_PATHS.sshPrompt)).json()) as SshPromptState;
    expect(state.prompt).toMatchObject({ kind: 'secret', text: 'Enter PIN for ED25519-SK key: ' });
    expect((await send(API_PATHS.sshPrompt, { id: state.prompt!.id, answer: '1234' })).status).toBe(200);
    const { steps } = await testing;
    expect(steps.find(({ id }) => id === 'tunnel')).toMatchObject({
      status: 'ok',
      detail: 'signed in with system ssh',
    });
    // Nothing is asked afterwards, and the answer is nowhere in the data folder's reach of the response.
    expect(JSON.stringify(await testing)).not.toContain('1234');
  });

  it('answers a prompt only to a caller with the token', async () => {
    const bare = (method: string) =>
      fetch(origin + API_PATHS.sshPrompt, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
    expect((await bare('GET')).status).toBe(401);
    expect((await bare('POST')).status).toBe(401);
  });

  it("fails the tunnel step with ssh's own error when the user cancels", async () => {
    const testing = test();
    const { prompt } = (await (await send(API_PATHS.sshPrompt)).json()) as SshPromptState;
    await send(API_PATHS.sshPrompt, { id: prompt!.id });
    const { steps } = await testing;
    expect(steps.find(({ id }) => id === 'tunnel')).toMatchObject({
      status: 'failed',
      detail: expect.stringMatching(/cancel/i),
    });
  });
});

const settled = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 50 });

describe('System ssh on Windows', () => {
  it('is refused, naming why', async () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      await expect(
        openTunnel(
          { name: 'db', engine: 'postgresql', host: 'db', port: 5432, sshHost: 'x', sshAuth: 'system' },
          { timeoutMs: 1000, knownHosts: knownHostsFile('/nonexistent/k.json'), signal: new AbortController().signal },
        ),
      ).rejects.toThrow(/not available on Windows/);
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  });
});

describe.skipIf(process.platform === 'win32')('System ssh when the server ends', () => {
  /** A real node process that opens the tunnel through an ssh that signs in with no question and keeps its master until killed. */
  async function startServer(root: string) {
    writeFileSync(
      join(root, 'ssh'),
      `#!/bin/sh
for a in "$@"; do
  case "$a" in -G) exit 0;; -V) echo "OpenSSH_9.0p1" >&2; exit 0;; -M) master=1;; check) check=1;; esac
  [ "$prev" = "-S" ] && sock="$a"
  prev="$a"
done
[ -n "$check" ] && { [ -e "$sock" ] && exit 0; exit 255; }
[ -z "$master" ] && exec cat
: > "$sock"
while :; do sleep 0.1; done
`,
      { mode: 0o755 },
    );
    const script = join(root, 'run.mts');
    writeFileSync(
      script,
      `import { openSystemTunnel } from '${join(import.meta.dirname, '../src/systemSsh.ts')}';
await openSystemTunnel('x', { timeoutMs: 20000, signal: new AbortController().signal, sshPath: '${join(root, 'ssh')}', knownHosts: undefined as never });
console.log('ready');
setInterval(() => {}, 1000);
`,
    );
    const child = spawn(process.execPath, ['--import', 'tsx', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve());
      child.once('exit', () => reject(new Error('ended before it was signed in')));
    });
    const lines = () =>
      execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' })
        .split('\n')
        .filter((line) => line.includes(join(root, 'ssh')) && line.includes(' -M '));
    const masters = () => lines().map((line) => Number(line.trim().split(/\s+/)[0]));
    // Only this server's folder: other tests of the run make their own in /tmp meanwhile. Found from its master's -S socket.
    const own = lines().map((line) => dirname(/ -S (\S+)/.exec(line)?.[1] ?? '')).filter((dir) => dir.includes('agentable-ssh-'));
    const folders = () => own.filter((dir) => existsSync(dir));
    return { child, folders, masters };
  }

  it.each(['SIGTERM', 'SIGINT'] as const)('kills the master and removes its folder on %s', async (signal) => {
    const root = mkdtempSync(join(tmpdir(), 'agentable-exit-'));
    try {
      const { child, folders } = await startServer(root);
      expect(folders()).toHaveLength(1);
      const closed = new Promise((resolve) => child.once('exit', (code, by) => resolve(by ?? code)));
      child.kill(signal);
      // Ended by the signal as it would have been, and nothing is left behind.
      expect(await closed).toBe(signal);
      await settled(() => expect(folders()).toEqual([]));
      await settled(() => expect(execFileSync('ps', ['-axo', 'args'], { encoding: 'utf8' })).not.toContain(join(root, 'ssh')));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('ends the master and removes its folder when the server is killed with SIGKILL', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agentable-exit-'));
    let master: number | undefined;
    try {
      const { child, folders, masters } = await startServer(root);
      expect(folders()).toHaveLength(1);
      [master] = masters();
      expect(master).toBeGreaterThan(0);
      const closed = new Promise((resolve) => child.once('exit', (code, by) => resolve(by ?? code)));
      child.kill('SIGKILL');
      expect(await closed).toBe('SIGKILL');
      // No handler ran: a watcher the master was started with notices the server is gone.
      await vi.waitFor(() => expect(folders()).toEqual([]), { timeout: 8000, interval: 100 });
      await vi.waitFor(() => expect(masters()).toEqual([]), { timeout: 8000, interval: 100 });
      await settled(() => expect(execFileSync('ps', ['-axo', 'args'], { encoding: 'utf8' })).not.toContain(join(root, 'ssh')));
    } finally {
      if (master) try { process.kill(master); } catch { /* already gone */ }
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);
});

describe('LocalForward reading', () => {
  const real = `localforward 33071 [pg]:5432
localforward [::1]:33072 [fe80::1]:5433
localforward [127.0.0.1]:33073 [h2]:1
localforward [localhost]:33074 h3:2
`;
  const forwards = parseLocalForwards(real);

  it('parses the forms ssh -G prints', () => {
    expect(forwards).toEqual([
      { bind: '', port: 33071, host: 'pg', targetPort: 5432 },
      { bind: '::1', port: 33072, host: 'fe80::1', targetPort: 5433 },
      { bind: '127.0.0.1', port: 33073, host: 'h2', targetPort: 1 },
      { bind: 'localhost', port: 33074, host: 'h3', targetPort: 2 },
    ]);
  });

  it('rewrites a local name on a forward port, and leaves the rest', () => {
    expect(throughForward(forwards, 'localhost', 33071)).toEqual({ host: 'pg', port: 5432 });
    expect(throughForward(forwards, '::1', 33072)).toEqual({ host: 'fe80::1', port: 5433 });
    expect(throughForward(forwards, '127.0.0.1', 33074)).toEqual({ host: 'h3', port: 2 });
    expect(throughForward(forwards, 'localhost', 5432)).toEqual({ host: 'localhost', port: 5432 });
    expect(throughForward(forwards, 'db.internal', 33071)).toEqual({ host: 'db.internal', port: 33071 });
  });
});
