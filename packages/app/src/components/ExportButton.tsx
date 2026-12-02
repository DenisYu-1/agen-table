import {
  API_PATHS,
  EXPORT_FORMATS,
  type ConnectionRef,
  type ExportFormat,
  type ExportRequest,
  type ExportResult,
  type ExportSource,
} from '@agentable/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { Dialog } from './Dialog.tsx';

const LABELS: Record<ExportFormat, string> = { csv: 'CSV', json: 'JSON', sql: 'SQL INSERTs', markdown: 'Markdown' };

/** How long the design's toasts stay. */
const TOAST_MS = 2600;

interface Props {
  fetchJson: FetchJson;
  connection: ConnectionRef;
  /** What is exported: all of it, not only what is loaded. */
  source: ExportSource;
  /** Says what is exported, for the button's name. */
  what: string;
}

/** "Export…": the format and where to, then the server writes the file as it reads the rows. */
export function ExportButton({ fetchJson, connection, source, what }: Props) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<ExportResult>();
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(undefined), TOAST_MS * 2);
    return () => clearTimeout(timer);
  }, [done]);

  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm" aria-label={`Export ${what}`} onClick={() => setOpen(true)}>
        Export…
      </button>
      {open && (
        <ExportDialog
          fetchJson={fetchJson}
          connection={connection}
          source={source}
          what={what}
          onClose={() => setOpen(false)}
          onDone={(result) => {
            setOpen(false);
            setDone(result);
          }}
        />
      )}
      {done && (
        <p role="status" aria-label="Export done" className="toast">
          Exported {done.rows.toLocaleString('en-US')} {done.rows === 1 ? 'row' : 'rows'} to {done.path}
        </p>
      )}
    </>
  );
}

interface DialogProps extends Props {
  onClose: () => void;
  onDone: (result: ExportResult) => void;
}

function ExportDialog({ fetchJson, connection, source, what, onClose, onDone }: DialogProps) {
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [raw, setRaw] = useState(false);
  const [path, setPath] = useState('');
  const [failure, setFailure] = useState<string>();
  const [working, setWorking] = useState(false);
  const id = useId();

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (working) return;
    setWorking(true);
    setFailure(undefined);
    const body: ExportRequest = {
      ...connection,
      format,
      source,
      ...(format === 'csv' && raw && { raw }),
      ...(path.trim() && { path: path.trim() }),
    };
    fetchJson(API_PATHS.export, { method: 'POST', body }).then(
      (result) => onDone(result as ExportResult),
      (error) => {
        setWorking(false);
        setFailure(errorText(error));
      },
    );
  };

  return (
    <Dialog aria-labelledby={`${id}-title`} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={send}>
        <h2 id={`${id}-title`} className="h m-0 text-[20px]">
          Export {what}
        </h2>
        <label className="lbl" htmlFor={`${id}-format`}>
          Format
        </label>
        <select
          id={`${id}-format`}
          className="input"
          value={format}
          onChange={(event) => setFormat(event.target.value as ExportFormat)}
        >
          {EXPORT_FORMATS.map((one) => (
            <option key={one} value={one}>
              {LABELS[one]}
            </option>
          ))}
        </select>
        {format === 'csv' && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={raw} onChange={(event) => setRaw(event.target.checked)} />
            Export formulas as they are
          </label>
        )}
        {format === 'csv' && !raw && (
          <p className="help m-0">
            Text a spreadsheet would run as a formula (starting with = + - @) gets a ' in front, so that opening the
            file runs nothing.
          </p>
        )}
        <label className="lbl" htmlFor={`${id}-path`}>
          File
        </label>
        <input
          id={`${id}-path`}
          className="input"
          autoComplete="off"
          spellCheck={false}
          placeholder="Left empty: a new file in Downloads"
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        {failure && (
          <p role="alert" className="banner-danger m-0">
            {failure}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={working}>
            {working ? 'Exporting…' : 'Export'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
