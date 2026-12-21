import type { CellValue, Value } from '@agentable/shared';
import { ArrowDown, ArrowUp, KeyRound, Link2, PanelBottom } from 'lucide-react';
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { fromPickerValue, insertOf, isNewRow, newRow, toPickerValue, uuidText, type Picker } from '../gridEdits.ts';
import { hiddenColumns as hiddenColumnsOf, nearestShown, shownPlaces } from '../gridColumns.ts';
import { copied, moveSelection, pasted, selectedRange, toTsv, valueView, type Cell, type Selection } from '../gridModel.ts';
import { MAC } from '../platform.ts';
import { CellMenu, CellMenuItem } from './CellMenu.tsx';

/** A value longer than this is cut on screen: a cell shows one line of it anyway. */
const SHOWN = 1000;
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;
/** Every row is this tall, in pixels, and the styles must keep it so: which rows are on screen follows from the scroll position. */
export const ROW_HEIGHT = 25;
/** The header is this tall, in pixels. */
const HEADER_HEIGHT = 28;
/** Rows drawn beyond the edges of the view, so that scrolling does not show gaps. */
const OVERSCAN = 8;
/** Before the view has been measured. */
const GUESSED_HEIGHT = 600;
/** A column is not dragged narrower than this, in pixels. */
const MIN_WIDTH = 40;
/** For a column that came after the widths were set. */
const NEW_WIDTH = 160;

/** Columns the user sized, by `widthKeys`. Once there is one, every column keeps its width. */
export type ColumnWidths = Record<string, number>;

/** A drag of a header shorter than this, in pixels, is a click. */
const DRAG_FROM = 5;
/** A header dragged this near a side of the view scrolls it, by this much per tick. */
const SCROLL_EDGE = 32;
const SCROLL_STEP = 16;

/** A column's name; two columns may have one, and then the later ones are numbered. */
export function columnKeys(columns: GridColumn[]): string[] {
  const seen = new Map<string, number>();
  return columns.map(({ name }) => {
    const before = seen.get(name) ?? 0;
    seen.set(name, before + 1);
    return before ? `${name}\n${before}` : name;
  });
}

/** Which column of the data shows at each place: the kept order, then the columns it does not name. */
export function placesOf(columns: GridColumn[], order: string[] = []): number[] {
  const left = new Map(columnKeys(columns).map((key, column) => [key, column]));
  const named = order.flatMap((key) => {
    const column = left.get(key);
    left.delete(key);
    return column === undefined ? [] : [column];
  });
  return [...named, ...left.values()];
}

/** The order shown differs from the data's. */
const isArranged = (places: number[]) => places.some((column, place) => column !== place);

/** How wide a cell has to be to show all it holds, its own buttons and the resize handle aside. */
function contentWidth(cell: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(cell);
  const extra = cell.querySelector(':scope > .colsize, :scope > .fk-go');
  if (extra) range.setEndBefore(extra);
  const { paddingLeft, paddingRight } = getComputedStyle(cell);
  // And the border.
  return Math.ceil(range.getBoundingClientRect().width + parseFloat(paddingLeft) + parseFloat(paddingRight)) + 1;
}

export interface GridColumn {
  name: string;
  /** It holds numbers. */
  numeric?: boolean;
  /** As the Engine writes it. */
  type?: string;
  primary?: boolean;
  foreign?: boolean;
  /** What binds the column, a line each, for the value panel. */
  constraints?: string[];
  /** It has a foreign key that can be followed. */
  follows?: boolean;
  /** `BINARY(16)`: its bytes show as a UUID. */
  uuid?: boolean;
  /** It is known to take NULL. */
  nullable?: boolean;
  /** The native picker its cells are edited with. */
  picker?: Picker;
}

