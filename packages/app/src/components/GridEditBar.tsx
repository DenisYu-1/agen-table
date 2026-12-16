import type { GridEditable } from '@agentable/shared';
import type { useGridEditing } from './useGridEditing.ts';

interface Props {
  /** What the server said of the table; not yet known, nothing is shown. */
  editable?: GridEditable;
  edits: ReturnType<typeof useGridEditing>;
  /** The rows are being replaced: nothing can be changed. */
  busy: boolean;
  onReview: () => void;
}

/** Above a grid: what changes the table's rows, the pending ones counted, or why they cannot be changed. */
export function GridEditBar({ editable, edits, busy, onReview }: Props) {
  if (!editable) return null;
  if (!editable.editable) {
    return (
      <p role="status" aria-label="Read only" className="help m-0 border-b border-divider px-2 py-1">
        Read only: {editable.reason}.
      </p>
    );
  }
  const { count } = edits;
  const hasActive = edits.hasActive && !busy;
  return (
    <div role="toolbar" aria-label="Edit rows" className="flex flex-wrap items-center gap-2 border-b border-divider px-2 py-1">
      <button type="button" className="btn btn-sm" disabled={busy} onClick={edits.addRow}>
        Add row
      </button>
      <button type="button" className="btn btn-sm" disabled={!hasActive} onClick={() => edits.setTo(null)}>
        Set NULL
      </button>
      <button type="button" className="btn btn-sm" disabled={!hasActive} onClick={() => edits.setTo({ default: true })}>
        Set DEFAULT
      </button>
      <button type="button" className="btn btn-sm" disabled={!hasActive} onClick={edits.deleteRow}>
        Delete row
      </button>
      <span className="vr" />
      <button type="button" className="btn btn-sm" disabled={!hasActive} onClick={edits.revertCell}>
        Revert cell
      </button>
      <button type="button" className="btn btn-sm" disabled={!hasActive} onClick={edits.revertRow}>
        Revert row
      </button>
      <button type="button" className="btn btn-sm" disabled={!count} onClick={edits.revertAll}>
        Revert all
      </button>
      <span className="flex-1" />
      <span role="status" aria-label="Pending changes" className="help">
        {count === 0 ? 'No pending changes' : `${count} pending ${count === 1 ? 'change' : 'changes'}`}
      </span>
      <button type="button" className="btn btn-sm btn-primary" disabled={!count} onClick={onReview}>
        Review changes
      </button>
    </div>
  );
}
