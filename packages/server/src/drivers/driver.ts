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
  close(): Promise<void>;
}

export interface ConnectOptions {
  password?: string;
  /** How long signing in, and then each question, may take. */
  timeoutMs: number;
  /**
   * With a tunnel: a new stream to the database, to speak over instead of connecting. The target's host stays
   * the database's own, which is what its certificate is checked against.
   */
  stream?: () => Promise<Duplex>;
}

/** The part of Agentable that knows how to work with one Engine. They are all built in. */
export interface Driver<Target extends ConnectionInput = ConnectionInput> {
  capabilities: Capabilities;
  /** Signs in, or for a file opens it. */
  connect(target: Target, options: ConnectOptions): Promise<Session>;
}

export type ServerTarget = Exclude<ConnectionInput, { engine: 'sqlite' }>;
export type FileTarget = Extract<ConnectionInput, { engine: 'sqlite' }>;
