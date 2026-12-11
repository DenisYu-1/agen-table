import { createHash } from 'node:crypto';
import {
  isBelow,
  safetyOf,
  TLS_MODES,
  type ConnectionInput,
  type ConnectionRef,
  type TlsMode,
} from '@agentable/shared';
import type { SecretStore } from './secrets.ts';

/** The database password, and the SSH tunnel's own two secrets. Each has its own key. */
export type SecretKind = 'password' | 'ssh-password' | 'ssh-passphrase';

/**
 * Where a secret goes, and how. It is bound to this, and sent nowhere else unless the user approves it. With a
 * tunnel, the database's host and port mean what the SSH server makes of them, so that server is part of it.
 */
interface Endpoint {
  host: string;
  port: number;
  sshHost?: string;
  sshPort?: number;
  /** Who it signs in. */
  user?: string;
  /** For the database password: how the way there is protected. A stricter one will do, a weaker one not. */
  tlsMode?: TlsMode;
}

/** What is kept under a Connection's key: the secret and the endpoint it was saved for, as JSON. */
type Kept = Endpoint & { password: string };

const NONE_KEPT: Record<SecretKind, string> = {
  password: 'No password is kept for this connection on this machine. It is kept once it signs in.',
  'ssh-password': 'No SSH password is kept for this connection on this machine. It is kept once it signs in.',
  'ssh-passphrase':
    'The private key is protected by a passphrase, and none is kept on this machine. It is kept once it works.',
};

/**
 * The saved Connection a secret belongs to: its id, and the Project whose file it is in. The id alone is not
 * enough: it is whatever a Project file says it is, so it could name another's.
 */
export type Owner = ConnectionRef;

// A Personal one ends in its kind, a Project's in `]`: neither can be made to look like the other.
const keyOf = ({ id, project }: Owner, kind: SecretKind) =>
  project === undefined ? `${id}:${kind}` : JSON.stringify([project, id, kind]);
const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

function endpointOf(target: ConnectionInput, kind: SecretKind): Endpoint {
  if (target.engine === 'sqlite') throw new Error('a file has no password');
  const { host, port, user, sshHost, sshPort, sshUser } = target;
  if (kind !== 'password') return { host: sshHost!, port: sshPort!, user: sshUser };
  const { tlsMode } = safetyOf(target);
  return { host, port, user, tlsMode, ...(sshHost && { sshHost, sshPort }) };
}

const said = ({ host, port, sshHost, sshPort, user }: Endpoint) =>
  `${host}:${port}${sshHost ? ` through ${sshHost}:${sshPort}` : ''}${user ? ` as ${user}` : ''}`;

/** Why a secret kept for `kept` is not to be sent to `asked` without asking, if it is not. */
function refusal(kept: Endpoint, asked: Endpoint): string | undefined {
  if (said(kept) !== said(asked)) {
    return `The password was saved for ${said(kept)}, so it is not sent to ${said(asked)}.`;
  }
  if (isBelow(TLS_MODES, asked.tlsMode!, kept.tlsMode!)) {
    return `The password was saved for TLS mode ${kept.tlsMode}, so it is not sent with ${asked.tlsMode}.`;
  }
  return undefined;
}

/** Whether a secret saved for the one is bound to just what one for the other would be. */
export const boundAlike = (a: ConnectionInput, b: ConnectionInput, kind: SecretKind) =>
  a.engine !== 'sqlite' && JSON.stringify(endpointOf(a, kind)) === JSON.stringify(endpointOf(b, kind));

/** Which secret the Connection's tunnel signs in with, if it takes one. */
export function sshSecretOf(connection: ConnectionInput): SecretKind | undefined {
  if (connection.engine === 'sqlite' || !connection.sshHost || connection.sshAuth === 'agent' || connection.sshAuth === 'system') return undefined;
  return connection.sshAuth === 'key' ? 'ssh-passphrase' : 'ssh-password';
}

/** The secrets that may be kept for the Connection. */
export function secretsKeptBy(connection: ConnectionInput): SecretKind[] {
  if (connection.engine === 'sqlite') return [];
  const ssh = connection.sshAskSecret ? undefined : sshSecretOf(connection);
  return [...(connection.askPassword ? [] : ['password' as const]), ...(ssh ? [ssh] : [])];
}

/** The passwords of saved Connections. A secret store that throws is a keychain that is not there. */
export function passwordsIn(secrets: SecretStore) {
  /** Runs a change; what comes back says why it did not happen, for the user. */
  const attempt = async (failed: string, change: () => Promise<void>): Promise<string | undefined> => {
    try {
      await change();
      return undefined;
    } catch (error) {
      return `${failed} (${why(error)}).`;
    }
  };

  return {
    /**
     * The secret to sign in with when none was typed, or why the user has to type it. `missing`: because none
     * is kept, so the one they type may be. `approval`: one is kept, but for elsewhere; handed back as
     * `approved`, it is answered after all.
     */
    async find(
      owner: Owner | undefined,
      target: ConnectionInput,
      kind: SecretKind = 'password',
      approved?: string,
    ): Promise<{ password?: string; needed?: string; missing?: true; approval?: string }> {
      if (target.engine === 'sqlite') return {};
      if (kind === 'password' ? target.askPassword : target.sshAskSecret) {
        return { needed: 'This connection asks for the password every time.' };
      }
      if (owner === undefined) return {};
      let text;
      try {
        text = await secrets.get(keyOf(owner, kind));
      } catch (error) {
        return { needed: `The system keychain cannot be used, so no password is kept (${why(error)}).` };
      }
      if (text === undefined) {
        return { needed: NONE_KEPT[kind], missing: true };
      }
      const kept = JSON.parse(text) as Kept;
      const { password, ...savedFor } = kept;
      const asked = endpointOf(target, kind);
      const needed = refusal(savedFor, asked);
      if (!needed) return { password };
      const approval = createHash('sha256')
        .update(JSON.stringify([keyOf(owner, kind), savedFor, asked]))
        .digest('base64url');
      return approved === approval ? { password } : { needed, approval };
    },
    save(owner: Owner, target: ConnectionInput, password: string, kind: SecretKind = 'password') {
      const kept: Kept = { password, ...endpointOf(target, kind) };
      return attempt('The password was not saved, so you will be asked when you connect', () =>
        secrets.set(keyOf(owner, kind), JSON.stringify(kept)),
      );
    },
    remove(owner: Owner, kind: SecretKind = 'password') {
      return attempt('A password saved earlier may still be in the system keychain', () =>
        secrets.delete(keyOf(owner, kind)),
      );
    },
    /**
     * The same secret, bound to the same endpoint: for a duplicate, and with `into` for another Store's
     * keychain.
     */
    copy(from: Owner, to: Owner, kind: SecretKind = 'password', into = secrets) {
      return attempt('The password was not copied', async () => {
        const text = await secrets.get(keyOf(from, kind));
        if (text !== undefined) await into.set(keyOf(to, kind), text);
      });
    },
    /** For a Connection stored somewhere else from now on. What was not copied stays where it was. */
    move(from: Owner, to: Owner, kind: SecretKind = 'password') {
      return attempt('The password was not moved', async () => {
        const text = await secrets.get(keyOf(from, kind));
        if (text === undefined) return;
        await secrets.set(keyOf(to, kind), text);
        await secrets.delete(keyOf(from, kind));
      });
    },
  };
}