/** What lets cells of a grid be changed: the pending changes as they show, and what the user does to them. */
export interface GridEditing {
  /** A row read is told by its index, a new one by a number below zero. */
  cell: (target: number, column: number, read?: Value[]) => { value: CellValue | undefined; changed: boolean };
  deleted: (target: number) => boolean;
  /** How many new rows there are; they show above the rows read. */
  added: number;
  active?: { target: number; column: number };
  editing?: { target: number; column: number; text: string; invalid?: boolean };
  onActivate: (target: number, column: number) => void;
  onEdit: (target: number, column: number, read?: Value[]) => void;
  onText: (text: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  /**
   * Text for a cell, checked as typing is: what is refused shows as it does for typing. `false` where it could not
   * show: another cell is open with refused text.
   */
  onPaste: (target: number, column: number, text: string) => boolean;
  onSetNull: (target: number, column: number) => void;
}

/**
 * A cell that is acted on, and what tells later that its row is still the one it was: the row as read (none while it
 * loads), or for a new row how many there were.
 */
type ActedCell = { target: number; column: number } & ({ read: Value[] | undefined } | { added: number });

function Cell({ value, uuid }: { value: CellValue | undefined; uuid?: boolean }) {
  if (value === undefined) return <span className="null">DEFAULT</span>;
  if (value === null) return <span className="null">NULL</span>;
  if (typeof value === 'object' && 'default' in value) return <span className="null">DEFAULT</span>;
  const text = typeof value === 'string' ? value : ((uuid && uuidText(value)) || `0x${value.hex}`);
  const shown = text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
  // On one line: a row that grows past ROW_HEIGHT makes the grid jump at its end.
  return shown.split(LINE_BREAK).map((line, at) => (
    <Fragment key={at}>
      {at > 0 && <span className="nl">↵</span>}
      {line}
    </Fragment>
  ));
}

/** A row of the grid. Memoized: rows already shown are not drawn again as the view moves. */
const Row = memo(function Row({
  row,
  index,
  columns,
  places,
  from,
  to,
  cursor,
  current,
  editing,
  onFollow,
}: {
  row?: Value[];
  index: number;
  editing?: GridEditing;
  columns: GridColumn[];
  /** The column of the data at each place shown; `from`, `to` and `cursor` are places shown. */
  places: number[];
  /** The selected columns of this row; `from` is -1 where it has none. */
  from: number;
  to: number;
  /** The column of the cursor, or -1 where the cursor is in another row. */
  cursor: number;
  /** It is the Current row. */
  current: boolean;
  /** Shown on the cursor's cell, and on the one the mouse is over. */
  onFollow?: (row: Value[], column: number) => void;
}) {
  const deleted = editing?.deleted(index);
  return (
    <tr className={deleted ? 'del' : undefined} aria-current={current || undefined}>
      <td className={from === 0 && to === places.length - 1 ? 'rn sel' : 'rn'} data-r={index}>
        {index + 1}
      </td>
      {places.map((column, place) => {
        const { numeric, uuid, picker, follows } = columns[column]!;
        const selected = place >= from && place <= to;
        const { value, changed } = editing && row ? editing.cell(index, column, row) : { value: row?.[column], changed: false };
        const className = [numeric && 'num', selected && 'sel', place === cursor && 'cur', follows && 'fk', changed && 'chg'].filter(Boolean).join(' ');
        const typing = editing?.editing?.target === index && editing.editing.column === column ? editing.editing : undefined;
        return (
          <td
            key={column}
            className={className || undefined}
            data-r={index}
            data-c={place}
            data-selected={selected || undefined}
            data-changed={changed || undefined}
            onDoubleClick={editing && row ? () => editing.onEdit(index, column, row) : undefined}
          >
            {typing && editing ? (
              <CellInput editing={editing} text={typing.text} invalid={typing.invalid} picker={picker} uuid={uuid} />
            ) : row ? (
              <>
                <Cell value={value} uuid={uuid} />
                {follows && onFollow && row[column] !== null && (
                  <button
                    type="button"
                    className="fk-go"
                    aria-label="Follow foreign key"
                    title="Follow foreign key (Ctrl/Cmd+click)"
                    // Mousedown bubbles to the grid and selects the cell; Ctrl/Cmd+mousedown already followed.
                    onClick={(event) => !(event.ctrlKey || event.metaKey) && onFollow(row, column)}
                  >
                    <Link2 size={12} strokeWidth={1.75} aria-hidden />
                  </button>
                )}
              </>
            ) : (
              <span className="null">…</span>
            )}
          </td>
        );
      })}
    </tr>
  );
});

function CellInput({
  editing,
  text,
  invalid,
  picker,
  uuid,
}: {
  editing: GridEditing;
  text: string;
  invalid?: boolean;
  picker?: Picker;
  uuid?: boolean;
}) {
  // A value the picker cannot hold stays as text.
  const picked = picker ? toPickerValue(picker, text) : undefined;
  const fraction = /\.\d/.test(text) || undefined;
  return (
    <input
      aria-label="Edit cell"
      className="cellinput"
      aria-invalid={invalid || undefined}
      title={invalid ? (uuid ? 'A UUID, such as 123e4567-e89b-12d3-a456-426614174000, or hex digits in pairs' : 'Binary is typed as hex digits in pairs, such as 0x00ff') : undefined}
      autoFocus
      {...(picker && picked !== undefined ? { type: picker, step: picker === 'date' ? undefined : fraction ? 0.001 : 1 } : {})}
      value={picker && picked !== undefined ? picked : text}
      onChange={(event) => {
        const value = event.target.value;
        if (picker && picked !== undefined) {
          // A cleared picker keeps what was there.
          if (value !== '') editing.onText(fromPickerValue(picker, value));
        } else editing.onText(value);
      }}
      onBlur={editing.onCommit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') editing.onCommit();
        else if (event.key === 'Escape') editing.onCancel();
      }}
    />
  );
}

