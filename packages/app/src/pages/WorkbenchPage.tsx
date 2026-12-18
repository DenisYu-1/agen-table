import {
  API_PATHS,
  safetyOf,
  type ConnectionRef,
  type HistoryEntry,
  type ProjectConnections,
  type SavedQueryRef,
  type TransactionState,
} from '@agentable/shared';
import { ChevronsDownUp, Database, History, RefreshCw, Search, Settings, SquareTerminal, Star } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { ConnectionSwitcher } from '../components/ConnectionSwitcher.tsx';
import { ConnectQuestionDialogs } from '../components/ConnectQuestionDialogs.tsx';
import { ConsoleTabs } from '../components/ConsoleTabs.tsx';
import { ConsoleView } from '../components/ConsoleView.tsx';
import { DiscardDialog } from '../components/DiscardDialog.tsx';
import { TableTab, type TableTabRef } from '../components/TableTab.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { TierTag } from '../components/Safety.tsx';
import { ExplorerTree, type Row } from '../components/ExplorerTree.tsx';
import { ModifyTable } from '../components/ModifyTable.tsx';
import { MenuItem, RowMenu } from '../components/RowMenu.tsx';
import { GoTo } from '../components/GoTo.tsx';
import { HistoryList } from '../components/HistoryList.tsx';
import { SavedQueryList } from '../components/SavedQueryList.tsx';
import { Brand, ThemeButton } from '../components/TopBar.tsx';
import { newId, useConsoles, type ConsoleTab } from '../consoles.ts';
import { versionLabel } from '../engines.ts';
import { nodeId, tablesOf, useExplorer } from '../explorer.ts';
import { readHistoryEntry, useHistory } from '../history.ts';
import { databaseOf, keyOf, type Item } from '../home.ts';
import { readSavedQuery, useSavedQueries } from '../savedQueries.ts';

/** The rail's tool windows, one of which may be open beside the work. */
const PANELS = [
  { id: 'explorer', title: 'Explorer', Icon: Database },
  { id: 'queries', title: 'Saved queries', Icon: Star },
  { id: 'history', title: 'History', Icon: History },
] as const;

/** What names the Connection of an Item, and the Project it is in. */
const refOf = ({ connection, project }: Item): ConnectionRef => ({ id: connection.id, project: project?.path });

/** A call to show the workbench, on one Connection or as it was left. A new object each time. */
export interface WorkbenchRequest {
  on?: ConnectionRef;
}

interface Props {
  fetchJson: FetchJson;
  /** The server's name and version. */
  status: string;
  /** It stays mounted while other pages show, so that nothing in it is lost. */
  shown: boolean;
  request: WorkbenchRequest;
  onHome: () => void;
  onSettings: () => void;
  onToggleTheme: () => void;
  onNew: (projects: ProjectConnections[]) => void;
  /** Told how many Consoles have a transaction open, whenever that changes. */
  onTransactions?: (count: number) => void;
}

