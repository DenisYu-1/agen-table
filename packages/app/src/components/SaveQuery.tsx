import { API_PATHS, type SavedQueryRef, type SaveQueryRequest, type SaveQueryResult } from '@agentable/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { projectName } from '../paths.ts';
import { Dialog } from './Dialog.tsx';

interface Props {
  fetchJson: FetchJson;
  /** What is to be saved, asked for when it is saved. */
  text: () => string;
  /** The opened Projects' paths. */
  projects: string[];
  /** The Saved query it was opened from, which is offered again. */
  from?: SavedQueryRef;
  /** The Project offered to one that was not saved before; left out, only for me. */
  project?: string;
  onSaved: () => void;
}

/** How long the design's toasts stay. */
const TOAST_MS = 2600;

/** The Console's "Save…": a name and a place, and a question before one is replaced. */
export function SaveQuery({ fetchJson, text, projects, from, project, onSaved }: Props) {
  /** What was saved last, or what it was opened from. */
  const [last, setLast] = useState(from);
  const [open, setOpen] = useState(false);
  const [savedTo, setSavedTo] = useState<string>();
  useEffect(() => {
    if (!savedTo) return;
    const timer = setTimeout(() => setSavedTo(undefined), TOAST_MS);
    return () => clearTimeout(timer);
  }, [savedTo]);

  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>
        Save…
      </button>
      {open && (
        <SaveDialog
          fetchJson={fetchJson}
          text={text}
          projects={projects}
          initial={last ?? { name: '', project }}
          onClose={() => setOpen(false)}
          onSaved={(query, file) => {
            setLast(query);
            setOpen(false);
            setSavedTo(file);
            onSaved();
          }}
        />
      )}
      {savedTo && (
        <p role="status" className="toast">
          Saved to {savedTo}
        </p>
      )}
    </>
  );
}

interface DialogProps {
  fetchJson: FetchJson;
  text: () => string;
  projects: string[];
  initial: SavedQueryRef;
  onClose: () => void;
  onSaved: (query: SavedQueryRef, file: string) => void;
}

function SaveDialog({ fetchJson, text, projects, initial, onClose, onSaved }: DialogProps) {
  const [name, setName] = useState(initial.name);
  // A Project that was closed since is not offered.
  const [place, setPlace] = useState(projects.includes(initial.project ?? '') ? initial.project! : '');
  const [exists, setExists] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [saving, setSaving] = useState(false);
  const id = useId();
  const names = projects.map(projectName);
  /** Two folders of one name are told apart by their whole paths. */
  const label = (path: string, at: number) =>
    names.indexOf(names[at]!) === names.lastIndexOf(names[at]!) ? names[at] : path;
  const asked = () => {
    setExists(false);
    setFailure(undefined);
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!name || saving) return;
    setSaving(true);
    asked();
    const query = { name, ...(place && { project: place }) };
    const body: SaveQueryRequest = { ...query, text: text(), overwrite: exists };
    fetchJson(API_PATHS.savedQueries, { method: 'POST', body }).then(
      (result) => {
        const { file, exists } = result as SaveQueryResult;
        if (!exists) return onSaved(query, file);
        setSaving(false);
        setExists(true);
      },
      (error) => {
        setSaving(false);
        setFailure(errorText(error));
      },
    );
  };

  return (
    <Dialog aria-labelledby={`${id}-title`} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={save}>
        <h2 id={`${id}-title`} className="h m-0 text-[20px]">
          Save query
        </h2>
        <label className="lbl" htmlFor={`${id}-name`}>
          Name
        </label>
        {/* The first thing in the dialog that takes the focus, so it has it on opening. */}
        <input
          id={`${id}-name`}
          className="input"
          autoComplete="off"
          spellCheck={false}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            asked();
          }}
        />
        <label className="lbl" htmlFor={`${id}-place`}>
          Save in
        </label>
        <select
          id={`${id}-place`}
          className="input"
          value={place}
          onChange={(event) => {
            setPlace(event.target.value);
            asked();
          }}
        >
          <option value="">Only for me</option>
          {projects.map((path, at) => (
            <option key={path} value={path}>
              {label(path, at)}
            </option>
          ))}
        </select>
        {exists && (
          <p role="alert" className="banner-warn m-0">
            A saved query “{name}” is already there.
          </p>
        )}
        {failure && (
          <p role="alert" className="banner-danger m-0">
            {failure}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!name || saving}>
            {exists ? 'Replace' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
