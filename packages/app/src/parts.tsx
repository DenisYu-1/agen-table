/**
 * The parts an Embedding host lays out itself: the Explorer in one place, each Table tab and Console in another,
 * all sharing one `AgentableStore`. Each fills the box it is given, keeps to its own styles and never reads or
 * changes the page's URL. There is no home page, Project picker or tab strip: the host has its own.
 */
import { API_PATHS, COLORS, ENGINES, type Theme, type TransactionState } from '@agentable/shared';
import {
  ChevronsDownUp,
  Plug,
  Plus,
  RefreshCw,
  Settings2,
  SquareTerminal,
  Table,
  Unplug,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { connectionPath, errorText, explorerPath } from './api.ts';
import { ConnectQuestionDialogs } from './components/ConnectQuestionDialogs.tsx';
import {
  ConnectionsDialog as DialogView,
  type AccessTarget,
  type DialogStart,
} from './components/ConnectionsDialog.tsx';
import { ConsoleView } from './components/ConsoleView.tsx';
import { CrossCheck } from './components/CrossCheck.tsx';
import { SshPromptDialog } from './components/SshPromptDialog.tsx';
import { Dialog } from './components/Dialog.tsx';
import { ModifyTable } from './components/ModifyTable.tsx';
import { MenuItem, RowMenu } from './components/RowMenu.tsx';
import { ExplorerTree, isRow, rowsOf, type Row } from './components/ExplorerTree.tsx';
import { TableTab as TableView, type TableTabState } from './components/TableTab.tsx';
import type { ConsoleTab } from './consoles.ts';
import { ENGINE_INFO } from './engines.ts';
import { useExplorer } from './explorer.ts';
import type { Item } from './home.ts';
import { pendingWords, type AgentableStore } from './store.ts';
import { useTheme } from './theme.ts';

/** What every part is told by its host. */
export interface PartProps {
  /** The store the parts of one page share, from `createAgentableStore`. */
  store: AgentableStore;
  /**
   * The Project folder in view: its Project connections are shown beside the Personal ones. Left out, only the
   * Personal ones. It may change without the part being mounted again.
   */
  project?: string;
  /** What the tabs hold is kept under it, with each tab's id, and is back after a reload. */
  sessionKey: string;
  /** Left out, the system's. */
  theme?: Theme;
}

/** Names a table: the Connection's id, the schema and the table. */
export type OpenTableCallback = (connectionId: string, schema: string, table: string, where?: string) => void;

/** The mounted parts of each store, oldest first: only the first shows what the system `ssh` asks. */
const promptOwners = new WeakMap<AgentableStore, symbol[]>();
const promptListeners = new Set<() => void>();
/** Stores whose host mounts `SshPrompt`: their parts draw no prompt of their own. */
const hostPrompts = new WeakMap<AgentableStore, number>();
const notifyPrompts = () => promptListeners.forEach((listener) => listener());

function useOwnsSshPrompt(store: AgentableStore) {
  const [me] = useState(() => Symbol('part'));
  const [, update] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    promptOwners.set(store, [...(promptOwners.get(store) ?? []), me]);
    promptListeners.add(update);
    promptListeners.forEach((listener) => listener());
    return () => {
      promptOwners.set(store, (promptOwners.get(store) ?? []).filter((one) => one !== me));
      promptListeners.delete(update);
      promptListeners.forEach((listener) => listener());
    };
  }, [store, me]);
  return !hostPrompts.get(store) && promptOwners.get(store)?.[0] === me;
}

/**
 * What the system `ssh` asks (a PIN, a passphrase, a touch) for a store, drawn once by the host, wherever it
 * mounts this. While it is mounted the parts of the store draw no prompt, so the question never sits in a part
 * that is hidden or kept away. Without it, the oldest mounted part draws it.
 */
