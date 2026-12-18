/** The context menu of an explorer row. */
import type { ReactNode } from 'react';

interface Props {
  /** What the menu is of: "Actions of <label>". */
  label?: string;
  /** For a menu that is not of a row's actions: all of its name. */
  'aria-label'?: string;
  x: number;
  y: number;
  onClose: () => void;
  children: ReactNode;
}

export function RowMenu({ label, 'aria-label': name, x, y, onClose, children }: Props) {
  return (
    <div
      className="fixed inset-0 z-40"
      onClick={onClose}
      onContextMenu={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div
        role="menu"
        aria-label={name ?? `Actions of ${label}`}
        className="menu"
        style={{ position: 'fixed', top: y, left: x }}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.key === 'Escape' && onClose()}
      >
        {children}
      </div>
    </div>
  );
}

export function MenuItem({ label, keys, disabled, onClick }: { label: string; keys?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" className="mi" disabled={disabled} onClick={onClick}>
      <span className="min-w-0 flex-1">{label}</span>
      {keys && <span className="kbd">{keys}</span>}
    </button>
  );
}
