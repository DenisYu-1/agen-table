import { useEffect, useRef, type DialogHTMLAttributes, type ReactNode } from 'react';

type Props = Omit<DialogHTMLAttributes<HTMLDialogElement>, 'className' | 'onClose'> & {
  wide?: boolean;
  /** It was closed, by Esc too. */
  onClose: () => void;
  children: ReactNode;
};

/** A modal dialog of the browser's own, open as long as it is rendered: it holds the focus, and Esc cancels. */
export function Dialog({ wide, onClose, children, ...rest }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      {...rest}
      ref={dialog}
      className={wide ? 'dialog wide' : 'dialog'}
      // A dialog inside closes too, and its event comes by here.
      onClose={(event) => event.target === event.currentTarget && onClose()}
    >
      {children}
    </dialog>
  );
}
