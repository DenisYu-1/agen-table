import {
  API_PATHS,
  DDL_KINDS,
  OBJECT_KINDS,
  safetyOf,
  type ConnectAnswers,
  type ConnectionInput,
  type ConnectionRef,
  type ConnectResult,
  type DdlObject,
  type ExplorerConnection,
  type ExplorerState,
  type ObjectDdl,
  type ObjectKind,
  type SchemaInfo,
  type SchemaObjects,
  type TableInfo,
  type TableStructure,
} from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import type { Session } from './drivers/driver.ts';
import { DRIVERS } from './drivers/index.ts';
import { httpError } from './jsonFile.ts';
import type { sessionsFor } from './openSession.ts';

export interface ExplorerDependencies {
  sessions: ReturnType<typeof sessionsFor>;
  /** The saved Connection as it is now; none if there is no such one. */
  connectionOf: (ref: ConnectionRef) => ConnectionInput | undefined;
  /** What a request's body says the user gave for connecting. */
  answersIn: (body: Record<string, unknown>) => ConnectAnswers;
}

/** One connected Connection: its session, and what was read through it. */
interface Open {
  session: Session;
  /** How the Connection led there when the session was opened: see `leadingTo`. */
  as: string;
  connected: ExplorerConnection;
  /** What was introspected, by what was asked. Kept as long as the session, or until it is dropped. */
  cache: Map<string, Promise<unknown>>;
}

/**
 * Of a Connection, what a session of it depends on: all but what it is called and how it is marked, with what
 * it leaves to its Tier filled in.
 */
export function leadingTo(connection: ConnectionInput | undefined): string | undefined {
  if (!connection) return undefined;
  const session = { ...connection, ...safetyOf(connection), name: undefined, color: undefined, tier: undefined };
  // In one order, however it was written.
  return JSON.stringify(session, Object.keys(session).sort());
}

type Query = { Querystring: ConnectionRef & { schema: string } };

