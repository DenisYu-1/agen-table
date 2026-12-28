import {
  API_PATHS,
  type AppInfo,
  type CrossCheck as Result,
  type CrossCheckChoice,
  type CrossCheckOutcome,
  type CrossCheckRequest,
  type CrossCheckSettings,
  type Difference,
  type FilesToAllow,
  type QueryDifference,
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
  /** Drawn as one line that shows only when there is something to say; compares without being asked. */
  notice?: boolean;
}

/** Either kind of difference, as far as a choice goes. */
type Chosen = Pick<Difference, 'key' | 'store'>;

/** Says how this Store differs from other installs' Stores, and takes a choice for each difference. */
export function CrossCheck({ fetchJson, connections, onChanged, notice = false }: Props) {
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
  /** The host may leave the comparing to when the user asks for it; then only that starts it. */
  const [launch, setLaunch] = useState<boolean>();
  const asked = useRef(false);
  useEffect(() => {
    fetchJson(API_PATHS.info).then(
      (info) => setLaunch((info as AppInfo).launchCrossCheck !== false),
      () => setLaunch(true),
    );
  }, [fetchJson]);
  useEffect(() => {
    if (connections && (notice || launch || (launch === false && asked.current))) void check();
  }, [check, connections, launch, notice]);

  const all = [...(result?.differences ?? []), ...(result?.queries ?? [])];
  const count = all.length;
  const stores = [...new Set(all.map(({ store }) => store))].join(', ');
  const said = count
    ? `${count} difference${count === 1 ? '' : 's'} with ${stores}`
    : taken.length
      ? `${taken.length} copied as you chose`
      : '';
  const review = () => {
    setError('');
    setOpen(true);
    asked.current = true;
    void check();
  };

  return (
    <>
      {notice ? (
        <div role="status" className={said ? 'flex flex-none items-center gap-2 px-3 py-1' : undefined}>
          {said && (
            <>
              <span className="help min-w-0 flex-1 truncate" title={said}>
                {said}
              </span>
              <button type="button" className="btn btn-ghost" onClick={review}>
                Review
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <span aria-live="polite" className="help">
            {said || (!!result?.notices.length && 'Not everything could be compared')}
          </span>
          <button type="button" className="btn" onClick={review}>
            Cross-check
          </button>
        </>
      )}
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

  const choose = (difference: Chosen, choice: CrossCheckChoice, allowFiles?: string) => {
    onError('');
    setBusy(true);
    setAsking(undefined);
    const body: CrossCheckRequest = { key: difference.key, choice, allowFiles };
    fetchJson(API_PATHS.crossCheck, { method: 'POST', body })
      .then((outcome) => {
        const { filesToAllow, passwordProblem } = outcome as CrossCheckOutcome;
        // Only a Connection names files.
        if (filesToAllow) return setAsking({ difference: difference as Difference, choice, filesToAllow });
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
              You are still asked about Saved queries, additions and deletions, and about what would loosen safety,
              send a password somewhere else or change key or certificate files.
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
        {result && !result.differences.length && !result.queries.length && <p className="m-0">No differences.</p>}
        {!!(result?.differences.length || result?.queries.length) && (
          <ul aria-label="Differences" className="m-0 flex list-none flex-col gap-2 p-0">
            {result.differences.map((difference) => (
              <Row key={difference.key} difference={difference} busy={busy} onChoose={choose} />
            ))}
            {result.queries.map((difference) => (
              <QueryRow key={difference.key} difference={difference} busy={busy} onChoose={choose} />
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

/** What each choice is called depends on which side has the item, and whether the other had it. */
function choicesFor({ here, there, deleted, store }: Difference | QueryDifference): [CrossCheckChoice, string][] {
  const copyHere: [CrossCheckChoice, string] = ['here', 'Copy here'];
  const copyThere: [CrossCheckChoice, string] = ['there', `Copy to ${store}`];
  if (here && there) return [copyHere, copyThere];
  if (there) return deleted ? [copyHere, ['there', `Delete in ${store}`]] : [copyHere];
  return deleted ? [['here', 'Delete here'], copyThere] : [copyThere];
}

interface RowProps<T> {
  difference: T;
  busy: boolean;
  onChoose: (difference: Chosen, choice: CrossCheckChoice) => void;
}

function whatOf({ store, here, there, deleted }: Difference | QueryDifference): string {
  if (deleted) return deleted === 'here' ? 'Deleted here' : `Deleted in ${store}`;
  if (here && there) return `Differs from ${store}`;
  return here ? `Not in ${store}` : `Only in ${store}`;
}

const placeOf = (project: string | undefined) =>
  project === undefined ? 'This machine' : `Project ${projectName(project)}`;

function Choices({ difference, busy, onChoose }: RowProps<Difference | QueryDifference>) {
  return (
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
  );
}

function Row({ difference, busy, onChoose }: RowProps<Difference>) {
  const { store, project, here, there } = difference;
  const mine = new Map<string, unknown>(Object.entries(here?.connection ?? {}));
  const theirs = new Map<string, unknown>(Object.entries(there?.connection ?? {}));
  const name = (here ?? there)!.connection.name;
  const fields = [...new Set([...mine.keys(), ...theirs.keys()])].filter(
    (field) => !(here && there) || mine.get(field) !== theirs.get(field),
  );
  const said = (value: unknown) => (value === undefined ? 'not set' : String(value));

  return (
    <li aria-label={name} className="card flex-col gap-1.5 p-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
        <span className="tag">{whatOf(difference)}</span>
      </div>
      <span className="help">{placeOf(project)}</span>
      <div className="help flex flex-col font-mono">
        {fields.map((field) => (
          <span key={field}>
            {here && there
              ? `${field}: ${said(mine.get(field))} here, ${said(theirs.get(field))} in ${store}`
              : `${field}: ${said((here ? mine : theirs).get(field))}`}
          </span>
        ))}
      </div>
      <Choices difference={difference} busy={busy} onChoose={onChoose} />
    </li>
  );
}

/** A Saved query, with all of its text: what is chosen writes over it or removes it. */
function QueryRow({ difference, busy, onChoose }: RowProps<QueryDifference>) {
  const { store, project, name, here, there } = difference;
  const sides = [
    { label: 'Here', query: here },
    { label: `In ${store}`, query: there },
  ];

  return (
    <li aria-label={name} className="card flex-col gap-1.5 p-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
        <span className="tag">{whatOf(difference)}</span>
      </div>
      <span className="help">Saved query · {placeOf(project)}</span>
      {sides.map(
        ({ label, query }) =>
          query && (
            <figure key={label} className="m-0 flex flex-col">
              <figcaption className="help">{label}</figcaption>
              <pre tabIndex={0} className="help m-0 max-h-32 overflow-auto font-mono whitespace-pre-wrap">
                {query.text}
              </pre>
            </figure>
          ),
      )}
      <Choices difference={difference} busy={busy} onChoose={onChoose} />
    </li>
  );
}
