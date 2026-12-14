import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

interface Props {
  /** Where it opens, in the window. */
  x: number;
  y: number;
  onClose: () => void;
  /** Its items: `CellMenuItem`s, and what is shown between them. */
  children: ReactNode;
}

/** The menu of a Grid's cell. Choosing an item closes it, after the item has done its work. */
export function CellMenu({ x, y, onClose, children }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const items = () => [...root.current!.querySelectorAll<HTMLElement>('[role="menuitem"]')];

  // Before it is painted: moved back inside the window where it would reach over an edge.
  useLayoutEffect(() => {
    const element = root.current!;
    element.style.left = `${Math.max(0, Math.min(x, window.innerWidth - element.offsetWidth))}px`;
    element.style.top = `${Math.max(0, Math.min(y, window.innerHeight - element.offsetHeight))}px`;
    items()[0]?.focus({ preventScroll: true });
  }, [x, y]);
  useEffect(() => {
    const away = (event: Event) => !root.current?.contains(event.target as Node) && close.current();
    document.addEventListener('mousedown', away);
    // Scrolling does not bubble.
    document.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
    if (to !== undefined) all.at(to % all.length)?.focus();
    else if (event.key === 'Escape' || event.key === 'Tab') onClose();
    else return;
    event.preventDefault();
  };

  return (
    <div
      ref={root}
      role="menu"
      aria-label="Cell"
      className="menu at"
      onKeyDown={onKeyDown}
      onClick={(event) => (event.target as HTMLElement).closest('[role="menuitem"]') && onClose()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}

export function CellMenuItem({ onChoose, children }: { onChoose: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" tabIndex={-1} className="mi" onClick={onChoose}>
      {children}
    </button>
  );
}
