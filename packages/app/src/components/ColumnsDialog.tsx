import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { matchingColumns } from '../gridColumns.ts';
import { Dialog } from './Dialog.tsx';

export interface ColumnItem {
  /** Tells the column from the others, also when two have one name. */
  key: string;
  name: string;
  type?: string;
  hidden: boolean;
}

interface Props {
  /** In the Grid's order. */
  columns: ColumnItem[];
  onToggle: (key: string) => void;
  /** Shows the column if it is hidden; the modal closes. */
  onJump: (key: string) => void;
  onShowAll: () => void;
  onClose: () => void;
}

/** The columns of a table: typing narrows the list, a click marks, Space or the checkbox hides or shows the one marked, Enter goes to it. */
export function ColumnsDialog({ columns, onToggle, onJump, onShowAll, onClose }: Props) {
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const id = useId();
  const marked = useRef<HTMLLIElement>(null);
  const found = matchingColumns(
    columns.map(({ name }) => name),
    text,
  );
  const current = found.length ? columns[found[Math.min(at, found.length - 1)]!] : undefined;
  useEffect(() => {
    marked.current?.scrollIntoView({ block: 'nearest' });
  }, [at, text]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setAt(Math.max(0, Math.min(found.length - 1, Math.min(at, found.length - 1) + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === ' ') {
      // Space always toggles: a name is found by the rest of it.
      event.preventDefault();
      if (current) onToggle(current.key);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (current) onJump(current.key);
    }
  };

  return (
    <Dialog wide aria-labelledby={`${id}-title`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <h2 id={`${id}-title`} className="h m-0 text-[20px]">
          Columns
        </h2>
        <input
          type="text"
          className="input"
          aria-label="Filter columns"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="Type to find a column"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setAt(0);
          }}
          onKeyDown={onKeyDown}
        />
        <ul role="listbox" aria-label="Columns" className="collist">
          {found.map((column, place) => {
            const { key, name, type, hidden } = columns[column]!;
            const on = current?.key === key;
            return (
              <li
                key={key}
                ref={on ? marked : undefined}
                role="option"
                aria-selected={on}
                className={hidden ? 'hidden-column' : undefined}
                // Focus stays in the filter, so Space keeps working after a click.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setAt(place)}
                onDoubleClick={() => onJump(key)}
              >
                <input
                  type="checkbox"
                  tabIndex={-1}
                  aria-label={`Show ${name}`}
                  checked={!hidden}
                  onClick={(event) => event.stopPropagation()}
                  onChange={() => {
                    setAt(place);
                    onToggle(key);
                  }}
                />
                <span>{name}</span>
                {type && <span className="ty">{type}</span>}
              </li>
            );
          })}
        </ul>
        {!found.length && <p className="help m-0">No column has “{text.trim()}” in its name.</p>}
        <p className="help m-0">Up and Down move, Space or the box hides or shows, Enter goes to the column, Esc closes.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn" disabled={!columns.some(({ hidden }) => hidden)} onClick={onShowAll}>
            Show all
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Dialog>
  );
}
