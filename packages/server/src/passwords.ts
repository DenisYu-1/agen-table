import type { SecretStore } from './secrets.ts';

/** Where a password goes. It is bound to this, and sent nowhere else without being typed again. */
interface Endpoint {
  host: string;
  port: number;
}

/** What is kept under a Connection's key: the password and the endpoint it was saved for, as JSON. */
type Kept = Endpoint & { password: string };

const keyOf = (id: string) => `${id}:password`;
const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
     * The password to sign in with when none was typed, or why the user has to type it. `missing`: because none
     * is kept, so the one they type may be.
     */
    async find(
      id: string | undefined,
      { host, port, askPassword }: Endpoint & { askPassword?: boolean },
    ): Promise<{ password?: string; needed?: string; missing?: true }> {
      if (askPassword) return { needed: 'This connection asks for the password every time.' };
      if (id === undefined) return {};
      let text;
      try {
        text = await secrets.get(keyOf(id));
      } catch (error) {
        return { needed: `The system keychain cannot be used, so no password is kept (${why(error)}).` };
      }
      if (text === undefined) {
        const needed = 'No password is kept for this connection on this machine. It is kept once it signs in.';
        return { needed, missing: true };
      }
      const kept = JSON.parse(text) as Kept;
      if (kept.host !== host || kept.port !== port) {
        return { needed: `The password was saved for ${kept.host}:${kept.port}, so it is not sent to ${host}:${port}.` };
      }
      return { password: kept.password };
    },
    save(id: string, { host, port }: Endpoint, password: string) {
      const kept: Kept = { password, host, port };
      return attempt('The password was not saved, so you will be asked when you connect', () =>
        secrets.set(keyOf(id), JSON.stringify(kept)),
      );
    },
    remove(id: string) {
      return attempt('A password saved earlier may still be in the system keychain', () => secrets.delete(keyOf(id)));
    },
    /** For a duplicate: the same password, bound to the same endpoint. */
    copy(from: string, to: string) {
      return attempt('The password was not copied', async () => {
        const text = await secrets.get(keyOf(from));
        if (text !== undefined) await secrets.set(keyOf(to), text);
      });
    },
  };
}
