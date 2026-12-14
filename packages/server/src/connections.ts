import { randomUUID } from 'node:crypto';
import {
  COLORS,
  CONFIRM_WRITES,
  ENGINES,
  KEY_FILE_FIELDS,
  SERVER_ENGINES,
  SSH_AUTHS,
  TIERS,
  TLS_FILE_FIELDS,
  TLS_MODES,
  type Connection,
  type ConnectionInput,
  type SshSettings,
} from '@agentable/shared';
import { httpError, newerVersionError, readText, writeJson } from './jsonFile.ts';

const VERSION = 1;

/** The fields that hold a path on a machine. */
const PATH_FIELDS = ['file', ...KEY_FILE_FIELDS] as const;

/** The fields of a `ConnectionInput`, of any Engine. An edit replaces them as a whole. */
const SSH_FIELDS = ['sshHost', 'sshPort', 'sshUser', 'sshAuth', 'sshKey', 'sshPath', 'sshAskSecret'];
const SAFETY_FIELDS = ['tier', 'color', 'readOnly', 'confirmWrites'];
/**
 * Only what a time zone's name or offset is made of, and no quote: the name is written into the SQL that sets it
 * (`startSession`), which checks it again there.
 */
export const isTimeZoneName = (text: string) => /^[\w+\-:/]{1,64}$/.test(text);

const SESSION_FIELDS = ['comment', 'timeZone', 'rowsPerPage', 'statementTimeout', 'runOnConnect'];
const SERVER_FIELDS = ['host', 'port', 'user', 'database', 'askPassword', 'tlsMode', ...TLS_FILE_FIELDS, ...SSH_FIELDS];
const INPUT_FIELDS = ['name', 'engine', 'file', ...SERVER_FIELDS, ...SAFETY_FIELDS, ...SESSION_FIELDS];

type Fields = Record<string, unknown>;
type Data = { version?: number; connections: Connection[] };

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The one schema of what the user decides, for what a client sends and for what a file holds: the fields of
 * the Engine, trimmed, without the empty ones. Anything else in `value` is left out. Throws what is wrong.
 */
