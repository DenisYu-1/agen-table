import { safetyOf, type ExplorerConnection } from '@agentable/shared';
import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { versionLabel } from '../engines.ts';
import type { Item } from '../home.ts';
import { projectName } from '../paths.ts';
import { TierTag } from './Safety.tsx';

interface Props {
  items: Item[];
  current?: Item;
  /** The current one's session, if it is connected. */
  live?: ExplorerConnection;
  onSwitch: (item: Item) => void;
  onAll: () => void;
  onNew: () => void;
}

/** The top bar's current Connection, and the menu that changes it. */
export function ConnectionSwitcher({ items, current, live, onSwitch, onAll, onNew }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => !root.current?.contains(event.target as Node) && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('focusin', away);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('focusin', away);
    };
  }, [open]);

  const places = [...new Set(items.map(({ project }) => project?.path))];
  const choose = (then: () => void) => () => {
    setOpen(false);
    then();
  };

  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        className="btn"
        aria-label="Switch connection"
        aria-expanded={open}
        title="Switch connection"
        onClick={() => setOpen(!open)}
      >
        {current ? (
          <>
            <span className="sq" data-color={current.connection.color} aria-hidden />
            <span className="max-w-[200px] truncate font-semibold">{current.connection.name}</span>
            <TierTag tier={safetyOf(current.connection).tier} />
            {live && <span className="help font-mono">{versionLabel(current.connection.engine, live.serverVersion)}</span>}
          </>
        ) : (
          'No connection'
        )}
        <ChevronDown size={10} strokeWidth={1.75} aria-hidden />
      </button>
      {open && (
        <div role="group" aria-label="Connections" className="menu">
          {places.map((place) => (
            <div key={place ?? ''} className="contents">
              <span className="cap px-2 pt-1 pb-0.5">{place === undefined ? 'This machine' : projectName(place)}</span>
              {items
                .filter(({ project }) => project?.path === place)
                .map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="mi"
                    aria-current={item.key === current?.key || undefined}
                    onClick={choose(() => onSwitch(item))}
                  >
                    <span className="sq" data-color={item.connection.color} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{item.connection.name}</span>
                    <TierTag tier={safetyOf(item.connection).tier} />
                  </button>
                ))}
            </div>
          ))}
          {!!items.length && <span className="msep" />}
          <button type="button" className="mi" onClick={choose(onAll)}>
            All connections…
          </button>
          <button type="button" className="mi" onClick={choose(onNew)}>
            New connection…
          </button>
        </div>
      )}
    </div>
  );
}
