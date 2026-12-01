/**
 * The Connections that a PhpStorm project's data sources describe. The files are untrusted. Passwords are not
 * read: the IDE keeps them elsewhere, and one written into a URL is dropped.
 */
import { resolve } from 'node:path';
import { parseConnectionUrl } from '@agentable/shared/connectionUrl';
import { inputOf, mapPaths } from './connections.ts';
import { projectReader, type Scan } from './importing.ts';
import { parseXml, type Element } from './xml.ts';

const SOURCES = '.idea/dataSources.xml';
const LOCAL = '.idea/dataSources.local.xml';
const SSH = '.idea/sshConfigs.xml';
const SUPPORTED = ['mysql', 'mariadb', 'postgres', 'postgresql', 'sqlite'];
const TLS_MODES = new Map([
  // What the IDE starts with.
  [undefined, 'require'],
  ['REQUIRE', 'require'],
  ['VERIFY_CA', 'verify-ca'],
  ['VERIFY_FULL', 'verify-full'],
]);
const SSH_AUTHS = new Map([
  // The IDE leaves out what it starts with.
  [undefined, 'password'],
  ['PASSWORD', 'password'],
  ['KEY_PAIR', 'key'],
  ['OPEN_SSH', 'agent'],
]);
const NO_TUNNEL = 'It goes through an SSH tunnel that could not be read here: set the tunnel up before connecting.';

export function scanPhpStorm(project: string, home: string): Scan {
  const scan: Scan = { found: [], skipped: [], problems: [] };
  const read = projectReader(project, scan.problems);
  const elements = (file: string, name: string) =>
    read(file, (text) => parseXml(text, file).filter((element) => element.name === name)) ?? [];

  const local = new Map(elements(LOCAL, 'data-source').map((source) => [source.attributes.uuid, source]));
  // Only the Project's: the IDE keeps the others in its own settings.
  const sshConfigs = new Map(elements(SSH, 'sshConfig').map(({ attributes }) => [attributes.id, attributes]));

  /** A path as the IDE writes it, or undefined when it uses a variable that only the IDE knows. */
  const pathOf = (written: string) => {
    const path = written
      .replace(/\$(PROJECT_DIR|ProjectFileDir|USER_HOME)\$/g, (_, name) => (name === 'USER_HOME' ? home : project))
      .replace(/^~(?=\/)/, () => home);
    return /\$\w+\$/.test(path) ? undefined : resolve(project, path);
  };

  /** The tunnel of a data source's SSH settings: undefined when it has none, null when it cannot be read. */
  const tunnelOf = (settings: Element[]) => {
    const wanted = settings.map((own) => child(own, 'ssh-properties')).find(Boolean);
    if (!wanted || textOf(wanted, 'enabled') !== 'true') return undefined;
    const config = sshConfigs.get(textOf(wanted, 'ssh-config-id') ?? '');
    if (!config) return null;
    const { host, port, username, authType, keyPath } = config;
    const sshAuth = SSH_AUTHS.get(authType);
    const sshKey = sshAuth === 'key' && keyPath ? pathOf(keyPath) : undefined;
    if (!host || !username || !sshAuth || (sshAuth === 'key' && !sshKey)) return null;
    return { sshHost: host, sshPort: Number(port ?? 22), sshUser: username, sshAuth, ...(sshKey && { sshKey }) };
  };

  /** The TLS settings the IDE was given, in place of what the URL says. */
  const tlsOf = (settings: Element[], notes: string[]) => {
    const ssl = settings.map((own) => child(own, 'ssl-config')).find(Boolean);
    if (!ssl || textOf(ssl, 'enabled') !== 'true') return {};
    const paths = [
      ['tlsCa', 'ca-cert'],
      ['tlsCert', 'client-cert'],
      ['tlsKey', 'client-key'],
    ].flatMap(([field, element]) => {
      const written = textOf(ssl, element!);
      if (!written) return [];
      const path = pathOf(written);
      if (!path) notes.push(`Not used: ${element}, which names a folder that only the IDE knows.`);
      return path ? [[field, path]] : [];
    });
    // A mode that is not known is held to the strictest.
    return { tlsMode: TLS_MODES.get(textOf(ssl, 'mode')) ?? 'verify-full', ...Object.fromEntries(paths) };
  };

  for (const source of elements(SOURCES, 'data-source')) {
    const { name, uuid } = source.attributes;
    const own = local.get(uuid);
    // The IDE writes a setting into the one file or the other.
    const settings = own ? [own, source] : [source];
    try {
      const url = textOf(source, 'jdbc-url');
      if (!url) throw new Error('No URL is set.');
      const scheme = /^(?:jdbc:)?([\w+-]{1,20}):/i.exec(url)?.[1]?.toLowerCase();
      if (scheme && !SUPPORTED.includes(scheme)) throw new Error(`The engine ${scheme} is not supported.`);
      // A password in the URL goes no further than this.
      const { connection, unused } = parseConnectionUrl(url);
      const notes = unused.length ? [`Not used: ${unused.join(', ')}.`] : [];
      const user = own && textOf(own, 'user-name');
      const tunnel = connection.engine === 'sqlite' ? undefined : tunnelOf(settings);
      if (tunnel === null) notes.push(NO_TUNNEL);
      const input = inputOf({
        ...connection,
        name: name || connection.name,
        ...(user && { user }),
        ...tlsOf(settings, notes),
        ...tunnel,
      });
      const pathsFound = mapPaths(input, (written) => {
        const path = pathOf(written);
        if (!path) throw new Error('A path in it names a folder that only the IDE knows.');
        return path;
      });
      scan.found.push({
        source: [SOURCES, ...(own ? [LOCAL] : []), ...(tunnel ? [SSH] : [])].join(', '),
        connection: pathsFound,
        ...(notes.length && { note: notes.join(' ') }),
      });
    } catch (error) {
      // None of these messages repeats what may be secret.
      scan.skipped.push({ source: SOURCES, reason: `${name ?? 'A data source'}: ${(error as Error).message}` });
    }
  }
  // What is written down twice is one thing to review.
  return { found: once(scan.found), skipped: once(scan.skipped), problems: scan.problems };
}

const once = <T>(all: T[]) => [...new Map(all.map((one) => [JSON.stringify(one), one])).values()];

const child = (element: Element, name: string) => element.children.find((one) => one.name === name);
const textOf = (element: Element, name: string) => child(element, name)?.text.trim() || undefined;
