import type { ConnectionInput, FilesToAllow, KeyFile } from '@agentable/shared';
import { useId } from 'react';
import { Dialog } from './Dialog.tsx';

export const FIELD_NAMES: Record<KeyFile['field'], string> = {
  tlsCa: 'CA certificate',
  tlsCert: 'Client certificate',
  tlsKey: 'Client key',
  sshKey: 'SSH private key',
};

interface Props {
  filesToAllow: FilesToAllow;
  /** What names them. */
  what?: string;
  /** What the files would be used to connect to. */
  connection: Extract<ConnectionInput, { host: string }>;
  onAllow: () => void;
  onCancel: () => void;
}

/** Shows the key and certificate files a Project file names, and leaves it to the user whether they are used. */
export function FilesDialog({
  filesToAllow: { files },
  what = 'This Project connection',
  connection: { host, port, sshHost, sshPort, sshUser },
  onAllow,
  onCancel,
}: Props) {
  const id = useId();
  // The approval is bound to the SSH server too, so it is shown.
  const server = `${host}:${port}${sshHost ? ` through ${sshUser}@${sshHost}:${sshPort}` : ''}`;
  return (
    <Dialog aria-labelledby={`${id}-title`} aria-describedby={`${id}-why`} onClose={onCancel}>
      <div className="flex flex-col gap-3 wrap-anywhere">
        <h2 id={`${id}-title`} className="h m-0 text-[20px]">
          Use these files?
        </h2>
        <p id={`${id}-why`} className="m-0">
          {what} names files on this machine, to connect to {server}. Nothing has been read or sent.
          Allow them only if you expect them.
        </p>
        <dl className="m-0 flex flex-col gap-1">
          {files.map(({ field, path, leadsTo }) => (
            <div key={field}>
              <dt className="lbl">{FIELD_NAMES[field]}</dt>
              <dd className="m-0 font-mono">{path}</dd>
              {leadsTo && <dd className="m-0 font-mono">a link to {leadsTo}</dd>}
            </div>
          ))}
        </dl>
        <div className="flex justify-end gap-2">
          {/* First, so it has the focus on opening: Enter alone allows nothing. */}
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={onAllow}>
            Use these files
          </button>
        </div>
      </div>
    </Dialog>
  );
}
