import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { installAskpass, serveAskpass } from './askpass.ts';
import type { Tunnel, TunnelOptions } from './tunnel.ts';

const MIN_VERSION = [8, 4] as const;

type Askpass = { script: string; socket: string };

/**
 * The environment `ssh` runs in. With an askpass it asks the user through that, with no terminal:
 * `SSH_ASKPASS_REQUIRE=force` makes it use it, and it sets `SSH_ASKPASS_PROMPT` for each question.
 */
function sshEnv(askpass?: Askpass): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.SSH_ASKPASS_PROMPT;
  if (!askpass) return env;
  return { ...env, SSH_ASKPASS: askpass.script, SSH_ASKPASS_REQUIRE: 'force', AGENTABLE_ASKPASS_SOCKET: askpass.socket };
}

/** Runs `ssh` with no terminal of its own: stdin and stdout are the caller's, stderr is kept for the error. */
function runSsh(path: string, args: string[], askpass?: Askpass) {
  const child = spawn(path, args, { env: sshEnv(askpass), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  // Without a listener, a binary that is not there would end the process.
  child.on('error', () => {});
  return { child, stderr: () => stderr.trim() };
}

/** What `ssh` said, with what to do about the one thing the user can fix in a terminal. */
function explain(path: string, said: string): string {
  const message = said || `${path} ended without a reason`;
  return /host key verification failed/i.test(message) ? `${message}\nconnect once in a terminal first` : message;
}

/** Resolves once the child has ended: its exit code (null when a signal ended it), or the error that kept it from starting. */
const ended = (child: ChildProcess) =>
  new Promise<Error | number | null>((resolve) => {
    child.once('error', resolve);
    child.once('close', resolve);
  });

/** The version of `ssh`, or a throw naming the path that did not start. */
async function checkVersion(path: string): Promise<void> {
  const { child, stderr } = runSsh(path, ['-V']);
  const started = await ended(child);
  if (started instanceof Error) throw new Error(`could not start ssh (${path}): ${started.message}`);
  const found = /OpenSSH_(\d+)\.(\d+)/.exec(stderr());
  if (!found) throw new Error(`${path} is not OpenSSH: -V said "${stderr()}"`);
  const [major, minor] = [Number(found[1]), Number(found[2])];
  if (major < MIN_VERSION[0] || (major === MIN_VERSION[0] && minor < MIN_VERSION[1])) {
    throw new Error(`system ssh needs OpenSSH ${MIN_VERSION.join('.')} or newer; ${path} is ${major}.${minor}`);
  }
}

const LOCAL_NAMES = ['localhost', '127.0.0.1', '::1'];

/** A refused session on a local name usually means the user typed the local side of a forward. */
const refusedHint = (said: string, host: string) =>
  /session open refused/i.test(said) && LOCAL_NAMES.includes(host.toLowerCase())
    ? "\nthe host and port are read from the SSH server's side, not from this machine"
    : '';

export type LocalForward = { bind: string; port: number; host: string; targetPort: number };

/** The `localforward` lines of `ssh -G`: `[bind]:port` or `port`, then `[host]:port` (brackets are only sometimes there). */
export function parseLocalForwards(output: string): LocalForward[] {
  const address = /^(?:\[([^\]]*)\]|([^:\s]*)):(\d+)$/;
  const forwards: LocalForward[] = [];
  for (const line of output.split('\n')) {
    const [key, from, to] = line.trim().split(/\s+/);
    if (key?.toLowerCase() !== 'localforward' || !from || !to) continue;
    const source = /^\d+$/.test(from) ? ([from, '', '', from] as const) : address.exec(from);
    const target = address.exec(to);
    if (!source || !target) continue;
    forwards.push({
      bind: /^\d+$/.test(from) ? '' : (source[1] ?? source[2] ?? ''),
      port: Number(/^\d+$/.test(from) ? from : source[3]),
      host: target[1] ?? target[2] ?? '',
      targetPort: Number(target[3]),
    });
  }
  return forwards;
}

/** The LocalForwards the alias has, read with `ssh -G`: the master clears them, but the user's terminal ssh opens them. */
async function readLocalForwards(path: string, sshArgs: string[], alias: string): Promise<LocalForward[]> {
  const { child, stderr } = runSsh(path, [...sshArgs, '-G', '--', alias]);
  let out = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text));
  if ((await ended(child)) !== 0) throw new Error(explain(path, stderr()));
  return parseLocalForwards(out);
}

/** Where the forward that the user's own `ssh <alias>` opens at host:port leads, seen from the SSH server. */
export function throughForward(forwards: LocalForward[], host: string, port: number): { host: string; port: number } {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase();
  const found = forwards.find((forward) => {
    const bind = forward.bind.toLowerCase();
    const bindIsLocal = bind === '' || bind === '*' || LOCAL_NAMES.includes(bind);
    return forward.port === port && ((bindIsLocal && LOCAL_NAMES.includes(name)) || (bind !== '' && name === bind));
  });
  return found ? { host: found.host, port: found.targetPort } : { host, port };
}

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

/**
 * A process that outlives a server ended by SIGKILL or a crash, when no handler of ours runs: it polls the server, and once it is
 * gone ends the master and removes the folder. It ends by itself when the master does. Plain `sh` and `kill -0`: no dependency.
 */
