/**
 * The workbench's Console tabs: which are open, on which Connection, and which one shows. The server keeps
 * them, so that they are there again after a restart.
 */
import { API_PATHS, type ConnectionRef, type OpenConsoles, type SavedQueryRef } from '@agentable/shared';
import { useEffect, useRef, useState } from 'react';
import { errorText, type FetchJson } from './api.ts';

export interface ConsoleTab {
  /** Names its session on the server: no two pages may pick the same one, so it is new each time. */
  id: string;
  /** The Connection it is bound to, for as long as it is open. */
  connection: ConnectionRef;
  title: string;
  /** What its editor holds. `write` changes it in place: typing renders nothing but the editor. */
  text: string;
  /** The Saved query it was opened from. */
  saved?: SavedQueryRef;
  /** It is in manual transaction mode. */
  manual?: boolean;
  /** The database it runs on, if not the Connection's own. */
  database?: string;
}

// Not `randomUUID`, which a host's page served over plain http does not have.
export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** `console`, `console 2`, …, or the same of a Saved query's name: the first that no open tab has. */
function titleAfter(tabs: ConsoleTab[], name = 'console'): string {
  const taken = new Set(tabs.map(({ title }) => title));
  for (let number = 1; ; number++) {
    const title = number === 1 ? name : `${name} ${number}`;
    if (!taken.has(title)) return title;
  }
}

interface State {
  tabs: ConsoleTab[];
  active?: string;
}

/** What is kept of them. */
function toSave({ tabs, active }: State): string {
  const at = tabs.findIndex(({ id }) => id === active);
  const saved: OpenConsoles = {
    tabs: tabs.map(({ connection, title, text, saved, manual, database }) => ({
      connection,
      title,
      text,
      saved,
      manual,
      database,
    })),
    ...(at >= 0 && { active: at }),
  };
  return JSON.stringify(saved);
}

/** Typed text is saved this long after the last key. */
const SAVE_AFTER_MS = 300;

/**
 * Saves the tabs as they change, one request at a time, and at once when the page is left. Nothing is saved
 * before `start`, so that tabs which could not be read are not written over.
 */
function useSaving(fetchJson: FetchJson, state: State, onProblem: (problem?: string) => void) {
  const latest = useRef(state);
  /** What the server has. */
  const saved = useRef<string>(undefined);
  const sending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** `leaving`: there is no later, so it does not wait for what is on its way. */
  const save = (leaving = false) => {
    clearTimeout(timer.current);
    if (saved.current === undefined || (sending.current && !leaving)) return;
    const next = toSave(latest.current);
    if (next === saved.current) return;
    sending.current = true;
    fetchJson(API_PATHS.consoleTabs, { method: 'PUT', body: JSON.parse(next) as OpenConsoles }).then(
      () => {
        sending.current = false;
        saved.current = next;
        onProblem(undefined);
        // What changed while it was on its way.
        save();
      },
      (reason) => {
        sending.current = false;
        // Tried again with the next change.
        onProblem(`The open consoles were not saved: ${errorText(reason)}`);
      },
    );
  };
  const current = useRef(save);
  useEffect(() => {
    current.current = save;
  });
  // A tab opened, closed or shown.
  useEffect(() => {
    latest.current = state;
    current.current();
  }, [state]);
  useEffect(() => {
    const leave = () => current.current(true);
    window.addEventListener('pagehide', leave);
    // Closing the Desktop app's window, a request sent as late as `pagehide` does not arrive.
    window.addEventListener('beforeunload', leave);
    return () => {
      window.removeEventListener('beforeunload', leave);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, []);

  return {
    start(from: State) {
      latest.current = from;
      saved.current = toSave(from);
    },
    later() {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => current.current(), SAVE_AFTER_MS);
    },
  };
}

export function useConsoles(fetchJson: FetchJson) {
  const [state, set] = useState<State>({ tabs: [] });
  const { tabs, active } = state;
  /** The saved tabs have been read, or cannot be. */
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<string>();
  const saving = useSaving(fetchJson, state, setProblem);
  const { start } = useRef(saving).current;

  // Reading them connects to nothing: a Console does that when it first runs.
  useEffect(() => {
    let left = false;
    fetchJson(API_PATHS.consoleTabs).then(
      (answer) => {
        if (left) return;
        const saved = answer as OpenConsoles;
        const tabs = saved.tabs.map((tab) => ({ ...tab, id: newId() }));
        const state = { tabs, active: (tabs[saved.active ?? 0] ?? tabs[0])?.id };
        start(state);
        set(state);
        setLoaded(true);
      },
      (reason) => {
        if (left) return;
        setProblem(`The open consoles could not be read: ${errorText(reason)}`);
        setLoaded(true);
      },
    );
    return () => {
      left = true;
    };
  }, [fetchJson, start]);

  return {
    tabs,
    /** The tab that shows. */
    active: tabs.find(({ id }) => id === active),
    /** No tab is to be opened before this: those that were open come first. */
    loaded,
    /** Why the tabs are not kept, or not back. */
    problem,
    open(connection: ConnectionRef, text = '', saved?: SavedQueryRef, database?: string) {
      const id = newId();
      set((now) => {
        const tab = { id, connection, text, saved, database, title: titleAfter(now.tabs, saved?.name) };
        return { tabs: [...now.tabs, tab], active: id };
      });
    },
    /** A tab's text is now this. */
    write(id: string, text: string) {
      const tab = tabs.find((tab) => tab.id === id);
      if (!tab) return;
      tab.text = text;
      saving.later();
    },
    show: (id: string) => set((now) => ({ ...now, active: id })),
    /** Puts a tab in manual transaction mode, or back in auto-commit. */
    setManual: (id: string, manual: boolean) =>
      set((now) => ({
        ...now,
        tabs: now.tabs.map((tab) => (tab.id === id ? { ...tab, manual: manual || undefined } : tab)),
      })),
    /** Has a tab run on another database; left out, on the Connection's own. */
    setDatabase: (id: string, database?: string) =>
      set((now) => ({ ...now, tabs: now.tabs.map((tab) => (tab.id === id ? { ...tab, database } : tab)) })),
    /** Closing the one that shows, its neighbour shows next. */
    close: (id: string) =>
      set((now) => {
        const at = now.tabs.findIndex((tab) => tab.id === id);
        const left = now.tabs.filter((tab) => tab.id !== id);
        const next = now.active === id ? left[Math.min(at, left.length - 1)]?.id : now.active;
        return { tabs: left, active: next };
      }),
  };
}