export function SshPrompt({ store, theme }: { store: AgentableStore; theme?: Theme }) {
  const { dark } = useTheme(store.fetchJson, theme ?? 'system', undefined);
  useEffect(() => {
    hostPrompts.set(store, (hostPrompts.get(store) ?? 0) + 1);
    notifyPrompts();
    return () => {
      hostPrompts.set(store, (hostPrompts.get(store) ?? 1) - 1);
      notifyPrompts();
    };
  }, [store]);
  return (
    <div className={`agentable${dark ? ' dark' : ''}`}>
      <SshPromptDialog fetchJson={store.fetchJson} />
    </div>
  );
}

/** The root every part draws in: it fills its box, in the host's theme. */
function Part({ store, theme, children }: { store: AgentableStore; theme?: Theme; children: ReactNode }) {
  const { dark } = useTheme(store.fetchJson, theme ?? 'system', undefined);
  const asks = useOwnsSshPrompt(store);
  return (
    <div className={`agentable${dark ? ' dark' : ''}`}>
      {children}
      {asks && <SshPromptDialog fetchJson={store.fetchJson} />}
    </div>
  );
}

/**
 * The Project folder as the server knows it once it is opened there; `null` for none. `undefined` while that
 * is under way.
 */
function useProject(store: AgentableStore, project: string | undefined) {
  const [opened, setOpened] = useState<{ folder: string; path?: string; problem?: string }>();
  useEffect(() => {
    if (project === undefined) return;
    let gone = false;
    store.openProject(project).then(
      (path) => !gone && setOpened({ folder: project, path }),
      (reason) => !gone && setOpened({ folder: project, problem: errorText(reason) }),
    );
    return () => {
      gone = true;
    };
  }, [store, project]);
  if (project === undefined) return { path: null };
  if (opened?.folder !== project) return { path: undefined };
  return { path: opened.path, problem: opened.problem };
}

const useShared = (store: AgentableStore) => useSyncExternalStore(store.subscribe, store.getSnapshot);

export interface ExplorerProps extends PartProps {
  /** A table is to be opened: the host shows its Table tab. */
  onOpenTable: OpenTableCallback;
  /** A query console is to be opened on a Connection: the host shows a new Console. */
  onOpenConsole: (connectionId: string) => void;
  /** The absolute path of the `.env` a new Connection can be imported from. Left out, there is no such import. */
  envFile?: string;
  /** Shown in the Connections dialog in place of the library's own controls of what Agents may do. */
  accessSection?: (connection: AccessTarget) => ReactNode;
  /**
   * Compares this Store with other installs' when the Explorer mounts and when the Connections change, whatever
   * `launchCrossCheck` says, and tells of differences in one line whose Review opens the Cross-check.
   */
  crossCheck?: boolean;
}

/** Where a menu is, and for what. */
interface Menu {
  row: Row;
  x: number;
  y: number;
}

/**
 * The Database explorer: a toolbar, a filter, the tree of Connections, schemas, tables and their parts, and a
 * context menu on its rows.
 */
