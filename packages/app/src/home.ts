import type { Connection, HomeEntry, ProjectConnections, Tier } from '@agentable/shared';

/** A Connection as the home page shows it: where it is, and what is remembered of it. */
export interface Item {
  key: string;
  connection: Connection;
  /** The Project it is in; left out, it is a Personal connection. */
  project?: ProjectConnections;
  entry?: HomeEntry;
}

/**
 * The database a Connection is on by itself, or its file. A PostgreSQL one that names none is on the user's;
 * a MySQL or MariaDB one that names none is on none.
 */
export function databaseOf({ connection }: Item): string | undefined {
  if (connection.engine === 'sqlite') return connection.file.split(/[/\\]/).at(-1);
  return connection.database || (connection.engine === 'postgresql' ? connection.user : undefined);
}

/** What the aside narrows the Connections to: one thing at a time, as in the design. Search comes on top. */
export type Filter =
  | { view: 'all' | 'recent' | 'pinned' }
  /** A Project's path, or '' for this machine. */
  | { project: string }
  | { tier: Tier };

/** An id may be the same in two Projects, as in two clones of one. */
export const keyOf = (id: string, project?: string) => JSON.stringify([id, project ?? '']);

/** Where the database is: `host:port/database`, or the file. */
export const address = (connection: Connection) =>
  connection.engine === 'sqlite'
    ? connection.file
    : `${connection.host}:${connection.port}${connection.database ? `/${connection.database}` : ''}`;

/** The Connection as a URL, which never has a password. */
export function urlOf(connection: Connection) {
  if (connection.engine === 'sqlite') return `sqlite:${connection.file}`;
  const { engine, user, host, port, database } = connection;
  const scheme = engine === 'postgresql' ? 'postgres' : engine;
  const server = host.includes(':') ? `[${host}]` : host;
  return `${scheme}://${user ? `${user}@` : ''}${server}:${port}${database ? `/${database}` : ''}`;
}

/** The SSH server of its tunnel, if it has one. */
export const sshHostOf = (connection: Connection) => (connection.engine === 'sqlite' ? undefined : connection.sshHost);

const UNITS = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
] as const;
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** How long ago, in words: `2 hours ago`, `yesterday`. */
export function ago(time: string) {
  const seconds = (Date.now() - Date.parse(time)) / 1000;
  const unit = UNITS.find(([, length]) => seconds >= length);
  return unit ? relative.format(-Math.floor(seconds / unit[1]), unit[0]) : 'just now';
}
