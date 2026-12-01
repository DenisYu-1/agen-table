import {
  API_PATHS,
  type CrossCheck as Result,
  type CrossCheckChoice,
  type CrossCheckOutcome,
  type CrossCheckRequest,
  type CrossCheckSettings,
  type Difference,
  type FilesToAllow,
} from '@agentable/shared';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { projectName } from '../paths.ts';
import { Dialog } from './Dialog.tsx';
import { FilesDialog } from './FilesDialog.tsx';

interface Props {
  fetchJson: FetchJson;
  /** The Connections the page shows: when they are read anew, they are compared anew. */
  connections: unknown;
  /** A choice was carried out. */
  onChanged: () => void;
}

/** Says how the Connections differ from other installs' Stores, and takes a choice for each difference. */
export function CrossCheck({ fetchJson, connections, onChanged }: Props) {
  const [result, setResult] = useState<Result>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  /** What was done without asking, since the page was opened. */
  const [taken, setTaken] = useState<string[]>([]);
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });

  const check = useCallback(
    () =>
      fetchJson(API_PATHS.crossCheck).then(
        (answer) => {
          const result = answer as Result;
          setResult(result);
          if (!result.taken.length) return;
          setTaken((before) => [...before, ...result.taken]);
          changed.current();
        },
        (reason) => setError(errorText(reason)),
      ),
    [fetchJson],
  );
  useEffect(() => {
    if (connections) void check();
  }, [check, connections]);

  const count = result?.differences.length ?? 0;
  const stores = [...new Set(result?.differences.map(({ store }) => store))].join(', ');

  return (
    <>
      <span aria-live="polite" className="help">
        {count
          ? `${count} difference${count === 1 ? '' : 's'} with ${stores}`
          : taken.length
            ? `${taken.length} copied as you chose`
            : !!result?.notices.length && 'Not everything could be compared'}
      </span>
      <button
        type="button"
        className="btn"
        onClick={() => {
          setError('');
          setOpen(true);
          void check();
        }}
      >
        Cross-check
      </button>
      {open && (
        <CrossCheckDialog
          fetchJson={fetchJson}
          result={result}
          taken={taken}
          error={error}
          onError={setError}
          // Reading the Connections anew compares them anew.
          onDone={onChanged}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function CrossCheckDialog({
  fetchJson,
  result,
  taken,
  error,
  onError,
  onDone,
  onClose,
}: {
  fetchJson: FetchJson;
  result?: Result;
  taken: string[];
  error: string;
  onError: (error: string) => void;
  onDone: () => void;
  onClose: () => void;
}) {
  const title = useId();
  const [busy, setBusy] = useState(false);
  /** A copy that waits for its files to be allowed. */
  const [asking, setAsking] = useState<{
    difference: Difference;
    choice: CrossCheckChoice;
    filesToAllow: FilesToAllow;
  }>();

  const choose = (difference: Difference, choice: CrossCheckChoice, allowFiles?: string) => {
    onError('');
    setBusy(true);
    setAsking(undefined);
    const body: CrossCheckRequest = { key: difference.key, choice, allowFiles };
    fetchJson(API_PATHS.crossCheck, { method: 'POST', body })
      .then((outcome) => {
        const { filesToAllow, passwordProblem } = outcome as CrossCheckOutcome;
        if (filesToAllow) return setAsking({ difference, choice, filesToAllow });
        onError(passwordProblem ?? '');
        onDone();
      })
      .catch((reason) => {
        onError(errorText(reason));
        onDone();
      })
      .finally(() => setBusy(false));
  };

  /** Changes what is remembered; comparing anew then does what it says. */
  const remember = (method: 'PUT' | 'DELETE', body?: CrossCheckSettings) => {
    onError('');
    setBusy(true);
    fetchJson(API_PATHS.crossCheck, { method, body })
      .catch((reason) => onError(errorText(reason)))
      .finally(() => {
        setBusy(false);
        onDone();
      });
  };

  const wanted = asking?.difference[asking.choice === 'here' ? 'there' : 'here']?.connection;

  return (
    <Dialog wide aria-labelledby={title} onClose={onClose}>
      <div className="flex flex-col gap-3 wrap-anywhere">
        <h2 id={title} className="h m-0 text-[20px]">
          Cross-check
        </h2>
        <p className="help m-0">Compared with the other Stores on this machine. Nothing changes until you choose.</p>
        {result && (
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={result.takeNewest}
                disabled={busy}
                onChange={(event) => remember('PUT', { takeNewest: event.target.checked })}
              />
              Always take the newest
            </label>
            <span className="help">
              You are still asked about additions and deletions, and about what would loosen safety, send a password
              somewhere else or change key or certificate files.
            </span>
          </div>
        )}
        {taken.map((done, index) => (
          <p key={index} role="status" className="help m-0">
            {done}
          </p>
        ))}
        {result?.notices.map((notice) => (
          <p key={notice} role="alert" className="banner-warn m-0">
            {notice}
          </p>
        ))}
        {error && (
          <p role="alert" className="banner-danger m-0">
            {error}
          </p>
        )}
        {!result && !error && <p className="help m-0">Comparing…</p>}
        {result && !result.differences.length && <p className="m-0">No differences.</p>}
        {!!result?.differences.length && (
          <ul aria-label="Differences" className="m-0 flex list-none flex-col gap-2 p-0">
            {result.differences.map((difference) => (
              <Row key={difference.key} difference={difference} busy={busy} onChoose={choose} />
            ))}
          </ul>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {result?.remembered && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => remember('DELETE')}>
              Reset remembered choices
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      {asking && wanted && wanted.engine !== 'sqlite' && (
        <FilesDialog
          filesToAllow={asking.filesToAllow}
          what={
            asking.choice === 'here'
              ? `This connection from ${asking.difference.store}`
              : `The copy of this connection for ${asking.difference.store}`
          }
          connection={wanted}
          onAllow={() => choose(asking.difference, asking.choice, asking.filesToAllow.approval)}
          onCancel={() => setAsking(undefined)}
        />
      )}
    </Dialog>
  );
}

/** What each choice is called depends on which side has the Connection, and whether the other had it. */
function choicesFor({ here, there, deleted, store }: Difference): [CrossCheckChoice, string][] {
  const copyHere: [CrossCheckChoice, string] = ['here', 'Copy here'];
  const copyThere: [CrossCheckChoice, string] = ['there', `Copy to ${store}`];
  if (here && there) return [copyHere, copyThere];
  if (there) return deleted ? [copyHere, ['there', `Delete in ${store}`]] : [copyHere];
  return deleted ? [['here', 'Delete here'], copyThere] : [copyThere];
}

function Row({
  difference,
  busy,
  onChoose,
}: {
  difference: Difference;
  busy: boolean;
  onChoose: (difference: Difference, choice: CrossCheckChoice) => void;
}) {
  const { store, project, here, there, deleted } = difference;
  const mine = new Map<string, unknown>(Object.entries(here?.connection ?? {}));
  const theirs = new Map<string, unknown>(Object.entries(there?.connection ?? {}));
  const name = (here ?? there)!.connection.name;
  const fields = [...new Set([...mine.keys(), ...theirs.keys()])].filter(
    (field) => !(here && there) || mine.get(field) !== theirs.get(field),
  );
  const said = (value: unknown) => (value === undefined ? 'not set' : String(value));
  const what = deleted
    ? deleted === 'here'
      ? 'Deleted here'
      : `Deleted in ${store}`
    : here && there
      ? `Differs from ${store}`
      : here
        ? `Not in ${store}`
        : `Only in ${store}`;

  return (
    <li aria-label={name} className="card flex-col gap-1.5 p-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
        <span className="tag">{what}</span>
      </div>
      <span className="help">{project === undefined ? 'This machine' : `Project ${projectName(project)}`}</span>
      <div className="help flex flex-col font-mono">
        {fields.map((field) => (
          <span key={field}>
            {here && there
              ? `${field}: ${said(mine.get(field))} here, ${said(theirs.get(field))} in ${store}`
              : `${field}: ${said((here ? mine : theirs).get(field))}`}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {choicesFor(difference).map(([choice, label]) => (
          <button
            key={choice}
            type="button"
            className={label.startsWith('Delete') ? 'btn btn-danger' : 'btn'}
            disabled={busy}
            onClick={() => onChoose(difference, choice)}
          >
            {label}
          </button>
        ))}
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => onChoose(difference, 'keep')}>
          Keep different
        </button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => onChoose(difference, 'never')}>
          Never ask
        </button>
      </div>
    </li>
  );
}