export function inputOf(value: unknown): ConnectionInput {
  if (!isObject(value)) throw new Error('a connection must be an object');
  const optional = (field: string): string | undefined => {
    const text = value[field];
    if (text === undefined) return undefined;
    if (typeof text !== 'string') throw new Error(`${field} must be text`);
    return text.trim() || undefined;
  };
  const required = (field: string) => {
    const text = optional(field);
    if (text === undefined) throw new Error(`${field} must not be empty`);
    return text;
  };
  /** One of `allowed`, or nothing when left out. */
  const choice = <T extends string>(field: string, allowed: readonly T[]): T | undefined => {
    const found = allowed.find((option) => option === value[field]);
    if (value[field] !== undefined && !found) throw new Error(`${field} must be one of ${allowed.join(', ')}`);
    return found;
  };
  const engine = ENGINES.find((engine) => engine === value.engine);
  if (!engine) throw new Error(`engine must be one of ${ENGINES.join(', ')}`);
  const name = required('name');
  const tier = choice('tier', TIERS);
  const color = choice('color', COLORS);
  const confirmWrites = choice('confirmWrites', CONFIRM_WRITES);
  const { readOnly } = value;
  if (readOnly !== undefined && typeof readOnly !== 'boolean') throw new Error('readOnly must be true or false');
  /** A whole number from 1 up, or nothing when left out. */
  const count = (field: string): number | undefined => {
    const number = value[field];
    if (number === undefined) return undefined;
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) {
      throw new Error(`${field} must be a whole number from 1 up`);
    }
    return number;
  };
  const timeZone = optional('timeZone');
  if (timeZone !== undefined && !isTimeZoneName(timeZone)) {
    throw new Error('timeZone must be the name or offset of a time zone, such as UTC or Europe/Berlin');
  }
  const settings = {
    comment: optional('comment'),
    timeZone,
    rowsPerPage: count('rowsPerPage'),
    statementTimeout: count('statementTimeout'),
    runOnConnect: optional('runOnConnect'),
  };
  const safety = {
    ...(tier && { tier }),
    ...(color && { color }),
    ...(readOnly !== undefined && { readOnly }),
    ...(confirmWrites && { confirmWrites }),
    ...Object.fromEntries(Object.entries(settings).filter(([, set]) => set !== undefined)),
  };
  if (!SERVER_ENGINES.some((server) => server === engine)) {
    return { name, engine: 'sqlite', file: required('file'), ...safety };
  }

  const portNumber = (field: string, port: unknown) => {
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`${field} must be a whole number from 1 to 65535`);
    }
    return port;
  };
  /** The tunnel's fields; without `sshHost` there is none, and the others are left out. */
  const ssh = (): SshSettings => {
    if (value.sshHost === undefined) return {};
    // An empty one is a tunnel that was asked for and is not filled in, not none.
    const sshHost = required('sshHost');
    if (/^-|[\s\p{Cc}]/u.test(sshHost)) throw new Error('sshHost must not start with - or contain spaces or control characters');
    const sshAuth = SSH_AUTHS.find((auth) => auth === value.sshAuth);
    if (!sshAuth) throw new Error(`sshAuth must be one of ${SSH_AUTHS.join(', ')}`);
    const sshPath = optional('sshPath');
    if (sshPath && sshAuth !== 'system') throw new Error('sshPath is for system ssh only');
    const { sshAskSecret = false } = value;
    if (typeof sshAskSecret !== 'boolean') throw new Error('sshAskSecret must be true or false');
    if (sshAuth === 'system') {
      // `ssh` resolves these from its own configuration.
      for (const field of ['sshPort', 'sshUser', 'sshKey']) {
        // The form sends empty ones for what it does not show.
        if (value[field] !== undefined && value[field] !== null && value[field] !== '') throw new Error(`${field} must be left out with system ssh: the alias says it`);
      }
      return { sshHost, sshAuth, ...(sshPath && { sshPath }) };
    }
    return {
      sshHost,
      sshPort: portNumber('sshPort', value.sshPort ?? 22),
      sshUser: required('sshUser'),
      sshAuth,
      ...(sshAuth === 'key' && { sshKey: required('sshKey') }),
      // The agent holds its own keys: there is nothing to ask for.
      ...(sshAuth !== 'agent' && sshAskSecret && { sshAskSecret }),
    };
  };
  const host = required('host');
  const port = portNumber('port', value.port);
  const user = optional('user');
  const database = optional('database');
  const { askPassword = false } = value;
  if (typeof askPassword !== 'boolean') throw new Error('askPassword must be true or false');
  const tlsMode = choice('tlsMode', TLS_MODES);
  const paths = TLS_FILE_FIELDS.map((field) => [field, optional(field)] as const).filter(([, path]) => path);
  return {
    name,
    engine: engine as Exclude<typeof engine, 'sqlite'>,
    host,
    port,
    ...(user && { user }),
    ...(database && { database }),
    ...(askPassword && { askPassword }),
    ...(tlsMode && { tlsMode }),
    ...Object.fromEntries(paths),
    ...ssh(),
    ...safety,
  };
}

/** What is in a file's `connections`, or a throw saying where the schema is broken. */
function connectionsOf(list: unknown): Connection[] {
  if (!Array.isArray(list)) throw new Error('connections must be a list');
  const ids = new Set<string>();
  list.forEach((entry: unknown, index) => {
    try {
      inputOf(entry);
      const { id, updatedAt } = entry as Fields;
      if (typeof id !== 'string' || !id) throw new Error('id must be a non-empty text');
      if (typeof updatedAt !== 'string' || Number.isNaN(Date.parse(updatedAt))) {
        throw new Error('updatedAt must be a time such as 2026-01-31T12:00:00.000Z');
      }
      if (ids.has(id)) throw new Error('another connection has the same id');
      ids.add(id);
    } catch (error) {
      throw new Error(`connection ${index + 1}: ${(error as Error).message}`, { cause: error });
    }
  });
  return list as Connection[];
}

/** How the paths in a file's Connections relate to paths on this machine. */
export interface FilePaths {
  stored: (path: string) => string;
  local: (path: string) => string;
}

const AS_THEY_ARE: FilePaths = { stored: (path) => path, local: (path) => path };

export function mapPaths<T extends object>(connection: T, map: (path: string) => string): T {
  const mapped = { ...connection } as Fields;
  for (const field of PATH_FIELDS) {
    const path = mapped[field];
    if (typeof path === 'string' && path.trim()) mapped[field] = map(path.trim());
  }
  return mapped as T;
}

