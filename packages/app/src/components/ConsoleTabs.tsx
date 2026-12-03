import { Plus, SquareTerminal, Table, X } from 'lucide-react';
import { useRef, type KeyboardEvent } from 'react';
import type { ConsoleTab } from '../consoles.ts';
import type { Item } from '../home.ts';
import type { TableTabRef } from './TableTab.tsx';

interface Props {
  tabs: ConsoleTab[];
  /** The Console that shows, unless a table does. */
  active?: ConsoleTab;
  /** The open tables, after the Consoles. */
  tables?: TableTabRef[];
  /** The table that shows. */
  activeTable?: TableTabRef;
  onShowTable?: (tab: TableTabRef) => void;
  onCloseTable?: (tab: TableTabRef) => void;
  /** The ids of those with an open transaction. */
  inTransaction: ReadonlySet<string>;
  onShow: (tab: ConsoleTab) => void;
  onClose: (tab: ConsoleTab) => void;
  itemOf: (tab: ConsoleTab) => Item | undefined;
  /** The Connection of a table's tab. */
  tableItemOf?: (tab: TableTabRef) => Item | undefined;
  /** Left out, there is no Connection to open a Console on. */
  onNew?: () => void;
}

/** The design's editor tabs, each in the color of its Connection. */
export function ConsoleTabs(props: Props) {
  const { tabs, active, tables = [], activeTable, inTransaction, itemOf, onShow, onClose, onNew } = props;
  const { onShowTable, onCloseTable, tableItemOf } = props;
  const all: (ConsoleTab | TableTabRef)[] = [...tabs, ...tables];
  const isTable = (tab: ConsoleTab | TableTabRef): tab is TableTabRef => 'table' in tab;
  const show = (tab: ConsoleTab | TableTabRef) => (isTable(tab) ? onShowTable?.(tab) : onShow(tab));
  const elements = useRef(new Map<string, HTMLElement>());
  const onKey = (event: KeyboardEvent, at: number) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = all[(at + step + all.length) % all.length]!;
    show(next);
    elements.current.get(next.id)?.focus();
  };
  return (
    <div className="editortabs">
      <div role="tablist" aria-label="Open editors" className="flex min-w-0 items-end gap-0.5 overflow-x-auto">
        {tabs.map((tab, at) => {
          const connection = itemOf(tab)?.connection;
          const selected = tab === active && !activeTable;
          return (
            <div
              key={tab.id}
              role="presentation"
              className="etab"
              data-color={connection?.color}
              data-selected={selected || undefined}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                ref={(element) => {
                  if (element) elements.current.set(tab.id, element);
                  else elements.current.delete(tab.id);
                }}
                onClick={() => onShow(tab)}
                onKeyDown={(event) => onKey(event, at)}
              >
                <SquareTerminal size={13} strokeWidth={1.5} aria-hidden />
                <span>{tab.title}</span> <span className="of">{connection?.name}</span>
                {inTransaction.has(tab.id) && (
                  <span className="dot txn" role="img" aria-label="Transaction open" title="Transaction open" />
                )}
              </button>
              <button
                type="button"
                className="ib"
                aria-label={`Close ${tab.title}`}
                title={`Close ${tab.title}`}
                onClick={() => onClose(tab)}
              >
                <X size={12} strokeWidth={1.5} aria-hidden />
              </button>
            </div>
          );
        })}
        {tables.map((tab, offset) => {
          const at = tabs.length + offset;
          const connection = tableItemOf?.(tab)?.connection;
          const selected = tab === activeTable;
          return (
            <div
              key={tab.id}
              role="presentation"
              className="etab"
              data-color={connection?.color}
              data-selected={selected || undefined}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                ref={(element) => {
                  if (element) elements.current.set(tab.id, element);
                  else elements.current.delete(tab.id);
                }}
                onClick={() => onShowTable?.(tab)}
                onKeyDown={(event) => onKey(event, at)}
              >
                <Table size={13} strokeWidth={1.5} aria-hidden />
                <span>{tab.table}</span> <span className="of">{connection?.name}</span>
              </button>
              <button
                type="button"
                className="ib"
                aria-label={`Close ${tab.table}`}
                title={`Close ${tab.table}`}
                onClick={() => onCloseTable?.(tab)}
              >
                <X size={12} strokeWidth={1.5} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="ib mb-1"
        aria-label="New console tab"
        title="New console (⇧⌘L)"
        disabled={!onNew}
        onClick={onNew}
      >
        <Plus size={13} strokeWidth={1.5} aria-hidden />
      </button>
    </div>
  );
}
