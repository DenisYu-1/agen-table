import type { ConnectionInput } from '@agentable/shared';
import type { SecretStore } from './secrets.ts';

/** The database password, and the SSH tunnel's own two secrets. Each has its own key. */
export type SecretKind = 'password' | 'ssh-password' | 'ssh-passphrase';

/**
 * Where a secret goes. It is bound to this, and sent nowhere else without being typed again. With a tunnel,
 * the database's host and port mean what the SSH server makes of them, so that server is part of it.
 */
interface Endpoint {
  host: string;
  port: number;
  sshHost?: string;
  sshPort?: number;
}

/** What is kept under a Connection's key: the secret and the endpoint it was saved for, as JSON. */
type Kept = Endpoint & { password: string };

const NONE_KEPT: Record<SecretKind, string> = {
  password: 'No password is kept for this connection on this machine. It is kept once it signs in.',
  'ssh-password': 'No SSH password is kept for this connection on this machine. It is kept once it signs in.',
  'ssh-passphrase':
    'The private key is protected by a passphrase, and none is kept on this machine. It is kept once it works.',
};

const keyOf = (id: string, kind: SecretKind) => `${id}:${kind}`;
const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

function endpointOf(target: ConnectionInput, kind: SecretKind): Endpoint {
  if (target.engine === 'sqlite') throw new Error('a file has no password');
  const { host, port, sshHost, sshPort } = target;
  if (kind !== 'password') return { host: sshHost!, port: sshPort! };
  return { host, port, ...(sshHost && { sshHost, sshPort }) };
}

const said = ({ host, port, sshHost, sshPort }: Endpoint) =>
  `${host}:${port}${sshHost ? ` through ${sshHost}:${sshPort}` : ''}`;

/** Which secret the Connection's tunnel signs in with, if it takes one. */
export function sshSecretOf(connection: ConnectionInput): SecretKind | undefined {
  if (connection.engine === 'sqlite' || !connection.sshHost || connection.sshAuth === 'agent') return undefined;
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
     * is kept, so the one they type may be.
     */
    async find(
      id: string | undefined,
      target: ConnectionInput,
      kind: SecretKind = 'password',
    ): Promise<{ password?: string; needed?: string; missing?: true }> {
      if (target.engine === 'sqlite') return {};
      if (kind === 'password' ? target.askPassword : target.sshAskSecret) {
        return { needed: 'This connection asks for the password every time.' };
      }
      if (id === undefined) return {};
      let text;
      try {
        text = await secrets.get(keyOf(id, kind));
      } catch (error) {
        return { needed: `The system keychain cannot be used, so no password is kept (${why(error)}).` };
      }
      if (text === undefined) {
        return { needed: NONE_KEPT[kind], missing: true };
      }
      const kept = JSON.parse(text) as Kept;
      const asked = endpointOf(target, kind);
      if (said(kept) !== said(asked)) {
        return { needed: `The password was saved for ${said(kept)}, so it is not sent to ${said(asked)}.` };
      }
      return { password: kept.password };
    },
    save(id: string, target: ConnectionInput, password: string, kind: SecretKind = 'password') {
      const kept: Kept = { password, ...endpointOf(target, kind) };
      return attempt('The password was not saved, so you will be asked when you connect', () =>
        secrets.set(keyOf(id, kind), JSON.stringify(kept)),
      );
    },
    remove(id: string, kind: SecretKind = 'password') {
      return attempt('A password saved earlier may still be in the system keychain', () =>
        secrets.delete(keyOf(id, kind)),
      );
    },
    /** For a duplicate: the same secret, bound to the same endpoint. */
    copy(from: string, to: string, kind: SecretKind = 'password') {
      return attempt('The password was not copied', async () => {
        const text = await secrets.get(keyOf(from, kind));
        if (text !== undefined) await secrets.set(keyOf(to, kind), text);
      });
    },
  };
}
