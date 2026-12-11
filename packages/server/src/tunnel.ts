import type { Duplex } from 'node:stream';
import type { KnownHosts } from './knownHosts.ts';
import type { SshPrompts } from './sshPrompts.ts';

/** A signed in SSH connection that carries streams to what the SSH server can reach. */
export interface Tunnel {
  /** A new stream to `host:port`, as the SSH server sees them. */
  open(host: string, port: number): Promise<Duplex>;
  close(): void;
}

export interface TunnelOptions {
  /** The key's passphrase or the SSH password, as `sshAuth` says. */
  secret?: string;
  timeoutMs: number;
  knownHosts: KnownHosts;
  /** A fingerprint the user has just accepted. */
  trustHostKey?: string;
  /** Aborted, it ends the tunnel, signed in or still on its way. */
  signal: AbortSignal;
  /** System ssh: the `ssh` to run, from `PATH` when left out. */
  sshPath?: string;
  /** System ssh: arguments ahead of the rest, such as `-F <config>`. */
  sshArgs?: string[];
  /** System ssh: where its questions go; left out, a secret it asks for is refused. */
  prompts?: SshPrompts;
}