/** No file of Connections is to gain a password, even one that somebody wrote into another by hand. */
function withoutPassword<T extends object>(entry: T): T {
  const rest: T & { password?: unknown } = { ...entry };
  delete rest.password;
  return rest;
}

/**
 * A file of Connections: the Personal `connections.json`, and any other of the same schema. What goes in and
 * comes out carries paths on this machine; `paths` says how the file writes them. `folderMode` is for a
 * folder made to hold the file.
 */
export function connectionsFile(path: string, paths = AS_THEY_ARE, folderMode?: number) {
  /** The file's content, what this version does not know about included. A file that is wrong throws. */
  const stored = (): Data => {
    const text = readText(path);
    if (text === undefined) return { connections: [] };
    const invalid = (problem: string) => httpError(409, `${path} is not valid and was left as it is: ${problem}`);
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw invalid('it is not JSON');
    }
    if (!isObject(data) || !Number.isInteger(data.version)) throw invalid('it needs a version number');
    try {
      return { ...data, connections: connectionsOf(data.connections) };
    } catch (error) {
      // A newer version may well have another schema.
      if ((data.version as number) > VERSION) throw newerVersionError(path);
      throw invalid((error as Error).message);
    }
  };

  /** What a client sent, checked, as the file writes it. */
  const accept = (value: unknown) => {
    try {
      return mapPaths(inputOf(value), paths.stored);
    } catch (error) {
      throw httpError(400, (error as Error).message);
    }
  };

  const save = (data: Data, connections: Connection[]) => {
    if ((data.version ?? VERSION) > VERSION) throw newerVersionError(path);
    writeJson(path, { ...data, version: VERSION, connections }, folderMode);
  };
  const find = ({ connections }: Data, id: string) => {
    const found = connections.find((connection) => connection.id === id);
    if (!found) throw httpError(404, 'There is no such connection; it may have been deleted');
    return found;
  };
  const stamp = () => ({ updatedAt: new Date().toISOString() });
  const local = (connection: Connection) => mapPaths(connection, paths.local);
  const add = (data: Data, connection: Connection) => {
    save(data, [...data.connections, connection]);
    return local(connection);
  };
  /** The Connection as the user now has it, keeping what the file held beyond what they decide. */
  const edited = (current: object, accepted: ConnectionInput) => {
    const kept = Object.fromEntries(Object.entries(current).filter(([key]) => !INPUT_FIELDS.includes(key)));
    return { ...kept, ...stamp(), ...accepted } as Connection;
  };

  return {
    list: () => stored().connections.map(local),
    /** One as it is in the file, to be handed to another's `adopt`. */
    entry: (id: string) => find(stored(), id),
    /** Takes in an entry of another file, with the user's new input. Its id stays. */
    adopt(entry: Connection, input: unknown) {
      const accepted = accept(input);
      const data = stored();
      if (data.connections.some(({ id }) => id === entry.id)) {
        throw httpError(409, `${path} already has this connection, so it was not moved`);
      }
      return add(data, edited(withoutPassword(entry), accepted));
    },
    /**
     * Takes in what another Store's Connection says, under `id`. What this file holds beyond that stays, and
     * nothing else of the other's comes along.
     */
    put(id: string, input: ConnectionInput, updatedAt: string) {
      const accepted = accept(input);
      const data = stored();
      const current = data.connections.find((connection) => connection.id === id);
      const next = { ...edited(current ?? { id }, accepted), updatedAt };
      save(
        data,
        current
          ? data.connections.map((connection) => (connection === current ? next : connection))
          : [...data.connections, next],
      );
    },
    create(input: unknown) {
      return add(stored(), { id: randomUUID(), ...stamp(), ...accept(input) });
    },
    update(id: string, input: unknown) {
      const accepted = accept(input);
      const data = stored();
      const current = find(data, id);
      const next = edited(current, accepted);
      save(data, data.connections.map((connection) => (connection === current ? next : connection)));
      return local(next);
    },
    remove(id: string) {
      const data = stored();
      const gone = find(data, id);
      save(data, data.connections.filter((connection) => connection !== gone));
      return local(gone);
    },
    duplicate(id: string) {
      const data = stored();
      const original = find(data, id);
      const copy = { ...withoutPassword(original), id: randomUUID(), ...stamp(), name: `${original.name} copy` };
      return add(data, copy);
    },
  };
}
