/** What the workbench's explorer knows: the saved Connections, which are connected, and what was read through them. */
import {
  API_PATHS,
  type ConnectAnswers,
  type ConnectionList,
  type ConnectQuestions,
  type ConnectResult,
  type ExplorerConnection,
  type ExplorerState,
  type SchemaInfo,
  type TableInfo,
} from '@agentable/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorText, explorerPath, type FetchJson } from './api.ts';
import { keyOf, type Item } from './home.ts';

/** Something read through a session: `{}` while it is on its way. */
export interface Listing<T> {
  value?: T;
  error?: string;
}

export type Live = ExplorerConnection & {
  /** Tells one session of a Connection from the next: an answer about an earlier one is out of date. */
  serial: number;
  schemas?: Listing<SchemaInfo[]>;
  tables: Record<string, Listing<TableInfo[]>>;
};

/** Connecting that is not done: on its way, waiting for the user, or failed. */
export interface Attempt {
  /** What the user gave so far, sent again with the next answer. */
  answers: ConnectAnswers;
  connecting?: boolean;
  questions?: ConnectQuestions;
  /** Why it did not connect. */
  error?: string;
  /** It did connect, but something is to be said. */
  warning?: string;
}

/** Names a node of the tree: a Connection's key, then its schema, folder and table. */
export const nodeId = (...path: string[]) => JSON.stringify(path);

let serials = 0;
const fresh = (connected: ExplorerConnection): Live => ({ ...connected, serial: ++serials, tables: {} });

const without = <T>(record: Record<string, T>, key: string) => {
  const rest = { ...record };
  delete rest[key];
  return rest;
};

