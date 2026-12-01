import type { ReactNode } from 'react';

/** One way to narrow the home page down, with how many Connections it holds. */
export function FilterButton({
  label,
  count,
  icon,
  title,
  pressed,
  onClick,
}: {
  label: string;
  count: number;
  icon: ReactNode;
  title?: string;
  pressed: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="navlink min-w-0" title={title} aria-pressed={pressed} onClick={onClick}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span> <span className="help font-mono">{count}</span>
    </button>
  );
}