function watchOrphan(master: ChildProcess, folder: string) {
  if (!master.pid) return;
  const script =
    'while kill -0 "$1" 2>/dev/null && kill -0 "$2" 2>/dev/null; do sleep 2; done; ' +
    'kill -0 "$1" 2>/dev/null || { kill "$2" 2>/dev/null; rm -rf "$3"; }';
  const watcher = spawn('/bin/sh', ['-c', script, 'sh', String(process.pid), String(master.pid), folder], {
    stdio: 'ignore',
    detached: true,
  });
  watcher.on('error', () => {});
  watcher.unref();
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A tunnel made of the system `ssh`: one ControlMaster that signs in, and a `-W` process per stream. */
export async function openSystemTunnel(
  alias: string,
  { timeoutMs, signal, sshPath = 'ssh', sshArgs = [], prompts }: TunnelOptions,
): Promise<Tunnel> {
  if (/^-|[\s\p{Cc}]/u.test(alias)) throw new Error('the SSH host must not start with - or contain spaces or control characters');
  signal.throwIfAborted();
  if (process.platform === 'win32') {
    throw new Error('system ssh is not available on Windows: its OpenSSH has no ControlMaster');
  }
  await checkVersion(sshPath);
  signal.throwIfAborted();

  const forwards = await readLocalForwards(sshPath, sshArgs, alias);
  signal.throwIfAborted();

  // Short, as socket paths are limited (about 104 characters on macOS); /tmp rather than a long per-user one.
  const folder = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'agentable-ssh-'));
  const socket = join(folder, 'm');
  const askpass = installAskpass(folder);
  const teardown = new AbortController();
  // What `ssh` asks the user is theirs to answer in their own time: it is not part of the sign-in time.
  let asking = 0;
  let askingSince = 0;
  let deadline = Date.now() + timeoutMs;
  let cancelled = false;
  const askpassServer = serveAskpass(askpass.socket, {
    prompts,
    closed: teardown.signal,
    onCancel: () => {
      cancelled = true;
      master.child.kill();
    },
    asking(change) {
      if (asking === 0) askingSince = Date.now();
      asking += change;
      if (asking === 0) deadline += Date.now() - askingSince;
    },
  });
  const common = [...sshArgs, '-o', 'ClearAllForwardings=yes', '-S', socket];
  const master = runSsh(
    sshPath,
    [...common, '-M', '-N', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '-o', `ConnectTimeout=${Math.max(1, Math.ceil(timeoutMs / 1000))}`, '--', alias],
    askpass,
  );
  watchOrphan(master.child, folder);
  const streams = new Set<ChildProcess>();
  let closing: Promise<void> | undefined;

  const cleanup = () => {
    process.off('exit', cleanup);
    for (const name of SIGNALS) process.off(name, onSignal);
    signal.removeEventListener('abort', cleanup);
    teardown.abort();
    askpassServer.close();
    for (const child of [master.child, ...streams]) child.kill();
    rmSync(folder, { recursive: true, force: true });
  };
  // Ended by a signal, `exit` is not emitted, and the master (a process of its own) would outlive the server.
  const onSignal = (name: NodeJS.Signals) => {
    cleanup();
    // With nobody else listening, our listener took away what the signal does by default: do it.
    if (process.listenerCount(name) === 0) process.kill(process.pid, name);
  };
  // The master outlives a server that ends without closing it.
  process.on('exit', cleanup);
  for (const name of SIGNALS) process.on(name, onSignal);
  signal.addEventListener('abort', cleanup);

  let exited = false;
  master.child.once('close', () => (exited = true));
  try {
    for (;;) {
      if (exited) throw new Error(cancelled ? `signing in to ${alias} was cancelled` : explain(sshPath, master.stderr()));
      signal.throwIfAborted();
      if (asking === 0 && Date.now() > deadline) throw new Error(`ssh did not sign in to ${alias} in time`);
      const check = runSsh(sshPath, [...common, '-O', 'check', '--', alias]);
      if ((await ended(check.child)) === 0) break;
      await wait(100);
    }
  } catch (error) {
    cleanup();
    if (signal.aborted) throw signal.reason;
    throw error;
  }

  return {
    open(host, port) {
      const via = throughForward(forwards, host, port);
      const target = `${via.host.includes(':') ? `[${via.host}]` : via.host}:${via.port}`;
      const { child, stderr } = runSsh(sshPath, [...common, '-W', target, '--', alias]);
      streams.add(child);
      // Ends only once the process has, so its error (read from stderr then) wins over a bare end of stdout.
      const readable = child.stdout.pipe(new PassThrough(), { end: false });
      // Not child.stdin itself: it closes as the process exits, and the stream would fail with a bare "Premature close" first.
      const writable = new PassThrough();
      writable.pipe(child.stdin);
      child.stdin.on('error', () => {});
      const stream = Duplex.from({ readable, writable });
      // Destroyed by whoever is done with it, which then has no use for the abort that says so.
      stream.on('error', () => {});
      child.once('close', (code) => {
        streams.delete(child);
        if (!code) readable.end();
        else stream.destroy(new Error(`the SSH server could not reach ${host}:${port}: ${explain(sshPath, stderr())}${refusedHint(stderr(), host)}`));
      });
      stream.once('close', () => child.kill());
      return Promise.resolve(stream);
    },
    close() {
      closing ??= (async () => {
        const exit = runSsh(sshPath, [...common, '-O', 'exit', '--', alias]);
        await ended(exit.child);
        cleanup();
      })();
    },
  };
}