/** A new row, above the rows read: its cells are told by a target below zero. */
function NewRow({ target, columns, places, editing }: { target: number; columns: GridColumn[]; places: number[]; editing: GridEditing }) {
  return (
    <tr className="new" data-target={target} aria-current={editing.active?.target === target || undefined}>
      <td className="rn">+</td>
      {places.map((column) => {
        const { numeric, uuid, picker } = columns[column]!;
        const { value, changed } = editing.cell(target, column);
        const active = editing.active?.target === target && editing.active.column === column;
        const typing = editing.editing?.target === target && editing.editing.column === column ? editing.editing : undefined;
        const className = [numeric && 'num', changed && 'chg', active && 'act'].filter(Boolean).join(' ');
        return (
          <td
            key={column}
            className={className || undefined}
            data-changed={changed || undefined}
            onClick={() => editing.onActivate(target, column)}
            onDoubleClick={() => editing.onEdit(target, column)}
            // Before it bubbles to the grid, which opens the cell menu.
            onContextMenu={() => editing.onActivate(target, column)}
          >
            {typing ? (
              <CellInput editing={editing} text={typing.text} invalid={typing.invalid} picker={picker} uuid={uuid} />
            ) : (
              <Cell value={value} uuid={uuid} />
            )}
          </td>
        );
      })}
    </tr>
  );
}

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
  /** What the rows are narrowed and ordered by. When it changes, the place of a row means another one: nothing stays selected. */
  query?: string;
  /** Follow the foreign key of a column (by its index), from a row. */
  onFollow?: (row: Value[], column: number) => void;
  /** Left out, the cell menu does not filter. The condition that finds the rows with a cell's value, from the row as it was read. */
  conditionOf?: (row: Value[], column: number) => string | undefined;
  /** Narrow the rows by a condition: added to the filter, or in its place. */
  onFilter?: (condition: string, add: boolean) => void;
  /** It changes whenever what `rowAt` answers does, so that the rows in view are drawn again. */
  version?: unknown;
  /** Left out, the cells cannot be changed. */
  editing?: GridEditing;
  /** Left out, each column is as wide as what it shows. */
  widths?: ColumnWidths;
  onWidths: (widths: ColumnWidths) => void;
  /** The columns as the user arranged them, by `columnKeys`; left out, as the data has them. */
  order?: string[];
  onOrder: (order: string[] | undefined) => void;
  /** The Hidden columns, by `columnKeys`: still read, not drawn. */
  hidden?: string[];
  /** Put the cursor, and nothing else, on this column of the Current row: a new `id` is a new jump. */
  jump?: { key: string; id: number };
}

/**
 * Rows in a table, of which only those in view are drawn: a large table scrolls as smoothly as a small one.
 * It is the one grid of Console results and of tables.
 */