/** `shown`: the workbench is on screen. Each time it comes to be, what may have changed is read again. */
export function useExplorer(fetchJson: FetchJson, shown: boolean) {
  const [list, setList] = useState<ConnectionList>();
  const [connected, setConnected] = useState<Record<string, Live>>({});
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({});
  /** Only what the user opened or closed; the rest is as `isOpen` is told. */
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<string>();
  const [problem, setProblem] = useState('');
  /** The latest attempt for each Connection; the answer to any other is out of date. */
  const latest = useRef<Record<string, number>>({});
  /** Counts connects and disconnects: what was asked before one no longer says what is connected. */
  const revision = useRef(0);

  /** Takes over what the server has sessions of: it closes those of Connections that were changed. */
  const sync = useCallback(() => {
    const asked = revision.current;
    fetchJson(API_PATHS.explorer).then(
      (state) => {
        if (asked !== revision.current) return;
        setConnected((current) =>
          Object.fromEntries(
            (state as ExplorerState).connected.map((found) => {
              const key = keyOf(found.id, found.project);
              return [key, current[key] ?? fresh(found)];
            }),
          ),
        );
      },
      (reason) => setProblem(errorText(reason)),
    );
  }, [fetchJson]);

  useEffect(() => {
    if (!shown) return;
    setProblem('');
    fetchJson(API_PATHS.connections).then(
      (found) => setList(found as ConnectionList),
      (reason) => setProblem(errorText(reason)),
    );
    sync();
  }, [fetchJson, shown, sync]);

  const items = useMemo((): Item[] => {
    const personal = (list?.connections ?? []).map((connection) => ({ key: keyOf(connection.id), connection }));
    const inProjects = (list?.projects ?? []).flatMap((project) =>
      project.connections.map((connection) => ({ key: keyOf(connection.id, project.path), connection, project })),
    );
    return [...personal, ...inProjects];
  }, [list]);

  const isOpen = (id: string, byDefault: boolean) => opened[id] ?? byDefault;
  /** A schema starts open if it is the default one, or the only one. */
  const schemaOpen = (key: string, schema: SchemaInfo, all: SchemaInfo[]) =>
    isOpen(nodeId(key, schema.name), schema.isDefault === true || all.length === 1);

  const connect = ({ key, connection, project }: Item, answers: ConnectAnswers = {}) => {
    const mine = (latest.current[key] = (latest.current[key] ?? 0) + 1);
    const settle = (attempt?: Attempt) =>
      setAttempts((current) => (attempt ? { ...current, [key]: attempt } : without(current, key)));
    settle({ answers, connecting: true });
    const body = { id: connection.id, project: project?.path, ...answers };
    fetchJson(API_PATHS.explorer, { method: 'POST', body }).then(
      (result) => {
        if (mine !== latest.current[key]) return;
        const { connected: found, passwordProblem, ...questions } = result as ConnectResult;
        if (!found) return settle(Object.keys(questions).length ? { answers, questions } : undefined);
        revision.current++;
        setConnected((current) => ({ ...current, [key]: fresh(found) }));
        setOpened((current) => without(current, nodeId(key)));
        settle(passwordProblem ? { answers: {}, warning: passwordProblem } : undefined);
      },
      (reason) => {
        if (mine === latest.current[key]) settle({ answers: {}, error: errorText(reason) });
      },
    );
  };

  /** Gives up an attempt that is on its way or waits for an answer. */
  const abandon = (key: string) => {
    latest.current[key] = (latest.current[key] ?? 0) + 1;
    setAttempts((current) => without(current, key));
  };

  const disconnect = ({ key, connection, project }: Item) => {
    abandon(key);
    revision.current++;
    setConnected((current) => without(current, key));
    const path = explorerPath(API_PATHS.explorer, { id: connection.id, project: project?.path });
    fetchJson(path, { method: 'DELETE' }).catch((reason) => setProblem(errorText(reason)));
  };

  /** Opens or closes a node. What failed to be read under it is asked for again. */
  const setNodeOpen = (key: string, id: string, open: boolean, schema?: string) => {
    setOpened((current) => ({ ...current, [id]: open }));
    setConnected((current) => {
      const live = current[key];
      if (!live) return current;
      if (schema !== undefined && live.tables[schema]?.error !== undefined) {
        return { ...current, [key]: { ...live, tables: without(live.tables, schema) } };
      }
      if (schema === undefined && live.schemas?.error !== undefined) {
        return { ...current, [key]: { ...live, schemas: undefined } };
      }
      return current;
    });
  };

  // Reads what is open on screen and was not read yet.
  useEffect(() => {
    /** The schemas of a session, or with `schema` that one's tables. */
    const read = ({ id, project, serial }: Live, key: string, schema?: string) => {
      const put = (listing: Listing<unknown>) =>
        setConnected((current) => {
          const live = current[key];
          if (live?.serial !== serial) return current;
          const next =
            schema === undefined
              ? { ...live, schemas: listing as Listing<SchemaInfo[]> }
              : { ...live, tables: { ...live.tables, [schema]: listing as Listing<TableInfo[]> } };
          return { ...current, [key]: next };
        });
      put({});
      const path = schema === undefined ? API_PATHS.explorerSchemas : API_PATHS.explorerTables;
      fetchJson(explorerPath(path, { id, project }, schema === undefined ? {} : { schema })).then(
        (value) => put({ value }),
        (reason) => {
          put({ error: errorText(reason) });
          // The session may be gone.
          sync();
        },
      );
    };
    if (!shown) return;
    for (const [key, live] of Object.entries(connected)) {
      if (!(opened[nodeId(key)] ?? true)) continue;
      if (!live.schemas) read(live, key);
      const schemas = live.schemas?.value ?? [];
      for (const schema of schemas) {
        const open = opened[nodeId(key, schema.name)] ?? (schema.isDefault === true || schemas.length === 1);
        if (open && !live.tables[schema.name]) read(live, key, schema.name);
      }
    }
  }, [fetchJson, shown, sync, connected, opened]);

  return {
    list,
    items,
    connected,
    attempts,
    selected,
    select: setSelected,
    problem,
    isOpen,
    schemaOpen,
    setNodeOpen,
    connect,
    abandon,
    disconnect,
  };
}

export type Explorer = ReturnType<typeof useExplorer>;
