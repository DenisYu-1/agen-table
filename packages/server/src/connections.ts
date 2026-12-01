import { randomUUID } from 'node:crypto';
import {
  COLORS,
  CONFIRM_WRITES,
  ENGINES,
  SERVER_ENGINES,
  SSH_AUTHS,
  TIERS,
  TLS_MODES,
  type Connection,
  type ConnectionInput,
  type SshSettings,
} from '@agentable/shared';
import { httpError, newerVersionError, readText, writeJson } from './jsonFile.ts';

const VERSION = 1;

/** The fields of a `ConnectionInput`, of any Engine. An edit replaces them as a whole. */
const TLS_PATHS = ['tlsCa', 'tlsCert', 'tlsKey'] as const;
const SSH_FIELDS = ['sshHost', 'sshPort', 'sshUser', 'sshAuth', 'sshKey', 'sshAskSecret'];
const SAFETY_FIELDS = ['tier', 'color', 'readOnly', 'confirmWrites'];
const SERVER_FIELDS = ['host', 'port', 'user', 'database', 'askPassword', 'tlsMode', ...TLS_PATHS, ...SSH_FIELDS];
const INPUT_FIELDS = ['name', 'engine', 'file', ...SERVER_FIELDS, ...SAFETY_FIELDS];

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
  const safety = {
    ...(tier && { tier }),
    ...(color && { color }),
    ...(readOnly !== undefined && { readOnly }),
    ...(confirmWrites && { confirmWrites }),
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
    const sshAuth = SSH_AUTHS.find((auth) => auth === value.sshAuth);
    if (!sshAuth) throw new Error(`sshAuth must be one of ${SSH_AUTHS.join(', ')}`);
    const { sshAskSecret = false } = value;
    if (typeof sshAskSecret !== 'boolean') throw new Error('sshAskSecret must be true or false');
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
  const paths = TLS_PATHS.map((field) => [field, optional(field)] as const).filter(([, path]) => path);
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

/** A file of Connections: the Personal `connections.json`, and any other of the same schema. */
export function connectionsFile(path: string) {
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

  /** What a client sent, checked. */
  const accept = (value: unknown) => {
    try {
      return inputOf(value);
    } catch (error) {
      throw httpError(400, (error as Error).message);
    }
  };

  const save = (data: Data, connections: Connection[]) => {
    if ((data.version ?? VERSION) > VERSION) throw newerVersionError(path);
    writeJson(path, { ...data, version: VERSION, connections });
  };
  const find = ({ connections }: Data, id: string) => {
    const found = connections.find((connection) => connection.id === id);
    if (!found) throw httpError(404, 'There is no such connection; it may have been deleted');
    return found;
  };
  const stamp = () => ({ updatedAt: new Date().toISOString() });
  const add = (data: Data, connection: Connection) => {
    save(data, [...data.connections, connection]);
    return connection;
  };

  return {
    list: () => stored().connections,
    create(input: unknown) {
      return add(stored(), { id: randomUUID(), ...stamp(), ...accept(input) });
    },
    update(id: string, input: unknown) {
      const accepted = accept(input);
      const data = stored();
      const current = find(data, id);
      const kept = Object.fromEntries(Object.entries(current).filter(([key]) => !INPUT_FIELDS.includes(key)));
      const next = { ...kept, ...stamp(), ...accepted } as Connection;
      save(data, data.connections.map((connection) => (connection === current ? next : connection)));
      return next;
    },
    remove(id: string) {
      const data = stored();
      const gone = find(data, id);
      save(data, data.connections.filter((connection) => connection !== gone));
      return gone;
    },
    duplicate(id: string) {
      const data = stored();
      const original = find(data, id);
      return add(data, { ...original, id: randomUUID(), ...stamp(), name: `${original.name} copy` });
    },
  };
}
