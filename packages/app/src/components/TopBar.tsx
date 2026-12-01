import { Moon, Search } from 'lucide-react';
import type { Ref } from 'react';

export function Brand({ onClick }: { onClick?: () => void }) {
  return (
    <button type="button" className="brand" onClick={onClick} aria-label="Agentable home">
      Agen<b>table</b>
    </button>
  );
}

/** Without `onChange` there is nothing to search yet, so the field takes no input. */
export function SearchField({
  label,
  placeholder,
  kbd,
  value,
  onChange,
  inputRef,
}: {
  label: string;
  placeholder: string;
  kbd?: string;
  value?: string;
  onChange?: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <label className="search w-full">
      <Search size={14} strokeWidth={1.5} aria-hidden />
      <input
        ref={inputRef}
        // Esc empties it.
        type="search"
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={onChange && ((event) => onChange(event.target.value))}
        disabled={!onChange}
      />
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
