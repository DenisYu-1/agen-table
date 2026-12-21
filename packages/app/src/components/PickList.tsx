import { useEffect, useRef } from 'react';

export type PickItem = {
  /** What the item is told by (and the option's accessible name). */
  label: string;
  /** Dim text after the label, such as a type. */
  detail?: string;
  /** Drawn faded. */
  dim?: boolean;
};

/**
 * A small list of items, one highlighted by the owner (-1: none). It takes no keys and no focus: the owner keeps
 * the focus (an input) and moves `highlighted`; a click or a press picks.
 */
export function PickList({
  id,
  label,
  items,
  highlighted,
  onPick,
  onHighlight,
  className = '',
}: {
  /** For the owner's `aria-controls` and `aria-activedescendant` (option i is `${id}-${i}`). */
  id: string;
  label: string;
  items: PickItem[];
  highlighted: number;
  onPick: (index: number) => void;
  onHighlight?: (index: number) => void;
  className?: string;
}) {
  const current = useRef<HTMLLIElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);
  return (
    <ul id={id} role="listbox" aria-label={label} className={`picklist ${className}`}>
      {items.map((item, at) => (
        <li
          key={item.label}
          id={`${id}-${at}`}
          ref={at === highlighted ? current : undefined}
          role="option"
          aria-selected={at === highlighted}
          className={item.dim ? 'dim' : undefined}
          // The press must not take the focus from the owner's input.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(at)}
          onMouseMove={() => at !== highlighted && onHighlight?.(at)}
        >
          <span>{item.label}</span>
          {item.detail && <span className="detail">{item.detail}</span>}
        </li>
      ))}
    </ul>
  );
}
