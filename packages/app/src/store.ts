/**
 * The one client store an Embedding host creates and hands to the Explorer, each Table tab and each Console,
 * wherever it mounts them. Through it they share the Connections that were read, a table to reveal in the
 * Explorer, and what each tab holds, which is kept on the server by session key and tab id.
 */
import { API_PATHS, type ConnectionList, type TabStates, type TransactionState } from '@agentable/shared';
import { errorText, type FetchJson } from './api.ts';
import { newId } from './consoles.ts';
import { pendingCount, pendingFromJson, type PendingJson } from './gridEdits.ts';
import type { Item } from './home.ts';
import { keyOf } from './home.ts';

type Listener = () => void;

/** What a mounted Table tab or Console answers when the host wants to close it. */
export interface Guard {
  /** Asks the user, and answers whether what is unsaved may go. */
  confirm: () => Promise<boolean>;
}

/** A table the Explorer is to select. */
export interface Reveal {
  connectionId: string;
  schema: string;
  table: string;
}

/** Saved this long after the last change. */
const SAVE_AFTER_MS = 300;

/** The words for a Table tab's Pending changes. */
export const pendingWords = (count: number) => `${count} pending ${count === 1 ? 'change' : 'changes'}`;

/** What a tab's kept state would lose: a Table tab's Pending changes, a Console's SQL not saved as a query. */
function unsavedIn(state: Record<string, unknown> | undefined): string | undefined {
  if (!state) return undefined;
  const { pending, text, saved } = state;
  if (pending) {
    const count = pendingCount(pendingFromJson(pending as PendingJson));
    return count > 0 ? pendingWords(count) : undefined;
  }
  if (typeof text === 'string' && text.trim() !== '' && text !== saved) return 'the SQL that is not saved as a query';
  return undefined;
}

const tabKey = (sessionKey: string, tabId: string) => JSON.stringify([sessionKey, tabId]);

export class AgentableStore {
  /** @internal */
  readonly fetchJson: FetchJson;
  private listeners = new Set<Listener>();
  private list?: ConnectionList;
  private listProblem?: string;
  private reading?: Promise<void>;
  /** Each Project folder the host named, as the server knows it. */
  private projects = new Map<string, Promise<string>>();
  private sessions = new Map<string, Promise<TabStates['tabs']>>();
  private states = new Map<string, Record<string, unknown>>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private unsaved = new Map<string, string>();
  private guards = new Map<string, Guard>();
  private consoles = new Map<string, { id: string; used: boolean; transaction?: TransactionState }>();
  private revealListeners = new Set<(reveal: Reveal) => void>();
  /** Counts the schema changes made through any part: open tables read their structure and rows again. */
  schemaVersion = 0;
  /** Counts the times the Connections were changed through the Connections dialog: the Explorer reads them again. */
  connectionsVersion = 0;

  constructor(fetchJson: FetchJson) {
    this.fetchJson = fetchJson;
    if (typeof window === 'undefined') return;
    // What is unsaved goes out with the page, and sessions with a transaction are closed, which rolls back.
    window.addEventListener('pagehide', () => {
      this.flush();
      for (const { id, used } of this.consoles.values()) if (used) this.closeConsole(id);
    });
    window.addEventListener('beforeunload', (event) => {
      this.flush();
      if ([...this.consoles.values()].some(({ transaction }) => transaction)) event.preventDefault();
    });
  }

  // ----- The host's part -----

  /**
   * Whether the tab holds what closing it would lose: Pending changes, a Console's SQL not saved as a Saved query, or
   * its open transaction. A tab not mounted since the page loaded is answered from what the server kept of it.
   */
  async hasUnsavedWork(sessionKey: string, tabId: string): Promise<boolean> {
    return (await this.unsavedWork(sessionKey, tabId)) !== undefined;
  }

  /**
   * Asks the user, in the tab, whether its unsaved work may go, and answers that. Answers `true` at once when there
   * is none. A tab that is not mounted is asked with the browser's own dialog.
   */
  async confirmDiscard(sessionKey: string, tabId: string): Promise<boolean> {
    const key = tabKey(sessionKey, tabId);
    const what = await this.unsavedWork(sessionKey, tabId);
    if (what === undefined) return true;
    const guard = this.guards.get(key);
    if (guard) return guard.confirm();
    return window.confirm(`Discard ${what}?`);
  }

