import type { Duplex } from 'node:stream';
import type { ConnectionInput } from '@agentable/shared';

/** What an Engine, and so its Driver, can do. */
export interface Capabilities {
  /** A level of named schemas inside a database. */
  schemas: boolean;
  triggers: boolean;
  events: boolean;
  routines: boolean;
  grants: boolean;
  tls: boolean;
  /** Reached over the network, so possibly through an SSH tunnel. */
  ssh: boolean;
}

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

export type ServerTarget = Exclude<ConnectionInput, { engine: 'sqlite' }>;
export type FileTarget = Extract<ConnectionInput, { engine: 'sqlite' }>;