/** The design's workbench: the explorer beside what is being worked on. */
export function WorkbenchPage(props: Props) {
  const { fetchJson, status, shown, request, onHome, onSettings, onToggleTheme, onNew, onTransactions } = props;
  /** Go to is open. */
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState<{ row: Row; x: number; y: number }>();
  const [modify, setModify] = useState<Row>();
  const explorer = useExplorer(fetchJson, shown, shown && searching);
  const { list, items, connected, attempts, select, problem } = explorer;
  const [chosen, setChosen] = useState<string>();
  const [panel, setPanel] = useState<(typeof PANELS)[number]['id'] | undefined>('explorer');
  const queries = useSavedQueries(fetchJson, shown && (panel === 'queries' || searching));
  const history = useHistory(fetchJson, shown && panel === 'history');
  const panelTitle = PANELS.find(({ id }) => id === panel)?.title;
  const [openFailure, setOpenFailure] = useState<string>();

  useEffect(() => {
    if (!request.on) return;
    const key = keyOf(request.on.id, request.on.project);
    setChosen(key);
    select(nodeId(key));
  }, [request, select]);

  // Without a choice, or with one that is gone: one that is connected, or the first.
  const current = items.find(({ key }) => key === chosen) ?? items.find(({ key }) => connected[key]) ?? items[0];
  const live = current && connected[current.key];
  const asking = items.find(({ key }) => attempts[key]?.questions);
  const switchTo = (item: Item) => {
    setChosen(item.key);
    select(nodeId(item.key));
  };

  const consoles = useConsoles(fetchJson);
  /** The tables that are open. Their rows are read again when the page is, so they are not kept. */
  const [tables, setTables] = useState<TableTabRef[]>([]);
  /** The table that shows; none, and the Console does. */
  /** Counts the schema changes made here: open tables read their structure and rows again. */
  const [schemaVersion, setSchemaVersion] = useState(0);
  const [tableShown, setTableShown] = useState<string>();
  const activeTable = tables.find(({ id }) => id === tableShown);
  const tableItemOf = ({ connection }: TableTabRef) =>
    items.find(({ key }) => key === keyOf(connection.id, connection.project));
  const openTable = (item: Item, schema: string, table: string, where?: string) => {
    const connection = refOf(item);
    const same = (tab: TableTabRef) =>
      tab.connection.id === connection.id &&
      tab.connection.project === connection.project &&
      tab.schema === schema &&
      tab.table === table &&
      tab.where === where;
    const found = tables.find(same);
    const tab = found ?? { id: newId(), connection, schema, table, ...(where !== undefined && { where }) };
    if (!found) setTables((now) => [...now, tab]);
    setTableShown(tab.id);
    setChosen(item.key);
  };
  const showTable = (tab: TableTabRef) => {
    setTableShown(tab.id);
    setChosen(keyOf(tab.connection.id, tab.connection.project));
  };
  /** How many changes each table tab has pending, by its id. */
  const [unsaved, setUnsaved] = useState<Record<string, number>>({});
  const [discarding, setDiscarding] = useState<TableTabRef>();
  const closeTable = (tab: TableTabRef, agreed = false) => {
    if (unsaved[tab.id] && !agreed) return setDiscarding(tab);
    setDiscarding(undefined);
    const left = tables.filter(({ id }) => id !== tab.id);
    setTables(left);
    if (tableShown === tab.id) {
      const next = left[Math.min(tables.indexOf(tab), left.length - 1)];
      if (next) showTable(next);
      else setTableShown(undefined);
    }
  };
  /** The version each Console's own session said, by its tab's id. */
  const [versions, setVersions] = useState<Record<string, string>>({});
  const itemOf = ({ connection }: ConsoleTab) =>
    items.find(({ key }) => key === keyOf(connection.id, connection.project));
  /** A new Console shows, over a table tab that was on screen. */
  const openConsole: typeof consoles.open = (...args) => {
    setTableShown(undefined);
    return consoles.open(...args);
  };
  const newConsole =
    consoles.loaded && current
      ? () => openConsole(refOf(current))
      : undefined;
  /** A Saved query says nothing of where to run it: it opens on the current Connection. */
  const openSaved =
    consoles.loaded && current
      ? (query: SavedQueryRef) => {
          setOpenFailure(undefined);
          readSavedQuery(fetchJson, query).then(
            ({ text }) => openConsole(refOf(current), text, query),
            (error) => {
              setOpenFailure(errorText(error));
              // Where it is said, if Go to was asked with that panel put away.
              setPanel('queries');
              queries.reload();
            },
          );
        }
      : undefined;
  /** An entry whose Connection is gone: it opens on the current one only once the user agrees. */
  const [elsewhere, setElsewhere] = useState<{ entry: HistoryEntry; on: ConnectionRef }>();
  const openOn = ({ id, connection, database }: HistoryEntry, on: ConnectionRef) => {
    // The database is of the server it ran on: another Connection opens on its own.
    const ran = keyOf(connection.id, connection.project) === keyOf(on.id, on.project);
    const item = items.find(({ key }) => key === keyOf(on.id, on.project));
    const picked =
      ran && item && item.connection.engine !== 'sqlite' && database !== databaseOf(item) ? database : undefined;
    setElsewhere(undefined);
    setOpenFailure(undefined);
    readHistoryEntry(fetchJson, id).then(
      ({ sql }) => {
        openConsole(on, sql, undefined, picked);
        setChosen(keyOf(on.id, on.project));
      },
      (error) => {
        setOpenFailure(errorText(error));
        history.reload();
      },
    );
  };
  /** An entry opens on the Connection it ran on; when that is gone, the user is asked about the current one. */
  const openEntry =
    consoles.loaded && current
      ? (entry: HistoryEntry) => {
          const { connection } = entry;
          const there = items.some(({ key }) => key === keyOf(connection.id, connection.project));
          if (there) openOn(entry, connection);
          else setElsewhere({ entry, on: refOf(current) });
        }
      : undefined;
  /** What each Console has open, by its tab's id. */
  const [transactions, setTransactions] = useState<Record<string, TransactionState>>({});
  const noteTransaction = (id: string, state?: TransactionState) =>
    setTransactions((now) => {
      if (now[id] === state) return now;
      const next = { ...now };
      if (state) next[id] = state;
      else delete next[id];
      return next;
    });
  const inTransaction = new Set(Object.keys(transactions));
  // A host that unmounts the app rolls these back, which nothing here can stop: it is told, to guard its own way out.
  const open = inTransaction.size;
  useEffect(() => onTransactions?.(open), [onTransactions, open]);
  useEffect(() => () => onTransactions?.(0), [onTransactions]);
  /** The ids of those with one, as one text: what the effect below depends on. */
  const uncommitted = [...inTransaction].join(' ');
  // Quitting, or closing the page, asks first. Left all the same, the sessions are closed, which rolls back:
  // nobody could end their transactions any more.
  useEffect(() => {
    if (!uncommitted) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Browsers before `preventDefault` did it.
      event.returnValue = '';
    };
    const leave = () => {
      for (const id of uncommitted.split(' ')) {
        const path = `${API_PATHS.consoles}?${new URLSearchParams({ console: id })}`;
        fetchJson(path, { method: 'DELETE' }).catch(() => {});
      }
    };
    window.addEventListener('beforeunload', ask);
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('beforeunload', ask);
      window.removeEventListener('pagehide', leave);
    };
  }, [fetchJson, uncommitted]);
  /** The tab that is to be closed, once the user has agreed to losing its transaction. */
  const [closing, setClosing] = useState<ConsoleTab>();
  // The Console on screen makes its Connection the current one.
  const showConsole = (tab: ConsoleTab) => {
    setTableShown(undefined);
    consoles.show(tab.id);
    setChosen(keyOf(tab.connection.id, tab.connection.project));
  };
  const closeConsole = (tab: ConsoleTab, agreed = false) => {
    if (transactions[tab.id] && !agreed) return setClosing(tab);
    setClosing(undefined);
    const left = consoles.tabs.filter(({ id }) => id !== tab.id);
    const next = left[Math.min(consoles.tabs.indexOf(tab), left.length - 1)];
    if (tab === consoles.active && next) {
      if (!tableShown) showConsole(next);
      else consoles.show(next.id);
    }
    consoles.close(tab.id);
  };
  const openGoTo = () => {
    // What failed, or may have changed on disk, is read again.
    explorer.retry();
    queries.reload();
    setSearching(true);
  };
  const shortcuts = useRef({ newConsole, openGoTo });
  useEffect(() => {
    shortcuts.current = { newConsole, openGoTo };
  });
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      const { target, key, shiftKey, altKey, metaKey, ctrlKey, defaultPrevented } = event;
      if (!(metaKey || ctrlKey)) return;
      const newOne = key.toLowerCase() === 'l' && shiftKey;
      // The editor's own use of the keys comes first: on a Mac, Ctrl+K cuts the rest of the line.
      const search = key.toLowerCase() === 'k' && !shiftKey && !altKey && !defaultPrevented;
      if (!newOne && !search) return;
      // Keys pressed elsewhere on a host's page are the host's.
      if (target !== document.body && !(target as Element).closest?.('.agentable')) return;
      if ((target as Element).closest?.('dialog')) return;
      event.preventDefault();
      if (newOne) shortcuts.current.newConsole?.();
      else shortcuts.current.openGoTo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown]);

  const activeHere =
    consoles.active && current && itemOf(consoles.active)?.key === current.key ? consoles.active : undefined;
  const serverVersion = live?.serverVersion ?? (activeHere && versions[activeHere.id]);
  const activeItem = !activeTable && consoles.active ? itemOf(consoles.active) : undefined;
  const mode =
    activeItem && !safetyOf(activeItem.connection).readOnly
      ? consoles.active?.manual
        ? 'Manual commit'
        : 'Auto-commit'
      : undefined;

  return (
    <div className={shown ? 'flex min-h-0 flex-1 flex-col' : undefined} hidden={!shown}>
      <div className="envbar" data-color={current?.connection.color} />
      <header className="topbar">
        <Brand onClick={onHome} />
        <span className="vr" />
        <ConnectionSwitcher
          items={items}
          current={current}
          live={live}
          onSwitch={switchTo}
          onAll={onHome}
          onNew={() => onNew(list?.projects ?? [])}
        />
        <div className="flex min-w-0 flex-1 justify-center">
          <button type="button" className="search w-full max-w-[420px]" aria-label="Go to" onClick={openGoTo}>
            <Search size={14} strokeWidth={1.5} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left">Go to table, saved query or connection</span>
            <span className="kbd">⌘K</span>
          </button>
        </div>
        <ThemeButton onClick={onToggleTheme} />
        <button type="button" className="ib" onClick={onSettings} aria-label="Settings" title="Settings">
          <Settings size={15} strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="rail" aria-label="Tool windows">
          {PANELS.map(({ id, title, Icon }) => (
            <button
              key={id}
              type="button"
              className="ib"
              aria-pressed={panel === id}
              aria-label={title}
              title={title}
              onClick={() => {
                setOpenFailure(undefined);
                setPanel(panel === id ? undefined : id);
              }}
            >
              <Icon size={17} strokeWidth={1.5} aria-hidden />
            </button>
          ))}
        </nav>
        {panel && (
          <aside aria-label={panelTitle} className="flex min-h-0 w-[276px] flex-none flex-col border-r border-divider">
            <div className="panelhead">
              <span className="cap flex-1 pl-1">{panelTitle}</span>
              <button
                type="button"
                className="ib"
                aria-label="Refresh"
                title="Refresh"
                onClick={panel === 'history' ? history.reload : panel === 'queries' ? queries.reload : explorer.refresh}
              >
                <RefreshCw size={14} strokeWidth={1.5} aria-hidden />
              </button>
              <button
                type="button"
                className="ib"
                aria-label="New console"
                title="New console (⇧⌘L)"
                disabled={!newConsole}
                onClick={newConsole}
              >
                <SquareTerminal size={14} strokeWidth={1.5} aria-hidden />
              </button>
              {panel === 'explorer' && (
                <button
                  type="button"
                  className="ib"
                  onClick={explorer.collapseAll}
                  aria-label="Collapse all"
                  title="Collapse all"
                >
                  <ChevronsDownUp size={14} strokeWidth={1.5} aria-hidden />
                </button>
              )}
            </div>
            {panel === 'history' ? (
              <HistoryList
                list={history.list}
                failure={openFailure ?? history.failure}
                search={history.search}
                onSearch={history.setSearch}
                onOpen={openEntry}
              />
            ) : panel === 'queries' ? (
              <SavedQueryList list={queries.list} failure={openFailure ?? queries.failure} onOpen={openSaved} />
            ) : (
              <>
                {problem && (
                  <p role="alert" className="banner-danger m-2">
                    {problem}
                  </p>
                )}
                {[
                  list?.problem,
                  list?.projectsProblem,
                  ...(list?.projects.map((project) => project.problem) ?? []),
                ].map(
                  (text) =>
                    text && (
                      <p key={text} role="alert" className="banner-danger m-2">
                        {text}
                      </p>
                    ),
                )}
                {list && !items.length && <p className="help m-0 p-3">No connections yet.</p>}
                <ExplorerTree
                  explorer={explorer}
                  onOpenTable={openTable}
                  onRowMenu={(row, at) => row.table && setMenu({ row, ...at })}
                />
              </>
            )}
          </aside>
        )}
        <main className="flex min-h-0 min-w-[300px] flex-1 flex-col">
          {consoles.problem && (
            <p role="alert" className="banner-danger m-2">
              {consoles.problem}
            </p>
          )}
          {(consoles.tabs.length > 0 || tables.length > 0) && (
            <ConsoleTabs
              tabs={consoles.tabs}
              active={consoles.active}
              tables={tables}
              activeTable={activeTable}
              onShowTable={showTable}
              onCloseTable={closeTable}
              tableItemOf={tableItemOf}
              inTransaction={inTransaction}
              itemOf={itemOf}
              onShow={showConsole}
              onClose={(tab) => closeConsole(tab)}
              onNew={newConsole}
            />
          )}
          {consoles.tabs.map((tab) => (
            <ConsoleView
              key={tab.id}
              fetchJson={fetchJson}
              tab={tab}
              item={itemOf(tab)}
              shown={shown && tab === consoles.active && !activeTable}
              onChange={(text) => consoles.write(tab.id, text)}
              onConnected={(version) => {
                setVersions((now) => ({ ...now, [tab.id]: version }));
                // Said after each run, which the history now has.
                history.reload();
              }}
              projects={list?.projects.map((project) => project.path) ?? []}
              onSaved={queries.reload}
              onManual={(manual) => consoles.setManual(tab.id, manual)}
              onDatabase={(database) => consoles.setDatabase(tab.id, database)}
              onTransaction={(state) => noteTransaction(tab.id, state)}
              onReconnected={explorer.reload}
            />
          ))}
          {tables.map((tab) => (
            <TableTab
              key={tab.id}
              fetchJson={fetchJson}
              tab={tab}
              item={tableItemOf(tab)}
              shown={shown && tab === activeTable}
              onOpenTable={openTable}
              reloadKey={schemaVersion}
              onReconnected={explorer.reload}
              onPending={(count) => setUnsaved((now) => (now[tab.id] === count ? now : { ...now, [tab.id]: count }))}
            />
          ))}
          {consoles.loaded && !consoles.tabs.length && !tables.length && (
            <div className="flex flex-1 flex-col items-center justify-center gap-1 p-4 text-center">
              <h1 className="h m-0 text-[22px]">Nothing open</h1>
              <p className="help m-0">
                Connect in the explorer to see what is in a database, or press ⇧⌘L for a console.
              </p>
            </div>
          )}
        </main>
      </div>

      <footer className="statusbar">
        {current && (
          <span className="flex items-center gap-1.5">
            <span className={`dot${serverVersion ? ' live' : ''}`} aria-hidden />
            {current.connection.name} ·{' '}
            {serverVersion ? versionLabel(current.connection.engine, serverVersion) : 'not connected'}
          </span>
        )}
        {mode && (
          <span>
            {mode}
            {consoles.active && inTransaction.has(consoles.active.id) && ' · transaction open'}
          </span>
        )}
        <span className="flex-1" />
        <span className="font-mono">{status}</span>
      </footer>

      {menu && (
        <RowMenu label={menu.row.label} x={menu.x} y={menu.y} onClose={() => setMenu(undefined)}>
          <MenuItem
            label="Modify table…"
            disabled={!connected[menu.row.item.key]}
            onClick={() => {
              setModify(menu.row);
              setMenu(undefined);
            }}
          />
        </RowMenu>
      )}
      {modify && connected[modify.item.key] && (
        <ModifyTable
          fetchJson={fetchJson}
          row={modify}
          live={connected[modify.item.key]!}
          onApplied={() => {
            explorer.refresh();
            setSchemaVersion((now) => now + 1);
          }}
          onClose={() => setModify(undefined)}
        />
      )}
      {shown && searching && (
        <GoTo
          items={items}
          found={tablesOf(items, connected)}
          queries={queries.list}
          queriesProblem={queries.failure}
          onTable={(table) => {
            setPanel('explorer');
            explorer.reveal(table);
          }}
          onQuery={openSaved}
          onConnection={switchTo}
          onClose={() => setSearching(false)}
        />
      )}

      {shown && elsewhere && current && (
        <Dialog aria-label="Open on another connection?" onClose={() => setElsewhere(undefined)}>
          <div className="flex flex-col gap-3">
            <h2 className="h m-0 text-[20px]">Open on another connection?</h2>
            <p className="m-0">
              The connection this ran on, <strong>{elsewhere.entry.connectionName}</strong>, is gone. Open it on{' '}
              <strong>{current.connection.name}</strong>?
            </p>
            <p className="m-0 flex items-center gap-2">
              <TierTag tier={safetyOf(current.connection).tier} />
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn" onClick={() => setElsewhere(undefined)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => openOn(elsewhere.entry, elsewhere.on)}>
                Open on {current.connection.name}
              </button>
            </div>
          </div>
        </Dialog>
      )}

      {shown && discarding && (
        <DiscardDialog
          count={unsaved[discarding.id] ?? 0}
          onKeep={() => setDiscarding(undefined)}
          onDiscard={() => closeTable(discarding, true)}
        />
      )}

      {shown && closing && (
        <Dialog aria-label={`Close ${closing.title}?`} onClose={() => setClosing(undefined)}>
          <div className="flex flex-col gap-3">
            <h2 className="h m-0 text-[20px] wrap-anywhere">Close {closing.title}?</h2>
            <p className="m-0">It has a transaction open. Closing rolls it back: what was not committed is gone.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn" onClick={() => setClosing(undefined)}>
                Keep open
              </button>
              <button type="button" className="btn btn-primary" onClick={() => closeConsole(closing, true)}>
                Roll back and close
              </button>
            </div>
          </div>
        </Dialog>
      )}

      {/* A modal dialog in a hidden page would show nothing and block everything. */}
      {shown && asking && (
        <ConnectQuestionDialogs
          key={asking.key}
          questions={attempts[asking.key]!.questions!}
          connection={asking.connection}
          onAnswer={(more) => explorer.connect(asking, { ...attempts[asking.key]!.answers, ...more })}
          onCancel={() => explorer.abandon(asking.key)}
          onDismissHostKey={() => explorer.abandon(asking.key)}
        />
      )}
    </div>
  );
}