  /** The tab was closed for good: what it held is forgotten, and a Console's session is closed. */
  forget(sessionKey: string, tabId: string) {
    const key = tabKey(sessionKey, tabId);
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.states.delete(key);
    this.unsaved.delete(key);
    this.guards.delete(key);
    const console = this.consoles.get(key);
    if (console?.used) this.closeConsole(console.id);
    this.consoles.delete(key);
    const path = `${API_PATHS.tabStates}?${new URLSearchParams({ session: sessionKey, tab: tabId })}`;
    this.fetchJson(path, { method: 'DELETE' }).catch(() => {});
    this.notify();
  }

  // ----- Shared between the parts; @internal -----

  /** @internal */
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private notify() {
    // A new object each time, for `useSyncExternalStore` to see a change.
    const { list, listProblem: problem, schemaVersion, connectionsVersion } = this;
    this.snapshot = { list, problem, schemaVersion, connectionsVersion };
    for (const listener of this.listeners) listener();
  }

  private snapshot: { list?: ConnectionList; problem?: string; schemaVersion: number; connectionsVersion: number } = {
    schemaVersion: 0,
    connectionsVersion: 0,
  };
  /** @internal */
  getSnapshot = () => this.snapshot;

  /** @internal The Explorer read the Connections: the tabs take them too. */
  putConnections(list: ConnectionList | undefined) {
    if (!list || list === this.list) return;
    this.list = list;
    this.listProblem = undefined;
    this.notify();
  }

  /** @internal Reads the Connections, unless they were read. */
  wantConnections() {
    if (this.list || this.reading) return;
    this.reading = this.fetchJson(API_PATHS.connections).then(
      (found) => {
        this.reading = undefined;
        this.putConnections(found as ConnectionList);
      },
      (reason) => {
        this.reading = undefined;
        this.listProblem = errorText(reason);
        this.notify();
      },
    );
  }

  /** @internal Reads the Connections again. */
  refreshConnections() {
    this.list = undefined;
    this.wantConnections();
  }

  /** @internal The path the server knows a Project folder by, once it is opened there. */
  openProject(folder: string): Promise<string> {
    let opened = this.projects.get(folder);
    if (!opened) {
      opened = this.fetchJson(API_PATHS.projects, { method: 'POST', body: { path: folder } }).then(
        (answer) => (answer as { path: string }).path,
      );
      // A failure is tried again the next time.
      opened.catch(() => this.projects.delete(folder));
      this.projects.set(folder, opened);
    }
    return opened;
  }

  /** @internal A Connection by its id: the Project's first, then the Personal one. */
  itemOf(connectionId: string, project: string | undefined): Item | undefined {
    const inProject = this.list?.projects.find(({ path }) => path === project);
    const there = inProject?.connections.find(({ id }) => id === connectionId);
    if (there && inProject) return { key: keyOf(there.id, inProject.path), connection: there, project: inProject };
    const mine = this.list?.connections.find(({ id }) => id === connectionId);
    return mine && { key: keyOf(mine.id), connection: mine };
  }

  /** @internal What the tabs of a session held, read once. */
  loadSession(sessionKey: string): Promise<TabStates['tabs']> {
    let loaded = this.sessions.get(sessionKey);
    if (!loaded) {
      loaded = this.fetchJson(`${API_PATHS.tabStates}?${new URLSearchParams({ session: sessionKey })}`).then(
        (answer) => {
          const { tabs } = answer as TabStates;
          for (const [tabId, state] of Object.entries(tabs)) {
            const key = tabKey(sessionKey, tabId);
            if (!this.states.has(key)) this.states.set(key, state);
          }
          return tabs;
        },
      );
      loaded.catch(() => this.sessions.delete(sessionKey));
      this.sessions.set(sessionKey, loaded);
    }
    return loaded;
  }

  /** @internal What a tab holds, as it was last kept. */
  stateOf(sessionKey: string, tabId: string): Record<string, unknown> | undefined {
    return this.states.get(tabKey(sessionKey, tabId));
  }

