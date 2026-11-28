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
}

/** The part of Agentable that knows how to work with one Engine. They are all built in. */
export interface Driver<Target extends ConnectionInput = ConnectionInput> {
  capabilities: Capabilities;
  /** Signs in, or for a file opens it. */
  connect(target: Target, options: ConnectOptions): Promise<Session>;
}

export type ServerTarget = Exclude<ConnectionInput, { engine: 'sqlite' }>;
export type FileTarget = Extract<ConnectionInput, { engine: 'sqlite' }>;
