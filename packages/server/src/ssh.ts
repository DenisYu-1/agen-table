import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { SshAuth, SshHostKey } from '@agentable/shared';
import ssh2 from 'ssh2';
import { checkFile } from './drivers/file.ts';
import type { ServerTarget } from './drivers/driver.ts';
import { openSystemTunnel } from './systemSsh.ts';
import type { Tunnel, TunnelOptions } from './tunnel.ts';

export type { Tunnel, TunnelOptions };

/** The tunnel stopped at the server's host key. */
export class HostKeyError extends Error {
  readonly hostKey: SshHostKey;
  constructor(hostKey: SshHostKey) {
    const { host, port, previous } = hostKey;
    super(
      previous
        ? `the host key of ${host}:${port} has changed, so nothing was sent to it`
        : `the host key of ${host}:${port} is not known yet, so nothing was sent to it`,
    );
    this.hostKey = hostKey;
  }
}

/** The content of a private key file; a throw names the file and what is wrong with it. */
function readKey(path: string): Buffer {
  try {
    checkFile(path);
    return readFileSync(path);
  } catch (error) {
    throw new Error(`private key ${path}: ${(error as Error).message}`, { cause: error });
  }
}

/** Whether the key file cannot be used without a passphrase. One that cannot be read is told by the test. */
export function needsPassphrase(path: string): boolean {
  try {
    const parsed = ssh2.utils.parseKey(readKey(path));
    return parsed instanceof Error && /no passphrase/i.test(parsed.message);
  } catch {
    return false;
  }
}

/** How to prove who we are. Throws, before anything is sent, when what that takes is not there. */
function credentials(auth: SshAuth, keyPath: string | undefined, secret: string | undefined): ssh2.ConnectConfig {
  if (auth === 'password') return { password: secret ?? '' };
  if (auth === 'agent') {
    const agent = process.env.SSH_AUTH_SOCK;
    if (!agent) throw new Error('no SSH agent is running: SSH_AUTH_SOCK is not set');
    return { agent };
  }
  const privateKey = readKey(keyPath!);
  const parsed = ssh2.utils.parseKey(privateKey, secret);
  if (parsed instanceof Error) throw new Error(`private key ${keyPath}: ${parsed.message}`);
  return { privateKey, passphrase: secret };
}

/** The name of the key's algorithm, which its encoding starts with. */
const typeOf = (key: Buffer) => key.subarray(4, 4 + key.readUInt32BE(0)).toString();

/** Signs in to the Connection's SSH server, if its host key is one the user has accepted. */
export function openTunnel(
  { sshHost, sshPort, sshUser, sshAuth, sshKey, sshPath }: ServerTarget,
  options: TunnelOptions,
): Promise<Tunnel> {
  const { secret, timeoutMs, knownHosts, trustHostKey, signal } = options;
  // `ssh` owns the host key and everything else about signing in.
  if (sshAuth === 'system') return openSystemTunnel(sshHost!, { ...options, ...(sshPath && { sshPath }) });
  signal.throwIfAborted();
  const host = sshHost!;
  const port = sshPort!;
  const client = new ssh2.Client();
  return new Promise((resolve, reject) => {
    let refused: Error | undefined;
    /** Before anything is sent to the server but the key exchange. */
    const hostVerifier = (key: Buffer) => {
      try {
        const fingerprint = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
        const previous = knownHosts.find(host, port);
        if (previous === fingerprint) return true;
        if (trustHostKey === fingerprint) {
          knownHosts.trust(host, port, fingerprint);
          return true;
        }
        refused = new HostKeyError({ host, port, type: typeOf(key), fingerprint, ...(previous && { previous }) });
      } catch (error) {
        refused = error as Error;
      }
      return false;
    };
    client.once('ready', () =>
      resolve({
        open: (to, toPort) =>
          new Promise((opened, failed) =>
            client.forwardOut('127.0.0.1', 0, to, toPort, (error, stream) =>
              error ? failed(new Error(`the SSH server could not reach ${to}:${toPort}: ${error.message}`)) : opened(stream),
            ),
          ),
        close: () => void client.end(),
      }),
    );
    // Kept for the whole life of the client: an error without a listener would end the process.
    client.on('error', (error) => reject(refused ?? error));
    const config = {
      host,
      port,
      username: sshUser!,
      readyTimeout: timeoutMs,
      hostVerifier,
      ...credentials(sshAuth!, sshKey, secret),
    };
    const abort = () => void client.destroy();
    signal.addEventListener('abort', abort);
    client.once('close', () => {
      signal.removeEventListener('abort', abort);
      // Closed before it was ready: by an error, or aborted.
      reject(refused ?? new Error('the SSH server closed the connection'));
    });
    client.connect(config);
  });
}