  /** @internal Keeps what a tab holds, here at once and on the server shortly. */
  keep(sessionKey: string, tabId: string, state: Record<string, unknown>) {
    const key = tabKey(sessionKey, tabId);
    this.states.set(key, state);
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => this.send(sessionKey, tabId), SAVE_AFTER_MS),
    );
  }

  private send(sessionKey: string, tabId: string) {
    const key = tabKey(sessionKey, tabId);
    this.timers.delete(key);
    const state = this.states.get(key);
    if (!state) return;
    const path = `${API_PATHS.tabStates}?${new URLSearchParams({ session: sessionKey, tab: tabId })}`;
    // Tried again with the next change.
    this.fetchJson(path, { method: 'PUT', body: state }).catch(() => {});
  }

  private flush() {
    for (const key of [...this.timers.keys()]) {
      clearTimeout(this.timers.get(key));
      const [sessionKey, tabId] = JSON.parse(key) as [string, string];
      this.send(sessionKey, tabId);
    }
  }

  /** What closing the tab would lose, in words, once what the server kept of its session was read. */
  private async unsavedWork(sessionKey: string, tabId: string): Promise<string | undefined> {
    // Unread, what is in this page is all there is to go by.
    await this.loadSession(sessionKey).catch(() => {});
    return this.unsavedNow(sessionKey, tabId);
  }

  /**
   * @internal What closing the tab would lose, in words; `undefined`, nothing. What a mounted tab told (its
   * Pending changes, a Console's transaction), else what its kept state holds.
   */
  unsavedNow(sessionKey: string, tabId: string): string | undefined {
    const key = tabKey(sessionKey, tabId);
    return this.unsaved.get(key) ?? unsavedIn(this.states.get(key));
  }

  /** @internal What closing the tab would lose, in words; `undefined`, nothing. */
  setUnsaved(sessionKey: string, tabId: string, what: string | undefined) {
    const key = tabKey(sessionKey, tabId);
    if (what === undefined) this.unsaved.delete(key);
    else this.unsaved.set(key, what);
  }

  /** @internal A mounted tab asks the user itself. */
  guard(sessionKey: string, tabId: string, guard: Guard) {
    const key = tabKey(sessionKey, tabId);
    this.guards.set(key, guard);
    return () => {
      if (this.guards.get(key) === guard) this.guards.delete(key);
    };
  }

  /**
   * @internal The session of a Console tab on the server, for as long as the page is open: it outlives the
   * component, which a host may unmount while another tab shows.
   */
  consoleOf(sessionKey: string, tabId: string) {
    const key = tabKey(sessionKey, tabId);
    let console = this.consoles.get(key);
    if (!console) {
      // Names a session on the server: no two pages may pick the same one.
      console = { id: newId(), used: false };
      this.consoles.set(key, console);
    }
    return console;
  }

  private closeConsole(id: string) {
    const path = `${API_PATHS.consoles}?${new URLSearchParams({ console: id })}`;
    this.fetchJson(path, { method: 'DELETE' }).catch(() => {});
  }

  /** @internal Asks the Explorer to select a table. */
  reveal(reveal: Reveal) {
    for (const listener of this.revealListeners) listener(reveal);
  }

  /** @internal */
  onReveal(listener: (reveal: Reveal) => void) {
    this.revealListeners.add(listener);
    return () => void this.revealListeners.delete(listener);
  }

  /** @internal Connections were saved or removed: every part reads them again. */
  connectionsChanged() {
    this.connectionsVersion++;
    this.notify();
    // Read in the background: what the tabs show stays meanwhile.
    this.fetchJson(API_PATHS.connections).then(
      (found) => this.putConnections(found as ConnectionList),
      () => {},
    );
  }

  /** @internal A table's structure was changed. */
  schemaChanged() {
    this.schemaVersion++;
    this.notify();
  }
}

/** The store the Explorer, Table tabs and Consoles of one host page share. `fetchJson` as `createFetchJson` makes it. */
export const createAgentableStore = (fetchJson: FetchJson) => new AgentableStore(fetchJson);