/** The explorer's sessions, one for each connected Connection, and what is introspected through them. */
export function explorerRoutes(app: FastifyInstance, dependencies: ExplorerDependencies) {
  const { sessions, connectionOf, answersIn } = dependencies;
  const open = new Map<string, Open>();
  /** How often each was disconnected: what was on its way before a disconnect is closed when it arrives. */
  const disconnects = new Map<string, number>();
  const keyOf = ({ id, project }: ConnectionRef) => JSON.stringify([id, project ?? '']);

  const drop = (key: string) => {
    void open.get(key)?.session.close();
    open.delete(key);
  };

  /** The session, if its Connection still leads where it did: changed or deleted, the session is closed. */
  const current = (key: string): Open | undefined => {
    const found = open.get(key);
    if (!found) return undefined;
    let now: ConnectionInput | undefined;
    try {
      now = connectionOf(found.connected);
    } catch {
      // Its file cannot be read, or its Project was closed.
    }
    if (leadingTo(now) === found.as) return found;
    drop(key);
    return undefined;
  };

  async function connect(ref: ConnectionRef, answers: ConnectAnswers): Promise<ConnectResult> {
    const key = keyOf(ref);
    const there = current(key);
    if (there) return { connected: there.connected };
    // Read first: changed while it connects, the session counts as one of the earlier Connection.
    const target = connectionOf(ref);
    const opened = await sessions.open(ref, answers);
    if (!opened.session) return opened.asked;
    const { session, passwordProblem } = opened;
    let connected: ExplorerConnection;
    try {
      const { capabilities } = DRIVERS[target!.engine];
      connected = { ...ref, serverVersion: await session.serverVersion(), capabilities };
    } catch (error) {
      void session.close();
      throw error;
    }
    return {
      connected: keep(key, { session, as: leadingTo(target)!, connected, cache: new Map() }),
      ...(passwordProblem && { passwordProblem }),
    };
  }

  /** Keeps what was just opened, unless another was kept first. */
  function keep(key: string, arrived: Open): ExplorerConnection {
    const there = open.get(key);
    if (there) {
      void arrived.session.close();
      return there.connected;
    }
    open.set(key, arrived);
    return arrived.connected;
  }

  /** What was asked of the Connection's session, read once. */
  const introspected = <T>(ref: ConnectionRef, what: string, read: (session: Session) => Promise<T>): Promise<T> => {
    const found = current(keyOf(ref));
    if (!found) throw httpError(409, 'Not connected');
    // Held on to: what fails after the cache was dropped must not take a later answer with it.
    const { cache } = found;
    let known = cache.get(what) as Promise<T> | undefined;
    if (!known) {
      known = read(found.session);
      cache.set(what, known);
      // A failure is not what is there: it is asked again next time.
      known.catch(() => cache.delete(what));
    }
    return known;
  };

  const text = { type: 'string' };
  const refOf = (...more: string[]) => ({
    type: 'object',
    required: ['id', ...more],
    properties: { id: text, project: text, schema: text, table: text, kind: { enum: OBJECT_KINDS } },
  });
  const refIn = ({ id, project }: ConnectionRef): ConnectionRef => ({ id, ...(project !== undefined && { project }) });

  /** The session of a connected Connection, and its Engine. */
  const sessionOf = (ref: ConnectionRef) => {
    const found = current(keyOf(ref));
    if (!found) throw httpError(409, 'Not connected');
    const connection = connectionOf(ref)!;
    return {
      session: found.session,
      engine: connection.engine,
      readOnly: safetyOf(connection).readOnly,
      target: connection,
      /** Drops what was introspected through this session: the database's structure has changed. */
      forget: () => {
        found.cache = new Map();
      },
    };
  };

  app.get(API_PATHS.explorer, async (): Promise<ExplorerState> => ({
    connected: [...open.keys()].flatMap((key) => current(key)?.connected ?? []),
  }));
  // The body's ref is not coerced: a number is not the id that reads the same.
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.explorer,
    { schema: { body: { type: 'object' } } },
    async (req) => {
      const { id, project } = req.body;
      if (typeof id !== 'string' || (project !== undefined && typeof project !== 'string')) {
        throw httpError(400, 'id and project must be text');
      }
      const ref = refIn({ id, project: project as string | undefined });
      const key = keyOf(ref);
      const answers = answersIn(req.body);
      const before = disconnects.get(key);
      const result = await connect(ref, answers);
      if (disconnects.get(key) === before) return result;
      drop(key);
      return {};
    },
  );
  app.delete<Query>(API_PATHS.explorer, { schema: { querystring: refOf() } }, async (req) => {
    const key = keyOf(refIn(req.query));
    disconnects.set(key, (disconnects.get(key) ?? 0) + 1);
    drop(key);
    return {};
  });
  app.delete(API_PATHS.explorerCache, async () => {
    for (const found of open.values()) found.cache = new Map();
    return {};
  });
  app.get<Query>(
    API_PATHS.explorerSchemas,
    { schema: { querystring: refOf() } },
    async (req): Promise<SchemaInfo[]> => introspected(refIn(req.query), 'schemas', (session) => session.schemas()),
  );
  app.get<Query>(
    API_PATHS.explorerTables,
    { schema: { querystring: refOf('schema') } },
    async (req): Promise<TableInfo[]> => {
      const { schema } = req.query;
      return introspected(refIn(req.query), JSON.stringify(['tables', schema]), (session) => session.tables(schema));
    },
  );
  app.get<{ Querystring: Query['Querystring'] & { kind: ObjectKind } }>(
    API_PATHS.explorerObjects,
    { schema: { querystring: refOf('schema', 'kind') } },
    async (req): Promise<SchemaObjects[ObjectKind]> => {
      const { schema, kind } = req.query;
      return introspected(refIn(req.query), JSON.stringify([kind, schema]), (session) => {
        if (!session[kind]) throw httpError(404, `This Engine has no ${kind}`);
        return session[kind](schema);
      });
    },
  );
  app.get<{ Querystring: Query['Querystring'] & { table: string } }>(
    API_PATHS.explorerTable,
    { schema: { querystring: refOf('schema', 'table') } },
    async (req): Promise<TableStructure> => {
      const { schema, table } = req.query;
      return introspected(refIn(req.query), JSON.stringify(['table', schema, table]), (session) =>
        session.table(schema, table),
      );
    },
  );
  type DdlQuery = Query['Querystring'] & { kind: DdlObject['kind']; name: string; args?: string; table?: string };
  const ddlQuery = {
    type: 'object',
    required: ['id', 'schema', 'kind', 'name'],
    properties: { id: text, project: text, schema: text, kind: { enum: DDL_KINDS }, name: text, args: text, table: text },
  };
  /** The object a query names. */
  const objectIn = ({ kind, name, args = '', table }: DdlQuery): DdlObject => {
    if (kind === 'function' || kind === 'procedure') return { kind, name, args };
    if (kind !== 'trigger') return { kind, name };
    if (table === undefined) throw httpError(400, 'A trigger needs its table');
    return { kind, name, table };
  };
  app.get<{ Querystring: DdlQuery }>(
    API_PATHS.explorerDdl,
    { schema: { querystring: ddlQuery } },
    async (req): Promise<ObjectDdl> => {
      const { schema } = req.query;
      const object = objectIn(req.query);
      return introspected(refIn(req.query), JSON.stringify(['ddl', schema, object]), async (session) => ({
        ddl: await session.ddl(schema, object),
      }));
    },
  );
  return { sessionOf };
}
