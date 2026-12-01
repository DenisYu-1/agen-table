/** Reading a pasted connection URL, or a `DATABASE_URL`. Used by the app and the server alike. */
import { TLS_MODES, type ConnectionInput, type TlsSettings } from './index.ts';

export const DEFAULT_PORTS = { mysql: 3306, mariadb: 3306, postgresql: 5432 } as const;

/** Why a text was not read. The messages never repeat any of it: it may hold a password. */
const NOT_RECOGNISED = 'Not a URL we recognise yet. mysql://, mariadb://, postgres://, sqlite: and JDBC URLs work.';
const BAD_PERCENT = 'A % that is part of a name or password must be written %25.';
const ENCODE = 'Percent-encode @, #, / and ? in the user name and password: %40, %23, %2F and %3F.';

const fail = (message: string): never => {
  throw new Error(message);
};

function decode(text: string): string {
  let decoded;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    return fail(BAD_PERCENT);
  }
  return /\p{Cc}/u.test(decoded) ? fail('The URL has a control character in it.') : decoded;
}

export interface ParsedConnectionUrl {
  /** Named after the database. */
  connection: ConnectionInput;
  password?: string;
  /** Names, never values, of the parameters nothing was done with. */
  unused: string[];
  /** The URL as it may be shown: without the password. */
  redacted: string;
}

const SCHEMES = new Map<string, keyof typeof DEFAULT_PORTS>([
  ['mysql', 'mysql'],
  ['mariadb', 'mariadb'],
  ['postgres', 'postgresql'],
  ['postgresql', 'postgresql'],
]);

/** `a=b&c` as pairs. Not `URLSearchParams`, which takes a `+` in a password for a space. */
const parameters = (search: string): [string, string, string][] =>
  search
    .slice(1)
    .split('&')
    .filter(Boolean)
    .map((part) => {
      const [name = '', ...value] = part.split('=');
      return [decode(name), decode(value.join('=')), part];
    });

const isSecret = (name: string) => /password|pwd/i.test(name);

