import { Moon, Search } from 'lucide-react';

export function Brand({ onClick }: { onClick?: () => void }) {
  return (
    <button type="button" className="brand" onClick={onClick} aria-label="Agentable home">
      Agen<b>table</b>
    </button>
  );
}

/** Nothing to search yet, so the field takes no input. */
export function SearchField({ label, placeholder, kbd }: { label: string; placeholder: string; kbd?: string }) {
  return (
    <label className="search w-full">
      <Search size={14} strokeWidth={1.5} aria-hidden />
      <input aria-label={label} placeholder={placeholder} disabled />
      {kbd && <span className="kbd">{kbd}</span>}
    </label>
  );
}

export function ThemeButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="ib" onClick={onClick} aria-label="Toggle dark theme" title="Toggle theme">
      <Moon size={15} strokeWidth={1.5} aria-hidden />
    </button>
  );
}
