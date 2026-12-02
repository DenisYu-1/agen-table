import type { CellValue, Value } from '@agentable/shared';
import { ArrowDown, ArrowUp, KeyRound, Link2 } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** A value longer than this is cut on screen: a cell shows one line of it anyway. */
const SHOWN = 1000;
/** Every row is this tall, in pixels: which rows are on screen follows from the scroll position. */
export const ROW_HEIGHT = 25;
/** Rows drawn beyond the edges of the view, so that scrolling does not show gaps. */
const OVERSCAN = 8;
/** Before the view has been measured. */
const GUESSED_HEIGHT = 600;

export interface GridColumn {
  name: string;
  /** It holds numbers. */
  numeric?: boolean;
  /** As the Engine writes it. */
  type?: string;
  primary?: boolean;
  foreign?: boolean;
}

/** What lets cells of a grid be changed: the pending changes as they show, and what the user does to them. */
export interface GridEditing {
  /** A row read is told by its index, a new one by a number below zero. */
  cell: (target: number, column: number, read?: Value[]) => { value: CellValue | undefined; changed: boolean };
  deleted: (target: number) => boolean;
  /** How many new rows there are; they show above the rows read. */
  added: number;
  active?: { target: number; column: number };
  editing?: { target: number; column: number; text: string };
  onActivate: (target: number, column: number) => void;
  onEdit: (target: number, column: number, read?: Value[]) => void;
  onText: (text: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}

function Cell({ value }: { value: CellValue | undefined }) {
  if (value === undefined) return <span className="null">DEFAULT</span>;
  if (value === null) return <span className="null">NULL</span>;
  if (typeof value === 'object' && 'default' in value) return <span className="null">DEFAULT</span>;
  const text = typeof value === 'string' ? value : `0x${value.hex}`;
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

/** A row of the grid. Memoized: rows already shown are not drawn again as the view moves. */
const Row = memo(function Row({
  row,
  number,
  target,
  columns,
  editing,
}: {
  row?: Value[];
  number: number | string;
  target: number;
  columns: GridColumn[];
  editing?: GridEditing;
}) {
  const marked = editing?.deleted(target) ? 'del' : target < 0 ? 'new' : undefined;
  return (
    <tr className={marked}>
      <td className="rn">{number}</td>
      {columns.map(({ numeric }, at) => {
        if (!editing) {
          return (
            <td key={at} className={numeric ? 'num' : undefined}>
              {row ? <Cell value={row[at]!} /> : <span className="null">…</span>}
            </td>
          );
        }
        const { value, changed } = editing.cell(target, at, row);
        const active = editing.active?.target === target && editing.active.column === at;
        const typing = editing.editing?.target === target && editing.editing.column === at ? editing.editing : undefined;
        const className = [numeric && 'num', changed && 'chg', active && 'act'].filter(Boolean).join(' ') || undefined;
        return (
          <td
            key={at}
            className={className}
            aria-selected={active || undefined}
            data-changed={changed || undefined}
            onClick={() => editing.onActivate(target, at)}
            onDoubleClick={() => row || target < 0 ? editing.onEdit(target, at, row) : undefined}
          >
            {typing ? (
              <input
                aria-label="Edit cell"
                className="cellinput"
                autoFocus
                value={typing.text}
                onChange={(event) => editing.onText(event.target.value)}
                onBlur={editing.onCommit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') editing.onCommit();
                  else if (event.key === 'Escape') editing.onCancel();
                }}
              />
            ) : row || target < 0 ? (
              <Cell value={value} />
            ) : (
              <span className="null">…</span>
            )}
          </td>
        );
      })}
    </tr>
  );
});

interface Props {
  /** What the table is called to a screen reader. */
  label: string;
  columns: GridColumn[];
  rowCount: number;
  /** The row at an index, where it is known; the others show as loading. */
  rowAt: (index: number) => Value[] | undefined;
  /** The rows from `from` up to, not including, `to` are in view: whoever has them not yet should read them. */
  onView?: (from: number, to: number) => void;
  /** Left out, the headers do not sort. `column` is its name. */
  onSort?: (column: string) => void;
  sorted?: { column: string; descending: boolean };
  /** It changes whenever what `rowAt` answers does, so that the rows in view are drawn again. */
  version?: unknown;
  /** Left out, the cells cannot be changed. */
  editing?: GridEditing;
}

/**
 * Rows in a table, of which only those in view are drawn: a large table scrolls as smoothly as a small one.
 * It is the one grid of Console results and of tables.
 */
export function DataGrid({ label, columns, rowCount, rowAt, onView, onSort, sorted, version, editing }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: GUESSED_HEIGHT });

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setView({ top: element.scrollTop, height: element.clientHeight || GUESSED_HEIGHT });
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer?.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, []);

  const from = Math.max(0, Math.floor(view.top / ROW_HEIGHT) - OVERSCAN);
  const to = Math.min(rowCount, Math.ceil((view.top + view.height) / ROW_HEIGHT) + OVERSCAN);
  useEffect(() => {
    if (to > from) onView?.(from, to);
  }, [from, to, onView, version]);

  const rows = [];
  for (let at = from; at < to; at++) {
    rows.push(<Row key={at} row={rowAt(at)} number={at + 1} target={at} columns={columns} editing={editing} />);
  }
  const added = [];
  for (let at = 0; editing && at < editing.added; at++) {
    added.push(<Row key={`new${at}`} number="+" target={-1 - at} columns={columns} editing={editing} />);
  }
  const span = columns.length + 1;
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto">
      <table className="dg" aria-label={label} aria-rowcount={rowCount}>
        <thead>
          <tr>
            <th className="rn" aria-label="Row" />
            {columns.map((column, at) => {
              const { name, numeric, type, primary, foreign } = column;
              const order = sorted?.column === name ? (sorted.descending ? 'descending' : 'ascending') : undefined;
              const marks = (
                <>
                  {primary && <KeyRound size={11} strokeWidth={1.75} role="img" aria-label="Primary key" />}
                  {foreign && <Link2 size={11} strokeWidth={1.75} role="img" aria-label="Foreign key" />}
                </>
              );
              return (
                // Two columns may have one name.
                <th key={at} className={numeric ? 'num' : undefined} aria-sort={order}>
                  {onSort ? (
                    <button type="button" className="sortbtn" onClick={() => onSort(name)}>
                      <span>{name}</span>
                      {marks}
                      {type && <span className="ty">{type}</span>}
                      {order === 'ascending' && <ArrowUp size={11} strokeWidth={1.75} aria-hidden />}
                      {order === 'descending' && <ArrowDown size={11} strokeWidth={1.75} aria-hidden />}
                    </button>
                  ) : (
                    <>
                      <span>{name}</span>
                      {marks}
                      {type && <span className="ty">{type}</span>}
                    </>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {added}
          {from > 0 && (
            <tr aria-hidden>
              <td className="rn pad" colSpan={span} style={{ height: from * ROW_HEIGHT }} />
            </tr>
          )}
          {rows}
          {to < rowCount && (
            <tr aria-hidden>
              <td className="rn pad" colSpan={span} style={{ height: (rowCount - to) * ROW_HEIGHT }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
