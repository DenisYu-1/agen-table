import type { CellValue, GridEditable, Value } from '@agentable/shared';
import { useCallback, useMemo, useState } from 'react';
import {
  addRow,
  hexText,
  cellOf,
  changesOf,
  insertOf,
  isDefault,
  isNewRow,
  NO_CHANGES,
  parseHex,
  parseUuid,
  uuidText,
  pendingCount,
  revertAll,
  revertCell,
  revertRow,
  setCell,
  toggleDelete,
  type Pending,
} from '../gridEdits.ts';
import type { GridEditing } from './DataGrid.tsx';

const textOf = (value: CellValue | undefined) =>
  value === undefined || value === null || typeof value !== 'string' ? '' : value;

/**
 * The pending changes of a grid, and what the user does to them. `editable` is what the server said of the table:
 * without a key to find rows by, nothing can be changed.
 */
export function useGridEditing(
  columns: string[],
  rowAt: (index: number) => Value[] | undefined,
  editable?: GridEditable,
  /** Which columns hold bytes, which are typed as hex. */
  binary: boolean[] = [],
  /** Which of those are UUID columns, which are typed as UUIDs. */
  uuid: boolean[] = [],
  /** What was pending when the grid was last shown. */
  initial: Pending = NO_CHANGES,
) {
  const [pending, setPending] = useState<Pending>(initial);
  const [active, setActive] = useState<{ target: number; column: number }>();
  const [typing, setTyping] = useState<{ target: number; column: number; text: string; initial: string; invalid?: boolean }>();

  // The new row acted on is gone: while drawing, so that the grid goes back to its own cursor at once.
  if (active && isNewRow(active.target) && insertOf(active.target) >= pending.inserts.length) setActive(undefined);

  const activate = useCallback((target: number, column: number) => setActive({ target, column }), []);
  const deactivate = useCallback(() => setActive(undefined), []);
  const readOf = (target: number) => (isNewRow(target) ? undefined : rowAt(target));
  /** A cell as it is typed. */
  const textAt = (target: number, column: number, read?: Value[]) => {
    const { value } = cellOf(pending, target, column, read);
    return value && typeof value === 'object' && !isDefault(value) ? ((uuid[column] && uuidText(value)) || hexText(value)) : textOf(value);
  };
  /** What was typed or pasted, as a value of its column; `undefined` if it is not one. */
  const parse = (column: number, text: string) => (!binary[column] ? text : uuid[column] ? parseUuid(text) : parseHex(text));
  /** Sets a cell. What is still being typed into it is let go. */
  const put = (target: number, column: number, value: CellValue) => {
    setPending((now) => setCell(now, target, column, value, readOf(target)));
    setTyping((now) => (now?.target === target && now.column === column ? undefined : now));
  };
  const typed = !!typing && typing.text !== typing.initial;
  const commit = () => {
    if (!typing) return;
    const { target, column, text } = typing;
    if (!typed) return setTyping(undefined);
    const value = parse(column, text);
    if (value === undefined) return setTyping({ ...typing, invalid: true });
    put(target, column, value);
  };

  const editing = useMemo((): GridEditing | undefined => {
    if (!editable?.editable) return undefined;
    return {
      cell: (target, column, read) => cellOf(pending, target, column, read),
      deleted: (target) => pending.deletes.has(target),
      added: pending.inserts.length,
      active,
      editing: typing,
      onActivate: activate,
      onEdit: (target, column, read) => {
        setActive({ target, column });
        const initial = textAt(target, column, read);
        setTyping({ target, column, text: initial, initial });
      },
      onText: (text) => setTyping((now) => now && { ...now, text, invalid: false }),
      onCommit: commit,
      onCancel: () => setTyping(undefined),
      onPaste: (target, column, text) => {
        const value = parse(column, text);
        if (value !== undefined) {
          put(target, column, value);
          return true;
        }
        // It is put right by typing, in one cell at a time: text refused in another is not lost.
        const elsewhere = typing && (typing.target !== target || typing.column !== column);
        if (elsewhere && typed && parse(typing.column, typing.text) === undefined) return false;
        commit();
        setTyping({ target, column, text, initial: textAt(target, column, readOf(target)), invalid: true });
        return true;
      },
      onSetNull: (target, column) => put(target, column, null),
    };
    // `commit` reads `typing`, which is in the list.
  }, [editable, pending, active, typing, activate, binary, uuid]);

  const onActive = (change: (target: number, column: number) => void) => active && change(active.target, active.column);
  return {
    editing,
    count: pendingCount(pending),
    /** A cell is open with text that is not among the changes yet. */
    typed,
    /** As it is now, to be kept. */
    pending,
    changes: () => (editable?.editable ? changesOf(pending, columns, editable.key) : []),
    hasActive: active !== undefined,
    deactivate,
    addRow: () => setPending((now) => addRow(now)),
    setTo: (value: CellValue) =>
      onActive((target, column) => put(target, column, value)),
    deleteRow: () =>
      onActive((target) => {
        const read = readOf(target);
        setPending((now) => (isNewRow(target) ? revertRow(now, target) : read ? toggleDelete(now, target, read) : now));
      }),
    revertCell: () => onActive((target, column) => setPending((now) => revertCell(now, target, column))),
    revertRow: () => onActive((target) => setPending((now) => revertRow(now, target))),
    revertAll: () => {
      setPending(revertAll());
      setTyping(undefined);
    },
  };
}
