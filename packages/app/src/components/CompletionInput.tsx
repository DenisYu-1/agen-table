import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Engine } from '@agentable/shared';
import { columnSuggestions, columnText } from '../columnSuggest.ts';
import { PickList } from './PickList.tsx';

/** The word being typed before `at`, with a quote that opens it. */
const WORD = /[`"]?[\p{L}\p{N}_$]*$/u;

/**
 * A text input that suggests column names while typing: after one character, or with Ctrl+Space. Nothing is
 * highlighted until an arrow key, so Enter goes on to `onKeyDown` (which applies the filter); Tab or Enter on a
 * highlighted name inserts it, Esc closes the list.
 */
export function CompletionInput({
  label,
  value,
  onChange,
  onKeyDown,
  columns,
  engine,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** Every column of the table, in the order to offer them. */
  columns: readonly string[];
  engine: Engine;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  /** Where the word being completed is, or nothing while the list is closed. */
  const [open, setOpen] = useState<{ typed: string; from: number; to: number }>();
  const [highlighted, setHighlighted] = useState(-1);
  const names = open ? columnSuggestions(columns, open.typed.replace(/^[`"]/, '')) : [];
  const shown = open !== undefined && names.length > 0;

  const close = () => {
    setOpen(undefined);
    setHighlighted(-1);
  };
  const look = (text: string, cursor: number, always: boolean) => {
    const word = WORD.exec(text.slice(0, cursor))![0];
    if (!word && !always) return close();
    setOpen({ typed: word, from: cursor - word.length, to: cursor });
    setHighlighted(-1);
  };
  const insert = (input: HTMLInputElement, name: string) => {
    if (!open) return;
    const text = columnText(engine, name);
    onChange(value.slice(0, open.from) + text + value.slice(open.to));
    const cursor = open.from + text.length;
    close();
    // The value is the owner's: the cursor goes in once it has been written.
    requestAnimationFrame(() => input.setSelectionRange(cursor, cursor));
  };

  return (
    <span className="completion">
      <input
        ref={field}
        type="text"
        aria-label={label}
        spellCheck={false}
        autoComplete="off"
        aria-controls={shown ? id : undefined}
        aria-activedescendant={shown && highlighted >= 0 ? `${id}-${highlighted}` : undefined}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          look(event.target.value, event.target.selectionStart ?? event.target.value.length, false);
        }}
        onBlur={close}
        onKeyDown={(event) => {
          const input = event.currentTarget;
          if (event.ctrlKey && event.key === ' ') {
            event.preventDefault();
            look(value, input.selectionStart ?? value.length, true);
          } else if (shown && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (shown && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setHighlighted((at) => (at < 0 ? (step > 0 ? 0 : names.length - 1) : (at + step + names.length) % names.length));
          } else if (shown && highlighted >= 0 && (event.key === 'Enter' || event.key === 'Tab')) {
            event.preventDefault();
            insert(input, names[highlighted]!);
          } else if (event.key !== 'Shift' && event.key !== 'Control') {
            onKeyDown?.(event);
          }
        }}
      />
      {shown && (
        <PickList
          id={id}
          label={`${label} columns`}
          items={names.map((label) => ({ label }))}
          highlighted={highlighted}
          onHighlight={setHighlighted}
          onPick={(at) => field.current && insert(field.current, names[at]!)}
        />
      )}
    </span>
  );
}
