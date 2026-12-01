import { useId, useState } from 'react';
import { Dialog } from './Dialog.tsx';

interface Props {
  title: string;
  /** Why it has to be typed. */
  why: string;
  /** What is typed, when it is not simply a password. */
  label?: string;
  onSubmit: (password: string) => void;
  /** A saved one may be sent after all: what the button says, and what it does. */
  saved?: { label: string; onUse: () => void };
  onCancel: () => void;
}

/** Asks for a password and keeps none of it. No form of its own, so it may be rendered inside one. */
export function PasswordDialog({ title, why, label = 'Password', onSubmit, saved, onCancel }: Props) {
  const [password, setPassword] = useState('');
  const id = useId();
  return (
    <Dialog aria-labelledby={`${id}-title`} aria-describedby={`${id}-why`} onClose={onCancel}>
      <div className="flex flex-col gap-3">
        <h2 id={`${id}-title`} className="h m-0 text-[20px] wrap-anywhere">
          {title}
        </h2>
        <p id={`${id}-why`} className="m-0 wrap-anywhere">
          {why}
        </p>
        <label className="lbl" htmlFor={id}>
          {label}
        </label>
        {/* The first thing in the dialog that takes the focus, so it has it on opening. */}
        <input
          id={id}
          className="input"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            // Or it would submit the form around the dialog.
            event.preventDefault();
            onSubmit(password);
          }}
        />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          {saved && (
            <button type="button" className="btn" onClick={saved.onUse}>
              {saved.label}
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => onSubmit(password)}>
            Connect
          </button>
        </div>
      </div>
    </Dialog>
  );
}
