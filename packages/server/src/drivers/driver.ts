import type { Duplex } from 'node:stream';
import type {
  Capabilities,
  ConnectionInput,
  SchemaInfo,
  StatementResult,
  TableInfo,
  Value,
} from '@agentable/shared';

export type { Capabilities };

/** An open connection to one database. */
export interface Session {
  /** The TLS version in use; left out when nothing is encrypted. */
  tls?: string;
  serverVersion(): Promise<string>;
  /**
   * Runs one statement and answers its rows; for a write, none. On a Read-only connection it runs in a way
   * the Engine itself cannot write.
   */
  query(sql: string): Promise<unknown[]>;
  /**
   * Runs one statement as the user wrote it, and answers its values as the database writes them. What one
   * statement leaves in the session, the next one finds. Read-only is kept as by `query`.
   */
  run(sql: string): Promise<StatementResult>;
  /** The connection is gone: nothing more can be asked. */
  lost(): boolean;
  /** The schemas that can be browsed, by name. The Engine's own are left out, unless one is the default. */
  schemas(): Promise<SchemaInfo[]>;
  /** The tables of a schema, by name; none for a schema that is not there. Views are not tables. */
  tables(schema: string): Promise<TableInfo[]>;
  /** What still waits for an answer then fails. */
  close(): Promise<void>;
}

export interface ConnectOptions {
  password?: string;
  /** How long signing in may take. */
  timeoutMs: number;
  /** How long each question may then take. Left out, as long as the Engine takes. */
  queryTimeoutMs?: number;
  /**
   * With a tunnel: a new stream to the database, to speak over instead of connecting. The target's host stays
   * the database's own, which is what its certificate is checked against.
   */
  stream?: () => Promise<Duplex>;
}

/** Runs one piece of work at a time: what is asked on one connection must not get in each other's way. */
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work);
    last = next;
    return next;
  };
}

/** The part of Agentable that knows how to work with one Engine. They are all built in. */
export interface Driver<Target extends ConnectionInput = ConnectionInput> {
  capabilities: Capabilities;
  /** Signs in, or for a file opens it. A Read-only connection is opened so that the Engine refuses writes. */
  connect(target: Target, options: ConnectOptions): Promise<Session>;
}

/** What a Driver's listing queries answer, as the Session answers it: in the same order on every Engine. */
export const byName = <T extends { name: string }>(found: T[]) => found.sort((a, b) => a.name.localeCompare(b.name));

/** `rows` of `{ name, is_default }`, whatever the Engine says true with. */
export const schemasFrom = (rows: unknown[]): SchemaInfo[] =>
  byName(
    (rows as { name: string; is_default: unknown }[]).map(({ name, is_default }) => ({
      name,
      ...(Number(is_default) === 1 && { isDefault: true as const }),
    })),
  );

/** Bytes as a `Value`. */
export const hex = (bytes: Uint8Array): Value => ({ hex: Buffer.from(bytes).toString('hex') });

export type ServerTarget = Exclude<ConnectionInput, { engine: 'sqlite' }>;
export type FileTarget = Extract<ConnectionInput, { engine: 'sqlite' }>;
