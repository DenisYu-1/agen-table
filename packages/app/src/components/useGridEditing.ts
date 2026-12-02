import type { CellValue, GridEditable, Value } from '@agentable/shared';
import { useCallback, useMemo, useState } from 'react';
import {
  addRow,
  cellOf,
  changesOf,
  isDefault,
  NO_CHANGES,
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
export function useGridEditing(columns: string[], rowAt: (index: number) => Value[] | undefined, editable?: GridEditable) {
  const [pending, setPending] = useState<Pending>(NO_CHANGES);
  const [active, setActive] = useState<{ target: number; column: number }>();
  const [typing, setTyping] = useState<{ target: number; column: number; text: string; initial: string }>();

  const activate = useCallback((target: number, column: number) => setActive({ target, column }), []);
  const readOf = (target: number) => (target < 0 ? undefined : rowAt(target));
  const commit = () => {
    if (!typing) return;
    const { target, column, text, initial } = typing;
    setTyping(undefined);
    if (text !== initial) setPending((now) => setCell(now, target, column, text, readOf(target)));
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
        const { value } = cellOf(pending, target, column, read);
        // Binary is not typed.
        if (value !== null && value !== undefined && typeof value === 'object' && !isDefault(value)) return;
        setActive({ target, column });
        const initial = textOf(value);
        setTyping({ target, column, text: initial, initial });
      },
      onText: (text) => setTyping((now) => now && { ...now, text }),
      onCommit: commit,
      onCancel: () => setTyping(undefined),
    };
    // `commit` reads `typing`, which is in the list.
  }, [editable, pending, active, typing, activate]);

  const onActive = (change: (target: number, column: number) => void) => active && change(active.target, active.column);
  return {
    editing,
    count: pendingCount(pending),
    changes: () => (editable?.editable ? changesOf(pending, columns, editable.key) : []),
    hasActive: active !== undefined,
    addRow: () => setPending((now) => addRow(now)),
    setTo: (value: CellValue) =>
      onActive((target, column) => setPending((now) => setCell(now, target, column, value, readOf(target)))),
    deleteRow: () =>
      onActive((target) => {
        const read = readOf(target);
        setPending((now) => (target < 0 ? revertRow(now, target) : read ? toggleDelete(now, target, read) : now));
      }),
    revertCell: () => onActive((target, column) => setPending((now) => revertCell(now, target, column))),
    revertRow: () => onActive((target) => setPending((now) => revertRow(now, target))),
    revertAll: () => {
      setPending(revertAll());
      setTyping(undefined);
    },
  };
}
