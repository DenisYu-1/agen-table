import type { ImportCandidate, ImportRequest, ImportScan, PasswordOutcome } from '@agentable/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { ENGINE_INFO } from '../engines.ts';
import { projectName } from '../paths.ts';
import { TierTag } from './Safety.tsx';

interface Props {
  fetchJson: FetchJson;
  /** The API path that reviews and saves one kind of import: `GET` an `ImportScan`, `POST` an `ImportRequest`. */
  source: string;
  /** The opened Project whose files are read. */
  project: string;
  /** What was read, said before what was found. */
  about: string;
  onClose: () => void;
  onSaved: (outcome: PasswordOutcome) => void;
}

/** What was found in a Project's files. Nothing is saved until it is accepted here. */
export function ImportReview({ fetchJson, source, project, about, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [scan, setScan] = useState<ImportScan>();
  const [error, setError] = useState('');
  const [skipped, setSkipped] = useState(new Set<string>());
  const [inProject, setInProject] = useState(new Set<string>());
  const [saving, setSaving] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    fetchJson(`${source}?${new URLSearchParams({ project })}`).then(
      (found) => setScan(found as ImportScan),
      (reason) => setError(errorText(reason)),
    );
  }, [fetchJson, source, project]);

  const accepted = scan?.candidates.filter(({ key, added }) => !added && !skipped.has(key)) ?? [];
  const toggled = (set: Set<string>, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };
  const save = () => {
    setError('');
    setSaving(true);
    const body: ImportRequest = {
      project,
      accept: accepted.map(({ key }) => ({ key, inProject: inProject.has(key) })),
    };
    fetchJson(source, { method: 'POST', body }).then(
      (outcome) => onSaved(outcome as PasswordOutcome),
      (reason) => {
        setError(errorText(reason));
        setSaving(false);
      },
    );
  };
  const name = projectName(project);

  return (
    <dialog ref={dialog} className="dialog wide" aria-labelledby={title} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <h2 id={title} className="h m-0 text-[20px] wrap-anywhere">
          Import from {name}
        </h2>
        <p className="help m-0">{about} Nothing is saved until you add it.</p>
        {!scan && !error && <p className="help m-0">Reading…</p>}
        {scan?.problems.map((problem) => (
          <p key={problem} role="alert" className="banner-warn m-0">
            {problem}
          </p>
        ))}
        {scan && !scan.candidates.length && <p className="m-0">No connections were found.</p>}
        {!!scan?.candidates.length && (
          <ul aria-label="Found connections" className="m-0 flex list-none flex-col gap-2 p-0">
            {scan.candidates.map((candidate) => {
              const { key, connection, added } = candidate;
              return (
                <li key={key} className="card flex-col gap-1 p-2.5">
                  <div className="flex items-center gap-2">
                    <label className="check min-w-0 flex-1">
                      <input
                        type="checkbox"
                        checked={!added && !skipped.has(key)}
                        disabled={added}
                        onChange={(event) => setSkipped(toggled(skipped, key, !event.target.checked))}
                      />
                      <span className="min-w-0 truncate">{connection.name}</span>
                    </label>
                    {connection.tier && <TierTag tier={connection.tier} />}
                    {added && <span className="tag">already added</span>}
                  </div>
                  <Details {...candidate} />
                  {!added && (
                    <select
                      className="input"
                      aria-label={`Store ${connection.name} in`}
                      value={inProject.has(key) ? 'project' : 'machine'}
                      onChange={(event) => setInProject(toggled(inProject, key, event.target.value === 'project'))}
                    >
                      <option value="machine">This machine</option>
                      <option value="project">Project {name}</option>
                    </select>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!!scan?.skipped.length && (
          <div className="flex flex-col gap-1">
            <span className="cap">Skipped</span>
            <ul aria-label="Skipped" className="help m-0 list-none p-0 wrap-anywhere">
              {scan.skipped.map(({ source, reason }) => (
                <li key={`${source} ${reason}`}>
                  <span className="font-mono">{source}</span>: {reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && (
          <p role="alert" className="banner-danger m-0">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving || !accepted.length}>
            {accepted.length
              ? `Add ${accepted.length} connection${accepted.length === 1 ? '' : 's'}`
              : 'Add connections'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** All of where it goes, and what would be read from this machine to get there: the files are not trusted. */
function Details({ connection, source, hasPassword, note }: ImportCandidate) {
  const lines =
    connection.engine === 'sqlite'
      ? [connection.file]
      : [
          `${connection.user ? `${connection.user}@` : ''}${connection.host}:${connection.port}` +
            (connection.database ? `/${connection.database}` : ''),
          connection.sshHost &&
            `SSH tunnel: ${connection.sshUser ?? ''}@${connection.sshHost}:${connection.sshPort ?? 22}`,
          connection.sshKey && `SSH key: ${connection.sshKey}`,
          connection.tlsMode && `TLS: ${connection.tlsMode}`,
          connection.tlsCa && `CA certificate: ${connection.tlsCa}`,
          connection.tlsCert && `Client certificate: ${connection.tlsCert}`,
          connection.tlsKey && `Client key: ${connection.tlsKey}`,
        ];
  return (
    <div className="help flex flex-col wrap-anywhere">
      <span className="font-mono">
        {ENGINE_INFO[connection.engine].name} · {lines[0]}
      </span>
      {lines.slice(1).map((line) => line && <span key={line}>{line}</span>)}
      <span>From {source}.</span>
      {hasPassword && <span>Its password goes to the system keychain.</span>}
      {note && <span>{note}</span>}
    </div>
  );
}