export function DataGrid({ label, columns, rowCount, rowAt, onView, onSort, sorted, query, version, onFollow, conditionOf, onFilter, editing, widths, onWidths, order, onOrder, hidden, jump }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: GUESSED_HEIGHT });
  const [selection, setSelection] = useState<Selection>();
  const [selectedIn, setSelectedIn] = useState(query);
  // While drawing, not in an effect: the cursor must not be held to the new rows first, and so be told to `onActivate`.
  if (selectedIn !== query) {
    setSelectedIn(query);
    setSelection(undefined);
  }
  const [panel, setPanel] = useState(false);
  /** Where the cell menu is open. It acts on the selection, or on the cell of a new row that is acted on. */
  const [menu, setMenu] = useState<{ x: number; y: number; cell: ActedCell }>();
  /** Why the last Copy or Paste did nothing. */
  const [failed, setFailed] = useState<string>();
  /** The cursor was put by the mouse. */
  const byMouse = useRef(false);
  // Stable, so that rows already drawn are not drawn again when the parent is.
  const followed = useRef(onFollow);
  followed.current = onFollow;
  const follow = useCallback((row: Value[], column: number) => followed.current?.(row, column), []);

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

  // Everything the user points at is a place shown; what the data and the changes are told by is `places` of it.
  const keys = useMemo(() => columnKeys(columns), [columns]);
  const allPlaces = useMemo(() => placesOf(columns, order), [columns, order]);
  const hiddenKey = JSON.stringify(hidden ?? []);
  const hiddenColumns = useMemo(() => hiddenColumnsOf(keys, hidden), [keys, hidden]);
  /** The Hidden columns are not drawn: every place below is a place shown. */
  const places = useMemo(() => shownPlaces(allPlaces, hiddenColumns), [allPlaces, hiddenColumns]);
  const last = { row: rowCount - 1, col: places.length - 1 };
  const live = rowCount > 0 && places.length > 0;
  // While drawing, as above: a selection follows its column of the data when columns are hidden or shown.
  const [hiddenSeen, setHiddenSeen] = useState(hiddenKey);
  if (hiddenSeen !== hiddenKey) {
    setHiddenSeen(hiddenKey);
    if (selection) {
      const before = shownPlaces(allPlaces, hiddenColumnsOf(keys, JSON.parse(hiddenSeen) as string[]));
      const follow = ({ row, col }: Cell): Cell | undefined => {
        const column = before[col];
        const moved = column === undefined ? undefined : nearestShown(allPlaces, hiddenColumns, column);
        return moved === undefined ? undefined : { row, col: places.indexOf(moved) };
      };
      const anchor = follow(selection.anchor);
      const cursor = follow(selection.cursor);
      setSelection(anchor && cursor ? { anchor, cursor } : undefined);
    }
  }
  const [jumpSeen, setJumpSeen] = useState(jump?.id);
  if (jump && jumpSeen !== jump.id) {
    setJumpSeen(jump.id);
    const column = keys.indexOf(jump.key);
    const col = places.indexOf(column);
    if (col >= 0 && rowCount > 0) {
      const cell = { row: Math.min(selection?.cursor.row ?? 0, rowCount - 1), col };
      setSelection({ anchor: cell, cursor: cell });
    }
  }
  useEffect(() => {
    if (!jump) return;
    scroller.current?.focus({ preventScroll: true });
  }, [jump?.id]);
  // Held to what is there: the rows or columns may have become fewer.
  const held = (cell: { row: number; col: number }) => ({
    row: Math.min(cell.row, last.row),
    col: Math.min(cell.col, last.col),
  });
  const chosen: Selection | undefined =
    selection && live ? { anchor: held(selection.anchor), cursor: held(selection.cursor) } : undefined;
  /** A new row has no place in the selection: while one is acted on, it is the Current row, and nothing else is selected. */
  const target = editing?.active?.target;
  const onNewRow = target !== undefined && isNewRow(target);
  const active = onNewRow ? undefined : chosen;
  const range = active && selectedRange(active);
  const cursor = active?.cursor;
  /** The column of the data under the cursor. */
  const cursorData = cursor && places[cursor.col];

  /** Scrolls the rows so that the cursor's row shows; its column is brought in once its cell is drawn. */
  const reveal = (row: number) => {
    const element = scroller.current;
    if (!element) return;
    const top = row * ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW_HEIGHT + HEADER_HEIGHT > element.scrollTop + element.clientHeight) {
      element.scrollTop = top + ROW_HEIGHT + HEADER_HEIGHT - element.clientHeight;
    }
  };
  useEffect(() => {
    const element = scroller.current;
    if (!element || !cursor) return;
    // A click selects the cell where it is; only keys bring a cell into view.
    if (byMouse.current) {
      byMouse.current = false;
      return;
    }
    const cell = element.querySelector<HTMLElement>(`td[data-r="${cursor.row}"][data-c="${cursor.col}"]`);
    if (!cell) return;
    if (cell.offsetLeft < element.scrollLeft) element.scrollLeft = cell.offsetLeft;
    else if (cell.offsetLeft + cell.offsetWidth > element.scrollLeft + element.clientWidth) {
      element.scrollLeft = cell.offsetLeft + cell.offsetWidth - element.clientWidth;
    }
  }, [cursor?.row, cursor?.col]);

  const onActivate = editing?.onActivate;
  /** As `cursorData`, but of a selection also while a new row is acted on. */
  const chosenData = chosen && places[chosen.cursor.col];
  // Before the next key can be pressed: Copy must not still mean the new row that was left.
  useLayoutEffect(() => {
    if (chosen && onActivate) onActivate(chosen.cursor.row, chosenData!);
    // `selection` too: a click on the cursor's cell comes back to it from a new row. And so does a new row that is gone.
  }, [selection, chosen?.cursor.row, chosen?.cursor.col, chosenData, onActivate, target === undefined]);

  const pick = (next: Selection) => {
    setSelection(next);
    reveal(next.cursor.row);
  };

  const cellAt = (target: number, column: number): ActedCell =>
    isNewRow(target) ? { target, column, added: editing?.added ?? 0 } : { target, column, read: rowAt(target) };
  /** The cell the keys act on. */
  const keysCell = onNewRow ? cellAt(target, editing!.active!.column) : cursor && cellAt(cursor.row, cursorData!);
  /** The cell is still where it was: its row was not replaced by another. */
  const inPlace = (cell: ActedCell) => ('added' in cell ? cell.added === editing?.added : rowAt(cell.target) === cell.read);
  const canChange = (cell: ActedCell) =>
    !!editing && ('added' in cell || !!cell.read) && inPlace(cell) && !editing.deleted(cell.target);

  const openMenu = (x: number, y: number, cell: ActedCell) => {
    setFailed(undefined);
    setMenu({ x, y, cell });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // What is typed into a cell being edited is its own.
    if ((event.target as HTMLElement).tagName === 'INPUT') return;
    if (keysCell && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault();
      // The cell may be scrolled away, and not drawn.
      const cell = scroller.current!.querySelector(onNewRow ? 'td.act' : 'td.cur');
      const { left, top, bottom } = (cell ?? scroller.current!).getBoundingClientRect();
      openMenu(left, cell ? bottom : top, keysCell);
      return;
    }
    const modified = event.ctrlKey || event.metaKey;
    if (editing && keysCell && (event.key === 'F2' || (event.key === 'Enter' && !modified))) {
      const read = 'read' in keysCell ? keysCell.read : undefined;
      if (onNewRow || read) {
        event.preventDefault();
        editing.onEdit(keysCell.target, keysCell.column, read);
      }
      return;
    }
    const height = scroller.current?.clientHeight ?? GUESSED_HEIGHT;
    const page = Math.max(1, Math.floor((height - HEADER_HEIGHT) / ROW_HEIGHT) - 1);
    if (onNewRow && !(modified && event.key === 'a')) {
      // The new rows are above the rows read, the first one on top.
      const { added, active: on, onActivate: activate } = editing!;
      const from = { row: insertOf(target), col: places.indexOf(on!.column) };
      const next = moveSelection({ anchor: from, cursor: from }, { key: event.key, shift: event.shiftKey, ctrl: modified }, { rows: added + rowCount, cols: places.length, page })?.cursor;
      if (!next) return;
      event.preventDefault();
      if (next.row >= added) {
        const cell = { row: next.row - added, col: next.col };
        return pick({ anchor: cell, cursor: cell });
      }
      activate(newRow(next.row), places[next.col]!);
      scroller.current!.querySelectorAll('tr.new')[next.row]?.children[next.col + 1]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    if (!live) return;
    if (modified && event.key === 'a') {
      event.preventDefault();
      pick({ anchor: { row: 0, col: 0 }, cursor: { row: last.row, col: last.col } });
      return;
    }
    if (modified && event.key === 'Enter') {
      const row = cursor && rowAt(cursor.row);
      if (row && columns[cursorData!]?.follows) {
        event.preventDefault();
        onFollow?.(row, cursorData!);
      }
      return;
    }
    if (!active) {
      // The first key puts the cursor on the first cell.
      if (moveSelection({ anchor: { row: 0, col: 0 }, cursor: { row: 0, col: 0 } }, { key: event.key }, { rows: 1, cols: 1, page: 1 })) {
        event.preventDefault();
        pick({ anchor: { row: 0, col: 0 }, cursor: { row: 0, col: 0 } });
      }
      return;
    }
    const next = moveSelection(
      active,
      { key: event.key, shift: event.shiftKey, ctrl: modified },
      { rows: rowCount, cols: places.length, page },
    );
    if (!next) return;
    event.preventDefault();
    pick(next);
  };

  /** The cell, or the row number, that the mouse is on. */
  const cellOf = (event: MouseEvent): { row: number; col?: number } | undefined => {
    const td = (event.target as HTMLElement).closest<HTMLElement>('td[data-r]');
    if (!td) return undefined;
    return { row: Number(td.dataset.r), ...(td.dataset.c !== undefined && { col: Number(td.dataset.c) }) };
  };
  const onMouseDown = (event: MouseEvent) => {
    // On a Mac a click with Ctrl held is a right-click.
    if (event.button !== 0 || (MAC && event.ctrlKey) || !live) return;
    const found = cellOf(event);
    if (!found) return;
    byMouse.current = true;
    // Ctrl/Cmd+click on a foreign key cell opens the row it points at.
    const clicked = found.col === undefined ? undefined : rowAt(found.row);
    const column = found.col === undefined ? undefined : places[found.col]!;
    if ((event.ctrlKey || event.metaKey) && clicked && column !== undefined && columns[column]?.follows && clicked[column] !== null) {
      event.preventDefault();
      const cell = { row: found.row, col: found.col! };
      setSelection({ anchor: cell, cursor: cell });
      onFollow?.(clicked, column);
      return;
    }
    // A row number takes the whole row.
    const whole = found.col === undefined;
    const end = { row: found.row, col: whole ? last.col : found.col! };
    if (event.shiftKey && active) setSelection({ anchor: active.anchor, cursor: end });
    else setSelection({ anchor: { row: found.row, col: whole ? 0 : found.col! }, cursor: end });
  };
  const onMouseOver = (event: MouseEvent) => {
    if (event.buttons !== 1 || !active) return;
    const found = cellOf(event);
    if (!found) return;
    const wholeRows = active.anchor.col === 0 && active.cursor.col === last.col;
    const col = found.col ?? (wholeRows ? last.col : undefined);
    if (col !== undefined) setSelection({ anchor: active.anchor, cursor: { row: found.row, col } });
  };

  const onContextMenu = (event: MouseEvent) => {
    // A cell being typed into keeps the browser's own menu.
    if ((event.target as HTMLElement).tagName === 'INPUT') return;
    const { row, col } = cellOf(event) ?? {};
    const added = (event.target as HTMLElement).closest<HTMLTableCellElement>('tr.new td:not(.rn)');
    let on: ActedCell;
    if (row !== undefined && col !== undefined) {
      const inside = range && row >= range.fromRow && row <= range.toRow && col >= range.fromCol && col <= range.toCol;
      if (!inside) {
        byMouse.current = true;
        setSelection({ anchor: { row, col }, cursor: { row, col } });
      }
      on = inside ? cellAt(cursor!.row, cursorData!) : cellAt(row, places[col]!);
    } else if (added) on = cellAt(Number(added.parentElement!.dataset.target), places[added.cellIndex - 1]!);
    else return;
    event.preventDefault();
    openMenu(event.clientX, event.clientY, on);
  };
  const closeMenu = () => {
    setMenu(undefined);
    scroller.current?.focus({ preventScroll: true });
  };
  // The rows were replaced under it: what it was opened for is gone.
  const menuGone = !!menu && !inPlace(menu.cell);
  useLayoutEffect(() => {
    if (menuGone) closeMenu();
  }, [menuGone]);

  const copyText = () => {
    if (onNewRow) {
      const { column } = editing!.active!;
      return copied(editing!.cell(target, column).value, columns[column]?.uuid);
    }
    const shownRow = (index: number) => {
      const row = rowAt(index);
      return row && places.map((column) => row[column]!);
    };
    return active && toTsv(shownRow, active, places.map((column) => !!columns[column]!.uuid));
  };
  const copy = async () => {
    try {
      // Missing where the page is not served securely.
      await navigator.clipboard.writeText(copyText() ?? '');
    } catch {
      setFailed('Not copied: the clipboard is refused here.');
    }
  };
  const onCopy = (event: ClipboardEvent) => {
    const text = copyText();
    if (text === undefined || (event.target as HTMLElement).tagName === 'INPUT') return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', text);
  };
  const pasteText = (cell: ActedCell, text: string) => {
    if (!canChange(cell)) setFailed('Not pasted: the rows have changed since.');
    // An image, or a NULL that was copied: not a reason to empty the cell.
    else if (!text) setFailed('Not pasted: the clipboard holds no text.');
    else if (!editing!.onPaste(cell.target, cell.column, pasted(text))) setFailed('Not pasted: the text in another cell is not right yet.');
  };
  // Reading the clipboard may wait for the user's answer: by then the Grid may have been drawn anew.
  const latestPasteText = useRef(pasteText);
  latestPasteText.current = pasteText;
  const paste = async (cell: ActedCell) => {
    let text: string;
    try {
      // Missing where the page is not served securely.
      text = await navigator.clipboard.readText();
    } catch {
      setFailed('Not pasted: the clipboard is refused here.');
      return;
    }
    latestPasteText.current(cell, text);
  };
  const onPaste = (event: ClipboardEvent) => {
    if (!keysCell || !canChange(keysCell) || (event.target as HTMLElement).tagName === 'INPUT') return;
    event.preventDefault();
    setFailed(undefined);
    pasteText(keysCell, event.clipboardData.getData('text/plain'));
  };

  const cursorRow = cursor && rowAt(cursor.row);
  const cursorColumn = cursor && columns[cursorData!];
  const shownValue = cursorRow ? cursorRow[cursorData!] : undefined;
  const condition = menu && cursorRow ? conditionOf?.(cursorRow, cursorData!) : undefined;
  const viewed = shownValue === undefined ? undefined : valueView(shownValue, cursorColumn?.uuid);

  const rows = [];
  for (let index = from; index < to; index++) {
    const inside = range && index >= range.fromRow && index <= range.toRow;
    rows.push(
      <Row
        key={index}
        row={rowAt(index)}
        index={index}
        columns={columns}
        places={places}
        from={inside ? range.fromCol : -1}
        to={inside ? range.toCol : -1}
        cursor={cursor?.row === index ? cursor.col : -1}
        current={cursor?.row === index}
        editing={editing}
        onFollow={onFollow && follow}
      />,
    );
  }
  const added = [];
  for (let insert = 0; editing && insert < editing.added; insert++) {
    added.push(<NewRow key={`new${insert}`} target={newRow(insert)} columns={columns} places={places} editing={editing} />);
  }
  const span = places.length + 1;

  const sized = widths && places.map((column) => widths[keys[column]!] ?? NEW_WIDTH);
  /** The row numbers, which the user does not size: room for the last one. */
  const numbers = `calc(${Math.max(2, String(rowCount).length)}ch + 17px)`;
  /** Every column as wide as it is now: what a first resize starts from. */
  const measured = (): ColumnWidths => {
    const headers = scroller.current!.querySelectorAll<HTMLElement>('thead th:not(.rn)');
    // The Hidden columns keep the widths they had.
    return { ...widths, ...Object.fromEntries(places.map((column, place) => [keys[column]!, headers[place]!.getBoundingClientRect().width])) };
  };
  const resizing = useRef<{ x: number; key: string; from: ColumnWidths; moved: boolean }>(undefined);
  const startResize = (event: PointerEvent<HTMLElement>, key: string) => {
    if (event.button !== 0) return;
    // The edge is not for moving the column.
    event.stopPropagation();
    // No text is selected by the drag.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizing.current = { x: event.clientX, key, from: measured(), moved: false };
  };
  const resize = (event: PointerEvent) => {
    const now = resizing.current;
    if (!now || (!now.moved && event.clientX === now.x)) return;
    now.moved = true;
    onWidths({ ...now.from, [now.key]: Math.max(MIN_WIDTH, now.from[now.key]! + event.clientX - now.x) });
  };
  const fit = (key: string, place: number) => {
    // The header is the first; a row that only keeps the place of others has no such cell.
    const cells = scroller.current!.querySelectorAll<HTMLElement>(`tr > :nth-child(${place + 2})`);
    onWidths({ ...measured(), [key]: Math.max(MIN_WIDTH, ...Array.from(cells, contentWidth)) });
  };
  /** Shows the columns at other places. */
  const arrange = (next: number[], reset?: boolean) => {
    // The Hidden columns stay where they were among the others.
    let taken = 0;
    const full = allPlaces.map((column) => (hiddenColumns.has(column) ? column : next[taken++]!));
    onOrder(!reset && isArranged(full) ? full.map((column) => keys[column]!) : undefined);
    // The cursor stays with its column; a range may not be one block any more. A new row is told by its column.
    if (!active) return setSelection(undefined);
    const cell = { row: active.cursor.row, col: next.indexOf(cursorData!) };
    byMouse.current = cell.col !== active.cursor.col;
    setSelection({ anchor: cell, cursor: cell });
  };
  /** A header being dragged: the place it left, and the place it would be dropped before, once it is a drag. */
  const [headerMove, setHeaderMove] = useState<{ from: number; before?: number; x: number; y: number }>();
  const headerPress = useRef<{ x: number; y: number; from: number }>(undefined);
  /** The pointer was dragged since it went down on a header: the click that follows is not one. */
  const headerDragged = useRef(false);
  const startHeaderMove = (event: PointerEvent, from: number) => {
    headerDragged.current = false;
    if (event.button !== 0) return;
    // On what was pressed, so that a click still reaches its button.
    (event.target as Element).setPointerCapture(event.pointerId);
    headerPress.current = { x: event.clientX, y: event.clientY, from };
  };
  /** Where the dragged header's pointer is, for the scrolling that goes on while it stays still. */
  const pointerX = useRef(0);
  /** The place a header dropped at `x` would land before. */
  const placeBefore = (x: number) =>
    [...scroller.current!.querySelectorAll('thead th:not(.rn)')].filter((header) => {
      const { left, width } = header.getBoundingClientRect();
      return left + width / 2 < x;
    }).length;
  const movingHeader = headerMove !== undefined;
  useEffect(() => {
    if (!movingHeader) return;
    const timer = setInterval(() => {
      const element = scroller.current!;
      const x = pointerX.current;
      const { left, right } = element.getBoundingClientRect();
      const step = x > right - SCROLL_EDGE ? SCROLL_STEP : x < left + SCROLL_EDGE ? -SCROLL_STEP : 0;
      if (!step) return;
      element.scrollLeft += step;
      setHeaderMove((move) => move && { ...move, before: placeBefore(x) });
    }, 30);
    return () => clearInterval(timer);
  }, [movingHeader]);
  const moveHeader = (event: PointerEvent) => {
    const now = headerPress.current;
    // Up and down counts too: a drag never sorts.
    if (!now || (!headerDragged.current && Math.hypot(event.clientX - now.x, event.clientY - now.y) < DRAG_FROM)) return;
    headerDragged.current = true;
    pointerX.current = event.clientX;
    setHeaderMove({ from: now.from, before: placeBefore(event.clientX), x: event.clientX, y: event.clientY });
  };
  /** The drag ended without a drop (pointercancel): nothing moves. */
  const cancelHeaderMove = () => {
    headerPress.current = undefined;
    setHeaderMove(undefined);
  };
  const dropHeader = () => {
    headerPress.current = undefined;
    setHeaderMove(undefined);
    if (headerMove?.before === undefined || headerMove.before === headerMove.from || headerMove.before === headerMove.from + 1) return;
    const next = places.filter((_, place) => place !== headerMove.from);
    next.splice(headerMove.before > headerMove.from ? headerMove.before - 1 : headerMove.before, 0, places[headerMove.from]!);
    arrange(next);
  };
  const dropMark = (place: number) =>
    headerMove?.before === place ? 'drop-before' : headerMove?.before === places.length && place === places.length - 1 ? 'drop-after' : undefined;
  const menuTarget = menu && canChange(menu.cell) ? menu.cell : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {headerMove && (
        // The drag ghost: a copy of the header under the pointer.
        <div className="drag-ghost" aria-hidden style={{ left: headerMove.x + 8, top: headerMove.y + 8 }}>
          {columns[places[headerMove.from] ?? -1]?.name}
        </div>
      )}
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-auto outline-none"
        tabIndex={0}
        aria-label={`${label}, cells`}
        onKeyDown={onKeyDown}
        onCopy={onCopy}
        onPaste={onPaste}
      >
        <table
          className={sized ? 'dg sized' : 'dg'}
          style={sized && { width: `calc(${sized.reduce((sum, width) => sum + width, 0)}px + ${numbers})` }}
          aria-label={label}
          aria-rowcount={rowCount}
        >
          {sized && (
            <colgroup>
              <col style={{ width: numbers }} />
              {sized.map((width, place) => (
                <col key={place} style={{ width }} />
              ))}
            </colgroup>
          )}
          <thead>
            <tr>
              <th className="rn" aria-label="Row" />
              {places.map((column, place) => {
                const { name, numeric, type, primary, foreign } = columns[column]!;
                const direction = sorted?.column === name ? (sorted.descending ? 'descending' : 'ascending') : undefined;
                const marks = (
                  <>
                    {primary && <KeyRound size={11} strokeWidth={1.75} role="img" aria-label="Primary key" />}
                    {foreign && <Link2 size={11} strokeWidth={1.75} role="img" aria-label="Foreign key" />}
                  </>
                );
                return (
                  // Two columns may have one name.
                  <th
                    key={column}
                    className={[numeric && 'num', headerMove?.from === place && 'dragging', dropMark(place)].filter(Boolean).join(' ') || undefined}
                    aria-sort={direction}
                    onPointerDown={(event) => startHeaderMove(event, place)}
                    onPointerMove={moveHeader}
                    onPointerUp={dropHeader}
                    onPointerCancel={cancelHeaderMove}
                    onLostPointerCapture={() => {
                      headerPress.current = undefined;
                      setHeaderMove(undefined);
                    }}
                  >
                    {onSort ? (
                      // A click from the keyboard has no `detail`.
                      <button type="button" className="sortbtn" onClick={(event) => !(headerDragged.current && event.detail) && onSort(name)}>
                        <span>{name}</span>
                        {marks}
                        {type && <span className="ty">{type}</span>}
                        {direction === 'ascending' && <ArrowUp size={11} strokeWidth={1.75} aria-hidden />}
                        {direction === 'descending' && <ArrowDown size={11} strokeWidth={1.75} aria-hidden />}
                      </button>
                    ) : (
                      <>
                        <span>{name}</span>
                        {marks}
                        {type && <span className="ty">{type}</span>}
                      </>
                    )}
                    {/* For the mouse only: a screen reader is not told of it. */}
                    <span
                      className="colsize"
                      aria-hidden
                      onPointerDown={(event) => startResize(event, keys[column]!)}
                      onPointerMove={resize}
                      onLostPointerCapture={() => (resizing.current = undefined)}
                      onDoubleClick={() => fit(keys[column]!, place)}
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody onMouseDown={onMouseDown} onMouseOver={onMouseOver} onContextMenu={onContextMenu}>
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
      {menu && (
        <CellMenu x={menu.x} y={menu.y} onClose={closeMenu}>
          <CellMenuItem onChoose={() => void copy()}>Copy</CellMenuItem>
          {menuTarget && <CellMenuItem onChoose={() => void paste(menuTarget)}>Paste</CellMenuItem>}
          {menuTarget && columns[menuTarget.column]?.nullable && editing!.cell(menuTarget.target, menuTarget.column, rowAt(menuTarget.target)).value !== null && (
            <CellMenuItem onChoose={() => editing!.onSetNull(menuTarget.target, menuTarget.column)}>Set NULL</CellMenuItem>
          )}
          {condition !== undefined && (
            <>
              <div className="msep" />
              <div className="mcond">{condition.slice(0, SHOWN)}</div>
              <CellMenuItem onChoose={() => onFilter?.(condition, true)}>Add to filter</CellMenuItem>
              <CellMenuItem onChoose={() => onFilter?.(condition, false)}>Filter by this</CellMenuItem>
            </>
          )}
        </CellMenu>
      )}
      <div className="flex h-7 flex-none items-center gap-2 border-t border-divider px-2">
        <button type="button" className="btn btn-sm" aria-pressed={panel} onClick={() => setPanel(!panel)}>
          <PanelBottom size={13} strokeWidth={1.75} aria-hidden /> Value
        </button>
        {isArranged(allPlaces) && (
          <button type="button" className="btn btn-sm" onClick={() => arrange(shownPlaces(columns.map((_, column) => column), hiddenColumns), true)}>
            Reset column order
          </button>
        )}
        {failed && (
          <span role="alert" className="help">
            {failed}
          </span>
        )}
      </div>
      {panel && (
        <section aria-label="Value panel" className="vp">
          {viewed && cursorColumn && cursor ? (
            <>
              <div className="vph">
                <strong>{cursorColumn.name}</strong>
                <span className="help">
                  row {cursor.row + 1}
                  {viewed.kind === 'json' && ', JSON'}
                  {viewed.kind === 'binary' && `, binary, ${viewed.bytes} ${viewed.bytes === 1 ? 'byte' : 'bytes'}`}
                </span>
                {cursorColumn.follows && shownValue !== null && cursorRow && (
                  <button type="button" className="btn btn-sm" onClick={() => onFollow?.(cursorRow, cursorData!)}>
                    <Link2 size={13} strokeWidth={1.75} aria-hidden /> Follow foreign key
                  </button>
                )}
              </div>
              {viewed.uuid && <pre aria-label="UUID">{viewed.uuid}</pre>}
              <pre aria-label="Value" className={viewed.kind === 'null' ? 'null' : undefined}>
                {viewed.text}
              </pre>
              {!!cursorColumn.constraints?.length && (
                <ul aria-label="Constraints">
                  {cursorColumn.constraints.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p className="help m-2">Select a cell to see its value.</p>
          )}
        </section>
      )}
    </div>
  );
}
