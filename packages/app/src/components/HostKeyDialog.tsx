import type { SshHostKey } from '@agentable/shared';
import { useEffect, useId, useRef } from 'react';

interface Props {
  hostKey: SshHostKey;
  onTrust: () => void;
  onCancel: () => void;
}

/** Shows an SSH host key the user has not accepted, and leaves it to them. */
export function HostKeyDialog({ hostKey: { host, port, type, fingerprint, previous }, onTrust, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-why`}
      onClose={onCancel}
    >
      <div className="flex flex-col gap-3 wrap-anywhere">
        <h2 id={`${id}-title`} className="h m-0 text-[20px]">
          {previous ? 'The SSH host key has changed' : 'Unknown SSH host key'}
        </h2>
        <p id={`${id}-why`} className={previous ? 'banner-danger m-0' : 'm-0'}>
          {previous
            ? `${host}:${port} does not show the key you accepted before. Someone may be in between, or the server was set up again. Nothing was sent to it.`
            : `You have not connected to ${host}:${port} before. Compare the fingerprint with what its administrator says. Nothing has been sent to it.`}
        </p>
        <dl className="m-0 flex flex-col gap-1">
          {previous && (
            <>
              <dt className="lbl">Accepted before</dt>
              <dd className="m-0 font-mono">{previous}</dd>
            </>
          )}
          <dt className="lbl">
            {previous ? 'Shown now' : 'Fingerprint'} ({type})
          </dt>
          <dd className="m-0 font-mono">{fingerprint}</dd>
        </dl>
        <div className="flex justify-end gap-2">
          {/* First, so it has the focus on opening: Enter alone accepts nothing. */}
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={`btn ${previous ? 'btn-danger' : 'btn-primary'}`} onClick={onTrust}>
            {previous ? 'Trust the new key' : 'Trust and connect'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
