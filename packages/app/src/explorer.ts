/** What the workbench's explorer knows: the saved Connections, which are connected, and what was read through them. */
import {
  API_PATHS,
  type ConnectAnswers,
  type ConnectionList,
  type ConnectQuestions,
  type ConnectResult,
  type ExplorerConnection,
  type ExplorerState,
  type ObjectKind,
  type SchemaInfo,
  type SchemaObjects,
  type TableInfo,
  type TableStructure,
} from '@agentable/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorText, explorerPath, type FetchJson } from './api.ts';
import { keyOf, type Item } from './home.ts';

/** Something read through a session: `{}` while it is on its way. */
export interface Listing<T> {
  value?: T;
  error?: string;
}

/** What can be read through a session. */
interface Read extends SchemaObjects {
  schemas: SchemaInfo[];
  tables: TableInfo[];
  table: TableStructure;
}

/** One thing to read: the schemas, something of one schema, or what one table is made of. */
export type Wanted = [kind: keyof Read, schema?: string, table?: string];

export type Live = ExplorerConnection & {
  /** Tells one session of a Connection from the next: an answer about an earlier one is out of date. */
  serial: number;
  /** What was asked for, by `listingId`. */
  listings: Record<string, Listing<unknown>>;
};

const listingId = ([kind, schema, table]: Wanted) => JSON.stringify([kind, schema, table]);

/** What was read, if it was asked for. */
export const listingOf = <Kind extends keyof Read>(live: Live, kind: Kind, schema?: string, table?: string) =>
  live.listings[listingId([kind, schema, table])] as Listing<Read[Kind]> | undefined;

/** The kinds of object a schema may hold beside tables, as far as the Engine has them. */
export const objectKinds = ({ capabilities }: ExplorerConnection): ObjectKind[] => [
  'views',
  ...(capabilities.routines ? (['routines'] as const) : []),
  ...(capabilities.events ? (['events'] as const) : []),
  ...(capabilities.grants ? (['users'] as const) : []),
];

function pathOf({ id, project }: ExplorerConnection, [kind, schema, table]: Wanted) {
  const ref = { id, project };
  if (kind === 'schemas') return explorerPath(API_PATHS.explorerSchemas, ref);
  if (kind === 'tables') return explorerPath(API_PATHS.explorerTables, ref, { schema: schema! });
  if (kind === 'table') return explorerPath(API_PATHS.explorerTable, ref, { schema: schema!, table: table! });
  return explorerPath(API_PATHS.explorerObjects, ref, { schema: schema!, kind });
}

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

export interface FoundTable {
  item: Item;
  schema: string;
  name: string;
}

/** The tables of the connected Connections, as far as they were read. */
export function tablesOf(items: Item[], connected: Record<string, Live>) {
  const tables: FoundTable[] = [];
  /** Why some are missing. */
  const problems: string[] = [];
  let reading = false;
  const take = <T>(item: Item, listing: Listing<T[]> | undefined): T[] => {
    if (listing?.error !== undefined) problems.push(`${item.connection.name}: ${listing.error}`);
    else if (!listing?.value) reading = true;
    return listing?.value ?? [];
  };
  for (const item of items) {
    const live = connected[item.key];
    if (!live) continue;
    for (const { name: schema } of take(item, listingOf(live, 'schemas'))) {
      for (const { name } of take(item, listingOf(live, 'tables', schema))) tables.push({ item, schema, name });
    }
  }
  return { tables, problems, reading };
}

let serials = 0;
const fresh = (connected: ExplorerConnection): Live => ({ ...connected, serial: ++serials, listings: {} });

const without = <T>(record: Record<string, T>, key: string) => {
  const rest = { ...record };
  delete rest[key];
  return rest;
};

/** What an Embedding host shows: the Personal connections, and those of one Project or of none. */
export interface Scope {
  /** The Project's path as the server knows it; left out, Personal connections only. */
  project?: string;
}

/**
 * `shown`: the workbench is on screen. Each time it comes to be, what may have changed is read again.
 * `searching`: every connected Connection's tables are wanted, whatever the tree has open.
 * `scope`: left out, the Connections of every opened Project are shown.
 */
