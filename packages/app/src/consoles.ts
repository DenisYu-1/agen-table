/** The workbench's Console tabs: which are open, on which Connection, and which one shows. */
import type { ConnectionRef, SavedQueryRef } from '@agentable/shared';
import { useState } from 'react';

export interface ConsoleTab {
  /** Names its session on the server: no two pages may pick the same one. */
  id: string;
  /** The Connection it is bound to, for as long as it is open. */
  connection: ConnectionRef;
  title: string;
  /** What its editor starts with. */
  text: string;
  /** The Saved query it was opened from. */
  saved?: SavedQueryRef;
}

// Not `randomUUID`, which a host's page served over plain http does not have.
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** `console`, `console 2`, …, or the same of a Saved query's name: the first that no open tab has. */
function titleAfter(tabs: ConsoleTab[], name = 'console'): string {
  const taken = new Set(tabs.map(({ title }) => title));
  for (let number = 1; ; number++) {
    const title = number === 1 ? name : `${name} ${number}`;
    if (!taken.has(title)) return title;
  }
}

export function useConsoles() {
  const [{ tabs, active }, set] = useState<{ tabs: ConsoleTab[]; active?: string }>({ tabs: [] });
  return {
    tabs,
    /** The tab that shows. */
    active: tabs.find(({ id }) => id === active),
    open(connection: ConnectionRef, text = '', saved?: SavedQueryRef) {
      const id = newId();
      set((now) => {
        const tab = { id, connection, text, saved, title: titleAfter(now.tabs, saved?.name) };
        return { tabs: [...now.tabs, tab], active: id };
      });
    },
    show: (id: string) => set((now) => ({ ...now, active: id })),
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
