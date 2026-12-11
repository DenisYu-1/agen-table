import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import type { Tunnel, TunnelOptions } from './tunnel.ts';

const MIN_VERSION = [8, 4] as const;

/**
 * The environment `ssh` runs in. The one place to add what ssh needs to ask the user without a terminal
 * (`SSH_ASKPASS`, `SSH_ASKPASS_REQUIRE`, `SSH_ASKPASS_PROMPT`).
 */
function sshEnv(): NodeJS.ProcessEnv {
  return { ...process.env };
}

/** Runs `ssh` with no terminal of its own: stdin and stdout are the caller's, stderr is kept for the error. */
function runSsh(path: string, args: string[]) {
  const child = spawn(path, args, { env: sshEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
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

/** The version of `ssh`, or a throw naming the path that did not start. */
async function checkVersion(path: string): Promise<void> {
  const { child, stderr } = runSsh(path, ['-V']);
  const started = await new Promise<Error | number | null>((resolve) => {
    child.once('error', resolve);
    child.once('close', resolve);
  });
  if (started instanceof Error) throw new Error(`could not start ssh (${path}): ${started.message}`);
  const found = /OpenSSH_(\d+)\.(\d+)/.exec(stderr());
  if (!found) throw new Error(`${path} is not OpenSSH: -V said "${stderr()}"`);
  const [major, minor] = [Number(found[1]), Number(found[2])];
  if (major < MIN_VERSION[0] || (major === MIN_VERSION[0] && minor < MIN_VERSION[1])) {
    throw new Error(`system ssh needs OpenSSH ${MIN_VERSION.join('.')} or newer; ${path} is ${major}.${minor}`);
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A tunnel made of the system `ssh`: one ControlMaster that signs in, and a `-W` process per stream. */
export async function openSystemTunnel(
  alias: string,
  { timeoutMs, signal, sshPath = 'ssh', sshArgs = [] }: TunnelOptions,
): Promise<Tunnel> {
  signal.throwIfAborted();
  if (process.platform === 'win32') {
    throw new Error('system ssh is not available on Windows: its OpenSSH has no ControlMaster');
  }
  await checkVersion(sshPath);
  signal.throwIfAborted();

  // Short, as socket paths are limited (about 104 characters on macOS); /tmp rather than a long per-user one.
  const folder = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'agentable-ssh-'));
  const socket = join(folder, 'm');
  const common = [...sshArgs, '-o', 'ClearAllForwardings=yes', '-S', socket];
  const master = runSsh(sshPath, [
    ...common,
    '-M',
    '-N',
    '-o',
    `ConnectTimeout=${Math.max(1, Math.ceil(timeoutMs / 1000))}`,
    alias,
  ]);
  const streams = new Set<ChildProcess>();
  let closing: Promise<void> | undefined;

  const cleanup = () => {
    process.off('exit', cleanup);
    signal.removeEventListener('abort', cleanup);
    for (const child of [master.child, ...streams]) child.kill();
    rmSync(folder, { recursive: true, force: true });
  };
  // The master outlives a server that ends without closing it.
  process.on('exit', cleanup);
  signal.addEventListener('abort', cleanup);

  let exited = false;
  master.child.once('close', () => (exited = true));
  const deadline = Date.now() + timeoutMs;
  try {
    for (;;) {
      if (exited) throw new Error(explain(sshPath, master.stderr()));
      signal.throwIfAborted();
      if (Date.now() > deadline) throw new Error(`ssh did not sign in to ${alias} in time`);
      const check = runSsh(sshPath, [...common, '-O', 'check', alias]);
      const code = await new Promise((resolve) => {
        check.child.once('error', () => resolve(-1));
        check.child.once('close', resolve);
      });
      if (code === 0) break;
      await wait(100);
    }
  } catch (error) {
    cleanup();
    if (signal.aborted) throw signal.reason;
    throw error;
  }

  return {
    open(host, port) {
      const { child, stderr } = runSsh(sshPath, [...common, '-W', `${host}:${port}`, alias]);
      streams.add(child);
      const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
      child.once('close', (code) => {
        streams.delete(child);
        if (code) stream.destroy(new Error(`the SSH server could not reach ${host}:${port}: ${explain(sshPath, stderr())}`));
      });
      stream.once('close', () => child.kill());
      return Promise.resolve(stream);
    },
    close() {
      closing ??= (async () => {
        const exit = runSsh(sshPath, [...common, '-O', 'exit', alias]);
        await new Promise((resolve) => {
          exit.child.once('error', resolve);
          exit.child.once('close', resolve);
        });
        cleanup();
      })();
    },
  };
}