export function useExplorer(fetchJson: FetchJson, shown: boolean, searching: boolean, scope?: Scope) {
  const [read, setList] = useState<ConnectionList>();
  const scoped = scope !== undefined;
  const project = scope?.project;
  const list = useMemo(
    () =>
      read && scoped ? { ...read, projects: read.projects.filter(({ path }) => path === project) } : read,
    [read, scoped, project],
  );
  const [connected, setConnected] = useState<Record<string, Live>>({});
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({});
  /** Only what the user opened or closed; the rest is as `isOpen` is told. */
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<string>();
  /** The node the tree is to take the focus to, once it has its row. */
  const [toFocus, setToFocus] = useState<string>();
  /** Narrows the tree to the tables whose names hold it. */
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();
  const filtering = needle !== '';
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

  const load = useCallback(() => {
    setProblem('');
    fetchJson(API_PATHS.connections).then(
      (found) => setList(found as ConnectionList),
      (reason) => setProblem(errorText(reason)),
    );
    sync();
  }, [fetchJson, sync]);

  useEffect(() => {
    if (shown) load();
  }, [shown, load]);

  /** Drops what was introspected, here and in the server, so that it is read again. */
  const refresh = () => {
    load();
    fetchJson(API_PATHS.explorerCache, { method: 'DELETE' }).then(
      // Only now: asked before, the server would answer from what it had.
      () =>
        setConnected((current) =>
          Object.fromEntries(Object.entries(current).map(([key, live]) => [key, fresh(live)])),
        ),
      (reason) => setProblem(errorText(reason)),
    );
  };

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

  /** Closes every Connection, and forgets what was opened inside. */
  const collapseAll = () => {
    setFilter('');
    setOpened(Object.fromEntries(items.map(({ key }) => [nodeId(key), false])));
  };

  /** Opens or closes a node. What failed to be read of `under` is asked for again. */
  const setNodeOpen = (key: string, id: string, open: boolean, under: Wanted[] = []) => {
    setOpened((current) => ({ ...current, [id]: open }));
    setConnected((current) => {
      const live = current[key];
      const failed = under.map(listingId).filter((wanted) => live?.listings[wanted]?.error !== undefined);
      if (!live || !failed.length) return current;
      return { ...current, [key]: { ...live, listings: failed.reduce(without, live.listings) } };
    });
  };

  /** Selects a table, with all that leads to it open and no filter hiding it. */
  const reveal = ({ item: { key }, schema, name }: FoundTable) => {
    if (!name.toLowerCase().includes(needle)) setFilter('');
    setOpened((current) => ({
      ...current,
      [nodeId(key)]: true,
      [nodeId(key, schema)]: true,
      [nodeId(key, schema, 'tables')]: true,
    }));
    const id = nodeId(key, schema, 'tables', name);
    setSelected(id);
    setToFocus(id);
  };
  const focused = useCallback(() => setToFocus(undefined), []);

  /** Has the schemas and tables that could not be read asked for again. */
  const retry = () =>
    setConnected((current) =>
      Object.fromEntries(
        Object.entries(current).map(([key, live]) => {
          const kept = Object.entries(live.listings).filter(([, listing]) => listing.error === undefined);
          return [key, { ...live, listings: Object.fromEntries(kept) }];
        }),
      ),
    );

  // Reads what is open on screen, or searched, and was not read yet.
  useEffect(() => {
    const read = (live: Live, key: string, wanted: Wanted) => {
      const put = (listing: Listing<unknown>) =>
        setConnected((current) => {
          const now = current[key];
          if (now?.serial !== live.serial) return current;
          return { ...current, [key]: { ...now, listings: { ...now.listings, [listingId(wanted)]: listing } } };
        });
      put({});
      fetchJson(pathOf(live, wanted)).then(
        (value) => put({ value }),
        (reason) => {
          put({ error: errorText(reason) });
          // The session may be gone.
          sync();
        },
      );
    };
    const openNow = (id: string, byDefault: boolean) => opened[id] ?? byDefault;
    /** The same for what the filter holds open: it looks into every schema. */
    const searched = (id: string, byDefault: boolean) => filtering || openNow(id, byDefault);
    /** What the tree shows of a session as it is open now. */
    const wantedOf = (live: Live, key: string): Wanted[] => {
      if (!searched(nodeId(key), true)) return [];
      const schemas = listingOf(live, 'schemas')?.value ?? [];
      const ofSchemas = schemas.flatMap((schema): Wanted[] => {
        const { name } = schema;
        if (!searched(nodeId(key, name), schema.isDefault === true || schemas.length === 1)) return [];
        const found = searched(nodeId(key, name, 'tables'), true) ? listingOf(live, 'tables', name)?.value : [];
        return [
          ['tables', name],
          // Read with the schema, for their folders to say how many there are. A filter shows none of them.
          ...(filtering ? [] : objectKinds(live).map((kind): Wanted => [kind, name])),
          ...(found ?? [])
            .filter((table) => openNow(nodeId(key, name, 'tables', table.name), false))
            .map((table): Wanted => ['table', name, table.name]),
        ];
      });
      return [['schemas'], ...ofSchemas];
    };
    /** All that a search for tables looks through. */
    const searchedFor = (live: Live): Wanted[] => [
      ['schemas'],
      ...(listingOf(live, 'schemas')?.value ?? []).map(({ name }): Wanted => ['tables', name]),
    ];
    if (!shown) return;
    for (const [key, live] of Object.entries(connected)) {
      const all = [...wantedOf(live, key), ...(searching ? searchedFor(live) : [])];
      // Wanted twice, it is still read once.
      for (const [id, wanted] of new Map(all.map((wanted) => [listingId(wanted), wanted]))) {
        if (!live.listings[id]) read(live, key, wanted);
      }
    }
  }, [fetchJson, shown, searching, sync, connected, opened, filtering]);

  return {
    list,
    /** All that was read, beyond the scope. */
    read,
    /** Reads the Connections again, and what is connected. */
    reload: load,
    items,
    connected,
    attempts,
    selected,
    select: setSelected,
    toFocus,
    focused,
    reveal,
    retry,
    filter,
    setFilter,
    needle,
    refresh,
    collapseAll,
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
