import type { Duplex } from 'node:stream';
import type {
  Capabilities,
  ConnectionInput,
  DdlObject,
  EventInfo,
  PlanNode,
  RoutineInfo,
  SchemaInfo,
  StatementResult,
  TableInfo,
  TransactionState,
  TableStructure,
  UserInfo,
  Value,
  ViewInfo,
} from '@agentable/shared';
import type { Page } from './reading.ts';

export type { Capabilities };

/** The error, saying where in the statement the database found fault: an index into its text. */
export const faultAt = (error: unknown, at: number) => Object.assign(error as Error, { at });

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
   * statement leaves in the session, the next one finds. Read-only is kept as by `query`. Where the database
   * says what part of the statement it refused, the error says so too: see `faultAt`.
   *
   * With `page`, answers at most that many rows without reading the rest from the database, which `more` then
   * reads. Whatever else is asked of the session ends that reading. Only a statement that reads may be paged:
   * one that writes would be done only as far as it was read.
   */
  run(sql: string, page?: number): Promise<StatementResult>;
  /** The next rows of the result that `run` left unread. Fails when none is being read. */
  more(rows: number): Promise<Page>;
  /** Ends the reading of an unread result, freeing what it holds in the database. */
  release(): Promise<void>;
  /**
   * Stops, in the database, the `run` or `more` that was asked for; it then fails, unless it was done already.
   * Where that can only be done by ending the session, the session is `lost` afterwards.
   */
  cancel(): Promise<void>;
  /**
   * The plan of the one statement in `sql`, in this session, without running it. Whatever the database does
   * while it plans is not kept, and a transaction the session has open stays as it was. Fails for what cannot
   * be explained, and says where the database found fault as `run` does.
   */
  explain(sql: string): Promise<PlanNode[]>;
  /**
   * The transaction that is open, as the Engine last said: whoever opened it, and none once it ended, by itself
   * too. While a result is unread, as it was before; once the session is `lost`, what went with it. Never one
   * on a Read-only connection.
   */
  transaction(): TransactionState | undefined;
  /** The connection is gone: nothing more can be asked. */
  lost(): boolean;
  /** The schemas that can be browsed, by name. The Engine's own are left out, unless one is the default. */
  schemas(): Promise<SchemaInfo[]>;
  /** The tables of a schema, by name; none for a schema that is not there. Views are not tables. */
  tables(schema: string): Promise<TableInfo[]>;
  /** The views of a schema, by name, materialized ones among them. */
  views(schema: string): Promise<ViewInfo[]>;
  /** The functions and procedures of a schema, by name. Left out if the Engine has none. */
  routines?(schema: string): Promise<RoutineInfo[]>;
  /** The scheduled events of a schema, by name. Left out if the Engine has none. Fails without the right to. */
  events?(schema: string): Promise<EventInfo[]>;
  /**
   * Every user or role, by name, with what it may do in the schema. Left out if the Engine has none. Fails
   * without the right to list them.
   */
  users?(schema: string): Promise<UserInfo[]>;
  /** What a table is made of; all empty for a table that is not there. */
  table(schema: string, table: string): Promise<TableStructure>;
  /** The statements that make an object. Fails for one that is not there, or that may not be seen. */
  ddl(schema: string, object: DdlObject): Promise<string>;
  /** What still waits for an answer then fails. A statement that runs is stopped in the database first. */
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

/** What `Session.ddl` fails with for an object that is not there. */
export const noSuch = ({ kind, name }: DdlObject) => new Error(`There is no ${kind} ${name}`);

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

/** A table's structure in one order on every Engine: columns as they are, the primary key first, names after. */
export const inOrder = (structure: TableStructure): TableStructure => ({
  columns: structure.columns,
  keys: byName(structure.keys).sort((a, b) => Number(b.primary ?? false) - Number(a.primary ?? false)),
  foreignKeys: byName(structure.foreignKeys),
  indexes: byName(structure.indexes),
  checks: byName(structure.checks),
  triggers: byName(structure.triggers),
});

/** Rows by the name `of` gives them, each name's rows in their order. */
export function grouped<Row>(rows: Row[], of: (row: Row) => string): [string, Row[]][] {
  const found = new Map<string, Row[]>();
  for (const row of rows) found.set(of(row), [...(found.get(of(row)) ?? []), row]);
  return [...found];
}

export type ServerTarget = Exclude<ConnectionInput, { engine: 'sqlite' }>;
export type FileTarget = Extract<ConnectionInput, { engine: 'sqlite' }>;