export function Explorer(props: ExplorerProps) {
  const { store, project, theme, onOpenTable, onOpenConsole, envFile, accessSection, crossCheck } = props;
  const shared = useShared(store);
  const opened = useProject(store, project);
  const scope = useMemo(() => ({ project: opened.path ?? project }), [opened.path, project]);
  const explorer = useExplorer(store.fetchJson, true, false, project === undefined ? {} : scope);
  const { items, connected, attempts, reload, read } = explorer;
  const [problem, setProblem] = useState<string>();

  // A Project opened just now is not in what was read before.
  useEffect(() => {
    if (opened.path) reload();
  }, [opened.path, reload]);
  useEffect(() => store.putConnections(read), [store, read]);
  // The Connections dialog, here or the host's own, saved some.
  useEffect(() => {
    if (shared.connectionsVersion) reload();
  }, [shared.connectionsVersion, reload]);

  const openTable = (item: Item, schema: string, table: string) => onOpenTable(item.connection.id, schema, table);
  const rows = rowsOf(explorer, openTable).filter(isRow);
  const selected = rows.find(({ id }) => id === explorer.selected);
  const item = selected?.item;
  const live = item && !!(connected[item.key] || attempts[item.key]?.connecting);

  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<DialogStart>();
  const edit = (on: Item) => setEditing({ connectionId: on.connection.id, project: on.project?.path });
  const [menu, setMenu] = useState<Menu>();
  const [modify, setModify] = useState<Row>();
  const modified = modify && connected[modify.item.key];
  const asking = items.find(({ key }) => attempts[key]?.questions);

  const connectOrNot = (on: Item) => {
    if (connected[on.key] || attempts[on.key]?.connecting) explorer.disconnect(on);
    else explorer.connect(on);
  };
  const copyDdl = (row: Row) => {
    if (!row.table || !connected[row.item.key]) return;
    const ref = { id: row.item.connection.id, project: row.item.project?.path };
    const object = { kind: 'table', name: row.table.name };
    store
      .fetchJson(explorerPath(API_PATHS.explorerDdl, ref, { schema: row.table.schema, ...object }))
      .then((made) => navigator.clipboard.writeText((made as { ddl: string }).ddl))
      .catch((reason) => setProblem(`The DDL was not copied: ${errorText(reason)}`));
  };
  const paint = (on: Item, color?: string) => {
    const { connection } = on;
    // A color left out, as JSON leaves out what is undefined, is none.
    const body = { ...connection, color, project: on.project?.path };
    store
      .fetchJson(connectionPath(connection.id, on.project?.path), { method: 'PUT', body })
      .then(reload, (reason) => setProblem(`The color was not saved: ${errorText(reason)}`));
  };
  const close = (then: () => void) => () => {
    setMenu(undefined);
    then();
  };

  return (
    <Part store={store} theme={theme}>
      <div role="toolbar" aria-label="Database" className="panelhead relative flex-none gap-0.5">
        <button
          type="button"
          className="ib"
          aria-label="New"
          title="New"
          aria-haspopup="menu"
          aria-expanded={adding}
          onClick={() => setAdding(!adding)}
        >
          <Plus size={15} strokeWidth={1.5} aria-hidden />
        </button>
        <button
          type="button"
          className="ib"
          aria-label={live ? 'Disconnect' : 'Connect'}
          title={item ? `${live ? 'Disconnect' : 'Connect'} ${item.connection.name}` : 'Connect'}
          disabled={!item}
          onClick={() => item && connectOrNot(item)}
        >
          {live ? <Unplug size={14} strokeWidth={1.5} aria-hidden /> : <Plug size={14} strokeWidth={1.5} aria-hidden />}
        </button>
        <button type="button" className="ib" aria-label="Refresh" title="Refresh" onClick={explorer.refresh}>
          <RefreshCw size={14} strokeWidth={1.5} aria-hidden />
        </button>
        <button
          type="button"
          className="ib"
          aria-label="Properties"
          title="Properties"
          disabled={!item}
          onClick={() => item && edit(item)}
        >
          <Settings2 size={14} strokeWidth={1.5} aria-hidden />
        </button>
        <span className="vr" />
        <button
          type="button"
          className="ib"
          aria-label="Open query console"
          title="Open query console"
          disabled={!item}
          onClick={() => item && onOpenConsole(item.connection.id)}
        >
          <SquareTerminal size={14} strokeWidth={1.5} aria-hidden />
        </button>
        <button
          type="button"
          className="ib"
          aria-label="Edit data"
          title="Edit data (F4)"
          disabled={!selected?.activate}
          onClick={() => selected?.activate?.()}
        >
          <Table size={14} strokeWidth={1.5} aria-hidden />
        </button>
        <span className="flex-1" />
        <button type="button" className="ib" aria-label="Collapse all" title="Collapse all" onClick={explorer.collapseAll}>
          <ChevronsDownUp size={14} strokeWidth={1.5} aria-hidden />
        </button>
        {adding && (
          <div role="menu" aria-label="New" className="menu">
            {ENGINES.map((engine) => (
              <button
                key={engine}
                type="button"
                role="menuitem"
                className="mi"
                onClick={() => {
                  setAdding(false);
                  setEditing({ engine });
                }}
              >
                <span className="min-w-0 flex-1">{ENGINE_INFO[engine].name}</span>
                <span className="help">{ENGINE_INFO[engine].port ? `:${ENGINE_INFO[engine].port}` : 'file'}</span>
              </button>
            ))}
            <span className="msep" />
            {envFile && (
              <button
                type="button"
                role="menuitem"
                className="mi"
                onClick={() => {
                  setAdding(false);
                  setEditing({ envFile });
                }}
              >
                <span className="min-w-0 flex-1">Import from .env</span>
                <span className="help">{envFile.split(/[/\\]/).slice(-2).join('/')}</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="mi"
              disabled={!item}
              onClick={() => {
                setAdding(false);
                if (item) onOpenConsole(item.connection.id);
              }}
            >
              <span className="min-w-0 flex-1">Query console</span>
              <span className="help">{item?.connection.name ?? 'select a connection'}</span>
            </button>
          </div>
        )}
      </div>
      {[problem, explorer.problem, opened.problem, explorer.list?.problem, ...(explorer.list?.projects ?? []).map((one) => one.problem)].map(
        (text) =>
          text && (
            <p key={text} role="alert" className="banner-danger m-2">
              {text}
            </p>
          ),
      )}
      {crossCheck && (
        <CrossCheck notice fetchJson={store.fetchJson} connections={read} onChanged={() => store.connectionsChanged()} />
      )}
      {explorer.list && !items.length && <p className="help m-0 p-3">No connections yet.</p>}
      <ExplorerTree
        explorer={explorer}
        onOpenTable={openTable}
        onRowMenu={(row, at) => setMenu({ row, ...at })}
      />
      {modify && modified && (
        <ModifyTable
          fetchJson={store.fetchJson}
          row={modify}
          live={modified}
          onApplied={() => {
            explorer.refresh();
            store.schemaChanged();
          }}
          onClose={() => setModify(undefined)}
        />
      )}
      {menu && (
        <RowMenu label={menu.row.label} x={menu.x} y={menu.y} onClose={() => setMenu(undefined)}>
            {menu.row.activate && (
              <>
                <MenuItem label="Edit data" keys="F4" onClick={close(menu.row.activate)} />
                <MenuItem
                  label="Modify table…"
                  disabled={!connected[menu.row.item.key]}
                  onClick={close(() => setModify(menu.row))}
                />
                <MenuItem
                  label="Copy DDL"
                  disabled={!connected[menu.row.item.key]}
                  onClick={close(() => copyDdl(menu.row))}
                />
                <span className="msep" />
              </>
            )}
            <MenuItem label="Open query console" onClick={close(() => onOpenConsole(menu.row.item.connection.id))} />
            <MenuItem label="Refresh" onClick={close(explorer.refresh)} />
            {menu.row.level === 1 && (
              <>
                <MenuItem
                  label={connected[menu.row.item.key] ? 'Disconnect' : 'Connect'}
                  onClick={close(() => connectOrNot(menu.row.item))}
                />
                <span className="msep" />
                <MenuItem label="Properties…" onClick={close(() => edit(menu.row.item))} />
                <div role="group" aria-label="Color" className="flex items-center gap-1.5 px-2 py-1">
                  <span className="help flex-1">Color</span>
                  {[undefined, ...COLORS].map((color) => (
                    <button
                      key={color ?? 'none'}
                      type="button"
                      role="menuitemradio"
                      aria-checked={menu.row.item.connection.color === color}
                      aria-label={color ?? 'No color'}
                      title={color ?? 'No color'}
                      className="ib mini"
                      onClick={close(() => paint(menu.row.item, color))}
                    >
                      <span className="sq" data-color={color} aria-hidden />
                    </button>
                  ))}
                </div>
              </>
            )}
        </RowMenu>
      )}
      {editing && explorer.list && (
        <DialogView
          fetchJson={store.fetchJson}
          list={explorer.list}
          project={opened.path ?? undefined}
          start={editing}
          accessSection={accessSection}
          onSaved={() => store.connectionsChanged()}
          onClose={() => setEditing(undefined)}
        />
      )}
      {asking && (
        <ConnectQuestionDialogs
          key={asking.key}
          questions={attempts[asking.key]!.questions!}
          connection={asking.connection}
          onAnswer={(more) => explorer.connect(asking, { ...attempts[asking.key]!.answers, ...more })}
          onCancel={() => explorer.abandon(asking.key)}
          onDismissHostKey={() => explorer.abandon(asking.key)}
        />
      )}
    </Part>
  );
}

export interface ConnectionsDialogProps extends Omit<PartProps, 'sessionKey'> {
  /** What is shown first: a saved Connection, a new one of an Engine, or a new one from a `.env` file. */
  start?: DialogStart;
  /** Shown in place of the library's own controls of what Agents may do. */
  accessSection?: (connection: AccessTarget) => ReactNode;
  /** Closed: by OK, Cancel, Esc or a click beside it. */
  onClose: () => void;
}

/**
 * The Connections dialog, a modal over the host's window: the Connections in view listed on the left, one edited at
 * a time in General, SSH tunnel, SSL / TLS and Advanced, a draft of each kept until Apply or OK. The Explorer
 * opens it by itself; a host may open it too.
 */
export function ConnectionsDialog(props: ConnectionsDialogProps) {
  const { store, project, theme, start, accessSection, onClose } = props;
  const shared = useShared(store);
  const opened = useProject(store, project);
  useEffect(() => store.wantConnections(), [store]);
  // A Project the Connections were read without.
  const asked = useRef<string>(undefined);
  useEffect(() => {
    const { path } = opened;
    if (!path || !shared.list || shared.list.projects.some((one) => one.path === path) || asked.current === path) return;
    asked.current = path;
    store.refreshConnections();
  }, [store, opened, shared.list]);
  const ready = shared.list && opened.path !== undefined && (!opened.path || shared.list.projects.some((one) => one.path === opened.path));
  return (
    <Part store={store} theme={theme}>
      {ready && (
        <DialogView
          fetchJson={store.fetchJson}
          list={shared.list!}
          project={opened.path ?? undefined}
          start={start}
          accessSection={accessSection}
          onSaved={() => store.connectionsChanged()}
          onClose={onClose}
        />
      )}
    </Part>
  );
}

/** What a Table tab or a Console needs before it shows: the Connections, the Project and what it held. */
function useTabBase(store: AgentableStore, project: string | undefined, sessionKey: string) {
  const shared = useShared(store);
  const opened = useProject(store, project);
  const [loaded, setLoaded] = useState<string>();
  useEffect(() => store.wantConnections(), [store]);
  useEffect(() => {
    let gone = false;
    const done = () => !gone && setLoaded(sessionKey);
    store.loadSession(sessionKey).then(done, done);
    return () => {
      gone = true;
    };
  }, [store, sessionKey]);
  // A Project the Connections were read without.
  const asked = useRef<string>(undefined);
  useEffect(() => {
    const { path } = opened;
    if (!path || !shared.list || shared.list.projects.some((one) => one.path === path) || asked.current === path) return;
    asked.current = path;
    store.refreshConnections();
  }, [store, opened, shared.list]);
  const ready = loaded === sessionKey && !!shared.list && opened.path !== undefined;
  return { ready, shared, path: opened.path ?? undefined, problem: opened.problem ?? shared.problem };
}

/** Tells the host whether the tab holds unsaved work, each time that changes. */
function useUnsaved(onUnsavedChange: ((unsaved: boolean) => void) | undefined) {
  const told = useRef(false);
  const tell = useRef(onUnsavedChange);
  tell.current = onUnsavedChange;
  return useCallback((unsaved: boolean) => {
    if (told.current === unsaved) return;
    told.current = unsaved;
    tell.current?.(unsaved);
  }, []);
}

interface TabProps extends PartProps {
  /** The host's id of the tab: what it holds is kept under it. */
  tabId: string;
  connectionId: string;
  /** Whether it holds unsaved work, each time that changes. */
  onUnsavedChange?: (unsaved: boolean) => void;
}

export interface TableTabProps extends TabProps {
  schema: string;
  table: string;
  /**
   * What narrows the rows, such as where a foreign key was followed to. A new value while the tab is mounted
   * replaces its filter; with Pending changes, the user is asked first.
   */
  where?: string;
  /** A foreign key is followed: the referenced table, narrowed to the row. */
  onOpenTable?: OpenTableCallback;
  /** Hands a description of what is looked at to an Agent. */
  onAskAgent?: (text: string) => void;
}

/** One table's rows: the Grid, its filter and sort, Pending changes and their Review. */
export function TableTab(props: TableTabProps) {
  const { store, project, sessionKey, tabId, connectionId, schema, table, where, theme } = props;
  const { onOpenTable, onAskAgent, onUnsavedChange } = props;
  const { ready, shared, path, problem } = useTabBase(store, project, sessionKey);
  const item = ready ? store.itemOf(connectionId, path) : undefined;
  const projectPath = item?.project?.path;
  const tab = useMemo(
    () => ({ id: tabId, connection: { id: connectionId, project: projectPath }, schema, table, where }),
    [tabId, connectionId, projectPath, schema, table, where],
  );
  const tell = useUnsaved(onUnsavedChange);
  const onPending = useCallback(
    (count: number) => {
      store.setUnsaved(sessionKey, tabId, count ? pendingWords(count) : undefined);
      tell(count > 0);
    },
    [store, sessionKey, tabId, tell],
  );
  const onState = useCallback(
    (state: TableTabState) => store.keep(sessionKey, tabId, { ...state }),
    [store, sessionKey, tabId],
  );
  const onGuard = useCallback(
    (confirm: () => Promise<boolean>) => store.guard(sessionKey, tabId, { confirm }),
    [store, sessionKey, tabId],
  );
  return (
    <Part store={store} theme={theme}>
      {problem && (
        <p role="alert" className="banner-danger m-2">
          {problem}
        </p>
      )}
      {!ready ? (
        <p className="help m-3">Loading…</p>
      ) : (
        <TableView
          key={projectPath ?? ''}
          fetchJson={store.fetchJson}
          tab={tab}
          item={item}
          shown
          reloadKey={shared.schemaVersion}
          initial={store.stateOf(sessionKey, tabId) as TableTabState | undefined}
          onState={onState}
          onPending={onPending}
          onGuard={onGuard}
          onReconnected={() => store.connectionsChanged()}
          onOpenTable={onOpenTable && ((to, toSchema, toTable, toWhere) => onOpenTable(to.connection.id, toSchema, toTable, toWhere))}
          onAskAgent={onAskAgent}
        />
      )}
    </Part>
  );
}

export type ConsoleProps = TabProps;

/** What a Console holds, as kept across a reload. */
interface ConsoleState {
  text: string;
  manual?: boolean;
  database?: string;
  /** The text as it was last saved as a Saved query: SQL other than that is unsaved work. */
  saved?: string;
}

/** A query console on one Connection: run, explain, format, the transaction mode, Result, Plan and Messages. */
export function Console(props: ConsoleProps) {
  const { store, project, sessionKey, tabId, connectionId, theme, onUnsavedChange } = props;
  const { ready, path, problem } = useTabBase(store, project, sessionKey);
  const item = ready ? store.itemOf(connectionId, path) : undefined;
  const session = store.consoleOf(sessionKey, tabId);
  const [manual, setManual] = useState<boolean>();
  /** What was picked since it mounted; no `name`: the Connection's own. */
  const [picked, setPicked] = useState<{ name?: string }>();
  const kept = ready ? (store.stateOf(sessionKey, tabId) as ConsoleState | undefined) : undefined;
  const text = useRef<string>(undefined);
  const tab = useMemo((): ConsoleTab | undefined => {
    if (!ready) return undefined;
    return {
      id: session.id,
      connection: { id: connectionId, project: item?.project?.path },
      title: item?.connection.name ?? 'console',
      text: text.current ?? kept?.text ?? '',
      manual: manual ?? kept?.manual,
      database: picked ? picked.name : kept?.database,
    };
  }, [ready, session.id, connectionId, item, kept, manual, picked]);
  const tell = useUnsaved(onUnsavedChange);
  const save = (change: Partial<ConsoleState>) => {
    const before = store.stateOf(sessionKey, tabId) as ConsoleState | undefined;
    const now = {
      text: text.current ?? before?.text ?? '',
      manual: manual ?? before?.manual,
      database: before?.database,
      saved: before?.saved,
      ...change,
    };
    store.keep(sessionKey, tabId, {
      text: now.text,
      ...(now.manual && { manual: true }),
      ...(now.database !== undefined && { database: now.database }),
      ...(now.saved !== undefined && { saved: now.saved }),
    });
    tell(store.unsavedNow(sessionKey, tabId) !== undefined);
  };
  const onTransaction = (state?: TransactionState) => {
    session.transaction = state;
    store.setUnsaved(sessionKey, tabId, state ? 'the open transaction' : undefined);
    tell(store.unsavedNow(sessionKey, tabId) !== undefined);
  };
  // SQL kept from before a reload may be unsaved already.
  useEffect(() => {
    if (ready) tell(store.unsavedNow(sessionKey, tabId) !== undefined);
  }, [ready, store, sessionKey, tabId, tell]);
  /** The host asked to close the tab, and waits for the answer; `transaction`: what would go is an open one. */
  const [closing, setClosing] = useState<{ answer: (agreed: boolean) => void; transaction: boolean }>();
  useEffect(
    () =>
      store.guard(sessionKey, tabId, {
        confirm: () =>
          new Promise<boolean>((resolve) =>
            setClosing({
              transaction: !!session.transaction,
              answer: (agreed: boolean) => {
                setClosing(undefined);
                resolve(agreed);
              },
            }),
          ),
      }),
    [store, sessionKey, tabId, session],
  );
  return (
    <Part store={store} theme={theme}>
      {problem && (
        <p role="alert" className="banner-danger m-2">
          {problem}
        </p>
      )}
      {!tab ? (
        <p className="help m-3">Loading…</p>
      ) : (
        <ConsoleView
          fetchJson={store.fetchJson}
          tab={tab}
          item={item}
          shown
          session={session}
          onChange={(next) => {
            text.current = next;
            save({ text: next });
          }}
          onConnected={() => {}}
          projects={path ? [path] : []}
          onSaved={() => save({ saved: text.current ?? (store.stateOf(sessionKey, tabId) as ConsoleState | undefined)?.text ?? '' })}
          onManual={(next) => {
            setManual(next);
            save({ manual: next });
          }}
          onDatabase={(name) => {
            setPicked({ name });
            save({ database: name });
          }}
          onTransaction={onTransaction}
          onReconnected={() => store.connectionsChanged()}
        />
      )}
      {closing && (
        <Dialog aria-label={`Close ${tab?.title ?? 'console'}?`} onClose={() => closing.answer(false)}>
          <div className="flex flex-col gap-3">
            <h2 className="h m-0 text-[20px] wrap-anywhere">Close {tab?.title ?? 'console'}?</h2>
            <p className="m-0">
              {closing.transaction
                ? 'It has a transaction open. Closing rolls it back: what was not committed is gone.'
                : 'Its SQL is not saved as a query. Closing loses it.'}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn" onClick={() => closing.answer(false)}>
                Keep open
              </button>
              <button type="button" className="btn btn-primary" onClick={() => closing.answer(true)}>
                {closing.transaction ? 'Roll back and close' : 'Close without saving'}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </Part>
  );
}
