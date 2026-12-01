import { httpError, newerVersionError, readText, writeJson } from './jsonFile.ts';

const VERSION = 1;

/** `{ "version": 1, "hosts": { "<host>:<port>": "SHA256:…" } }`. */
interface Data {
  version: number;
  hosts: Record<string, string>;
}

/** The SSH host keys the user has accepted. A file that is wrong throws, and is left as it is. */
export function knownHostsFile(path: string) {
  const stored = (): Data => {
    const text = readText(path);
    if (text === undefined) return { version: VERSION, hosts: {} };
    let data: Partial<Data> | null = null;
    try {
      data = JSON.parse(text) as Partial<Data> | null;
    } catch {
      // Reported below.
    }
    if (typeof data?.version !== 'number' || typeof data.hosts !== 'object' || data.hosts === null) {
      throw httpError(409, `${path} is not valid and was left as it is`);
    }
    return data as Data;
  };
  const nameOf = (host: string, port: number) => `${host.toLowerCase()}:${port}`;

  return {
    /** The fingerprint accepted for this SSH server, if any. */
    find: (host: string, port: number): string | undefined => stored().hosts[nameOf(host, port)],
    trust(host: string, port: number, fingerprint: string) {
      const data = stored();
      if (data.version > VERSION) throw newerVersionError(path);
      writeJson(path, { ...data, hosts: { ...data.hosts, [nameOf(host, port)]: fingerprint } });
    },
  };
}

export type KnownHosts = ReturnType<typeof knownHostsFile>;