/** The text without the password before the host and without the parameters that hold one. */
function redact(text: string): string {
  const [before = '', ...rest] = text.split('?');
  // Up to the last "@" of what is before the path: an unencoded one may be part of the password.
  const bare = before.replace(/(\/\/)([^/#]*)@/, (_, slashes: string, userinfo: string) => {
    const user = userinfo.split(':')[0]!;
    return `${slashes}${user && `${user}@`}`;
  });
  const kept = parameters(`?${rest.join('?')}`).filter(([name]) => !isSecret(name));
  return kept.length ? `${bare}?${kept.map(([, , part]) => part).join('&')}` : bare;
}

/** What MySQL, MariaDB and their JDBC drivers call the modes, where that differs. */
const MODE_ALIASES = new Map([
  ['disabled', 'disable'],
  ['preferred', 'prefer'],
  ['required', 'require'],
  ['verify-identity', 'verify-full'],
  ['trust', 'require'],
]);

/** The TLS settings the parameters ask for. A parameter that took part is removed from `unused`. */
function tlsOf(
  query: [string, string, string][],
  unused: Set<string>,
  engine: keyof typeof DEFAULT_PORTS,
  jdbc: boolean,
): TlsSettings {
  // The drivers differ in how they write the names: `sslmode`, `sslMode`, `ssl-mode`, `ssl_mode`.
  const named = new Map(query.map(([name, value]) => [name.toLowerCase().replace(/[-_]/g, ''), { name, value }]));
  /** The value of the first of these that `accept` makes something of. */
  const take = <T>(keys: string[], accept: (value: string) => T | undefined): T | undefined => {
    for (const key of keys) {
      const found = named.get(key);
      const accepted = found && accept(found.value);
      if (found && accepted !== undefined) {
        unused.delete(found.name);
        return accepted;
      }
    }
    return undefined;
  };
  const flag = (...keys: string[]) =>
    take(keys, (value) => ({ true: true, false: false })[value.toLowerCase() as 'true' | 'false']);
  const path = (...keys: string[]) => take(keys, (value) => value || undefined);

  let tlsMode = take(['sslmode'], (value) => {
    const mode = value.toLowerCase().replaceAll('_', '-');
    return TLS_MODES.find((known) => known === (MODE_ALIASES.get(mode) ?? mode));
  });
  const ssl = flag('ssl', 'usessl');
  const required = flag('requiressl');
  if (!tlsMode && (ssl !== undefined || required)) {
    if (ssl === false && !required) tlsMode = 'disable';
    else if (engine === 'postgresql') tlsMode = jdbc ? 'verify-full' : 'require';
    // Never looser than the driver the URL was written for.
    else if (engine === 'mariadb' && jdbc) tlsMode = flag('trustservercertificate') ? 'require' : 'verify-full';
    else tlsMode = flag('verifyservercertificate') ? 'verify-ca' : 'require';
  }
  let tlsCa = path('sslrootcert', 'sslca', 'serversslcert');
  // libpq's word for the machine's own authorities, which also asks for the full check.
  if (tlsCa === 'system') {
    tlsCa = undefined;
    tlsMode ??= 'verify-full';
  }
  const tlsCert = path('sslcert');
  const tlsKey = path('sslkey');
  return {
    ...(tlsMode && { tlsMode }),
    ...(tlsCa && { tlsCa }),
    ...(tlsCert && { tlsCert }),
    ...(tlsKey && { tlsKey }),
  };
}

/** The path of a SQLite file, from what follows `sqlite:`. */
function sqliteFile(rest: string, jdbc: boolean): string {
  // JDBC takes the path as it is. A `sqlite://` URL encodes it, and has one slash or more too many.
  if (jdbc || !rest.startsWith('//')) return rest;
  return decode(rest.slice(2))
    .replace(/^\/+/, '/')
    .replace(/^\/(?=[a-z]:)/i, '');
}

/** Throws an `Error` whose message can be shown to the user. */
export function parseConnectionUrl(text: string): ParsedConnectionUrl {
  const trimmed = text.trim();
  if (trimmed.length > 4096) fail('The URL is too long.');
  // `URL` would silently drop a line break or a tab, and what is shown would not be what was read.
  if (/\p{Cc}/u.test(trimmed)) fail('The URL must be one line, with no control character in it.');
  const jdbc = /^jdbc:/i.test(trimmed);
  const bare = jdbc ? trimmed.slice('jdbc:'.length) : trimmed;

  if (/^sqlite:/i.test(bare)) {
    const [path = '', ...rest] = bare.slice('sqlite:'.length).split('?');
    const file = sqliteFile(path, jdbc);
    if (file === ':memory:') fail('A database in memory cannot be a connection.');
    const name = file.split(/[/\\]/).pop() || fail('The URL names no file.');
    const unused = parameters(`?${rest.join('?')}`).map(([parameter]) => parameter);
    return { connection: { name, engine: 'sqlite', file }, unused, redacted: redact(trimmed) };
  }

  const url = URL.canParse(bare) ? new URL(bare) : fail(NOT_RECOGNISED);
  const engine = SCHEMES.get(url.protocol.slice(0, -1)) ?? fail(NOT_RECOGNISED);
  // Only PostgreSQL's JDBC driver has a form without a host: `jdbc:postgresql:database`.
  const hostless = !bare.slice(url.protocol.length).startsWith('//');
  if (hostless && !(jdbc && engine === 'postgresql')) fail(NOT_RECOGNISED);
  // An unencoded character in a password ends the host early, and the rest of the password lands in here.
  if (url.hash || url.pathname.includes('@')) fail(ENCODE);

  // PostgreSQL's JDBC driver decodes parameters as a form does.
  const search = jdbc && engine === 'postgresql' ? url.search.replaceAll('+', '%20') : url.search;
  const pairs = parameters(search);
  if (pairs.some(([name]) => name.includes('@'))) fail(ENCODE);
  const query = new Map(pairs.map(([name, value]) => [name, value]));
  const unused = new Set(query.keys());
  unused.delete('user');
  unused.delete('password');

  const host = decode(url.hostname).replace(/^\[(.*)\]$/, '$1') || 'localhost';
  if (host.includes(',')) fail('Several hosts in one URL are not supported.');
  if (/[()=@\s]/.test(host)) fail('The host in this URL cannot be read.');
  const port = url.port ? Number(url.port) : DEFAULT_PORTS[engine];
  if (port === 0) fail('The port must be from 1 to 65535.');
  const user = query.get('user') || decode(url.username);
  const password = query.get('password') || decode(url.password);
  const database = decode(url.pathname.replace(/^\/|\/$/g, ''));
  if (database.includes('/')) fail('What follows the host is not the name of one database.');
  const tls = tlsOf(pairs, unused, engine, jdbc);
  return {
    connection: {
      name: database || host,
      engine,
      host,
      port,
      ...(user && { user }),
      ...(database && { database }),
      ...tls,
    },
    ...(password && { password }),
    unused: [...unused],
    redacted: redact(trimmed),
  };
}
