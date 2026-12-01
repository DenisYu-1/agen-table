import { versionedFile } from './jsonFile.ts';

const VERSION = 1;

/** `{ "version": 1, "hosts": { "<host>:<port>": "SHA256:…" } }`. */
interface Data {
  version: number;
  hosts: Record<string, string>;
}

/** The SSH host keys the user has accepted. A file that is wrong throws, and is left as it is. */
export function knownHostsFile(path: string) {
  const file = versionedFile<Data>(
    path,
    () => ({ version: VERSION, hosts: {} }),
    ({ hosts }) => typeof hosts === 'object' && hosts !== null,
  );
  const nameOf = (host: string, port: number) => `${host.toLowerCase()}:${port}`;

  return {
    /** The fingerprint accepted for this SSH server, if any. */
    find: (host: string, port: number): string | undefined => file.read().hosts[nameOf(host, port)],
    trust(host: string, port: number, fingerprint: string) {
      const data = file.read();
      file.write({ ...data, hosts: { ...data.hosts, [nameOf(host, port)]: fingerprint } });
    },
  };
}

export type KnownHosts = ReturnType<typeof knownHostsFile>;
