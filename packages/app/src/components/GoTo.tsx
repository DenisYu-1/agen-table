import { safetyOf, type SavedQueryList, type SavedQueryRef } from '@agentable/shared';
import { Search, Star, Table } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { FoundTable, tablesOf } from '../explorer.ts';
import { address, type Item } from '../home.ts';
import { projectName } from '../paths.ts';
import { Dialog } from './Dialog.tsx';
import { TierTag } from './Safety.tsx';

interface Props {
  items: Item[];
  found: ReturnType<typeof tablesOf>;
  queries?: SavedQueryList;
  /** Why there are no Saved queries. */
  queriesProblem?: string;
  onTable: (table: FoundTable) => void;
  /** Left out, no Console can be opened yet, and Saved queries are not offered. */
  onQuery?: (query: SavedQueryRef) => void;
  onConnection: (item: Item) => void;
  onClose: () => void;
}

interface Option {
  id: string;
  content: ReactNode;
  go: () => void;
}

/** More of a kind than this are not listed: typing narrows them. */
const MOST = 50;

/** One kind of them, as listed: the first of what matched, and how many more did. */
const groupOf = <T,>(label: string, all: T[], option: (one: T) => Option) => ({
  label,
  options: all.slice(0, MOST).map(option),
  left: Math.max(all.length - MOST, 0),
});

/**
 * Those that match, best first: the name itself, what begins the name, what is in it, and last what is only in
 * one of `more`. Among equals the order stays.
 */
function matching<T>(all: T[], needle: string, name: (one: T) => string, more?: (one: T) => string): T[] {
  const rank = (one: T) => {
    const text = name(one).toLowerCase();
    if (text === needle) return 0;
    if (text.startsWith(needle)) return 1;
    if (text.includes(needle)) return 2;
    return more?.(one).toLowerCase().includes(needle) ? 3 : undefined;
  };
  return all
    .flatMap((one) => {
      const at = rank(one);
      return at === undefined ? [] : [{ one, at }];
    })
    .sort((a, b) => a.at - b.at)
    .map(({ one }) => one);
}

/** Jumps to a table, a Saved query or a Connection by name, with the keyboard alone if wished. */
export function GoTo(props: Props) {
  const { items, found, queries, queriesProblem, onTable, onQuery, onConnection, onClose } = props;
  const [text, setText] = useState('');
  /** The one the keys or the mouse came to; none, or one that is gone, and it is the first. */
  const [reached, setReached] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const needle = text.trim().toLowerCase();

  const groups = [
    groupOf(
      'Tables',
      matching(
        found.tables,
        needle,
        ({ name }) => name,
        ({ schema, name }) => `${schema}.${name}`,
      ),
      (table: FoundTable): Option => ({
        id: JSON.stringify(['table', table.item.key, table.schema, table.name]),
        content: (
          <>
            <Table size={14} strokeWidth={1.5} aria-hidden />
            <span className="truncate">{table.name}</span>
            <span className="of">
              {table.item.connection.name} · {table.schema}
            </span>
          </>
        ),
        go: () => onTable(table),
      }),
    ),
    groupOf(
      'Saved queries',
      matching((onQuery && queries?.queries) || [], needle, ({ name }) => name),
      ({ name, project }: SavedQueryRef): Option => ({
        id: JSON.stringify(['query', project ?? '', name]),
        content: (
          <>
            <Star size={14} strokeWidth={1.5} aria-hidden />
            <span className="truncate">{name}</span>
            <span className="of">{project === undefined ? 'mine' : projectName(project)}</span>
          </>
        ),
        go: () => onQuery?.({ name, project }),
      }),
    ),
    groupOf(
      'Connections',
      matching(items, needle, ({ connection }) => connection.name),
      (item: Item): Option => ({
        id: JSON.stringify(['connection', item.key]),
        content: (
          <>
            <span className="sq" data-color={item.connection.color} aria-hidden />
            <span className="max-w-[55%] flex-none truncate">{item.connection.name}</span>
            <TierTag tier={safetyOf(item.connection).tier} />
            <span className="of">{address(item.connection)}</span>
          </>
        ),
        go: () => onConnection(item),
      }),
    ),
  ];

  const options = groups.flatMap((group) => group.options);
  const at = Math.max(
    options.findIndex(({ id }) => id === reached),
    0,
  );
  const active = options[at];
  // By its place: a name may hold spaces, which an id referred to may not.
  const elementId = (option: Option) => `${listId}-${options.indexOf(option)}`;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.id]);

  const choose = (option: Option) => {
    // Closed first: the focus goes back to where it was, and from there to what was chosen.
    input.current!.closest('dialog')!.close();
    option.go();
  };

  const onKey = (event: KeyboardEvent) => {
    const { key, metaKey, ctrlKey } = event;
    if (event.nativeEvent.isComposing) return;
    const step = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
    if (step) setReached(options[(at + step + options.length) % options.length]?.id);
    else if (key === 'Enter') {
      if (active) choose(active);
    }
    // Not to the browser's own search.
    else if (!(key.toLowerCase() === 'k' && (metaKey || ctrlKey))) return;
    event.preventDefault();
  };

  const problems = [...found.problems, ...(queriesProblem ? [queriesProblem] : [])];

  return (
    <Dialog wide aria-label="Go to" onClose={onClose}>
      <div className="flex flex-col gap-2">
        <label className="search w-full">
          <Search size={14} strokeWidth={1.5} aria-hidden />
          <input
            ref={input}
            // Not `search`, where the first Esc only empties it.
            type="text"
            role="combobox"
            aria-label="Go to table, saved query or connection"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={active && elementId(active)}
            placeholder="Go to table, saved query or connection"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setReached(undefined);
            }}
            onKeyDown={onKey}
          />
        </label>
        {problems.map((problem) => (
          <p key={problem} role="alert" className="banner-danger m-0">
            {problem}
          </p>
        ))}
        <div ref={list} id={listId} role="listbox" aria-label="Matches" className="gotolist">
          {groups.map(
            (group) =>
              group.options.length > 0 && (
                <div key={group.label} role="group" aria-label={group.label} className="flex flex-col">
                  <span className="cap px-2 pt-1 pb-0.5" aria-hidden>
                    {group.label}
                  </span>
                  {group.options.map((option) => (
                    <div
                      key={option.id}
                      id={elementId(option)}
                      role="option"
                      aria-selected={option === active}
                      className="mi"
                      // The focus stays in the field.
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => setReached(option.id)}
                      onClick={() => choose(option)}
                    >
                      {option.content}
                    </div>
                  ))}
                  {group.left > 0 && <p className="help m-0 px-2 py-1">{group.left} more: type to narrow them.</p>}
                </div>
              ),
          )}
        </div>
        <p role="status" className="help m-0">
          {found.reading
            ? 'Reading tables…'
            : options.length
              ? 'Tables are those of connected connections.'
              : 'Nothing matches. Tables are those of connected connections.'}
        </p>
      </div>
    </Dialog>
  );
}
