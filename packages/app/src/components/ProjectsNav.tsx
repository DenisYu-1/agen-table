import { API_PATHS, type ProjectConnections } from '@agentable/shared';
import { Download, Folder, FolderOpen, Monitor, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { projectName, type PickPath } from '../paths.ts';
import { FilterButton } from './FilterButton.tsx';
import { ImportReview } from './ImportReview.tsx';

interface Props {
  fetchJson: FetchJson;
  /** The host's native folder picker. Left out, the path is typed. */
  pickFolder?: PickPath;
  projects: ProjectConnections[];
  /** The one filtered by: a Project's path, or '' for this machine. */
  selected?: string;
  onSelect: (project: string) => void;
  /** How many Personal connections there are. */
  personal: number;
  /** A Project was opened or closed. */
  onChange: () => void;
  onProblem: (problem: string) => void;
}

/** The opened Projects, in the design's Groups aside. */
export function ProjectsNav({ fetchJson, pickFolder, projects, selected, onSelect, personal, onChange, onProblem }: Props) {
  const [typing, setTyping] = useState(false);
  /** The Project whose files are being reviewed for import. */
  const [importing, setImporting] = useState<string>();

  const open = (path: string) =>
    fetchJson(API_PATHS.projects, { method: 'POST', body: { path } }).then(onChange);
  const browse = () => {
    onProblem('');
    pickFolder!()
      .then((path) => (path === undefined ? undefined : open(path)))
      .catch((reason) => onProblem(`Not opened: ${errorText(reason)}`));
  };
  const close = (path: string) => {
    onProblem('');
    fetchJson(`${API_PATHS.projects}?${new URLSearchParams({ path })}`, { method: 'DELETE' }).then(
      onChange,
      (reason) => onProblem(errorText(reason)),
    );
  };

  return (
    <div className="flex flex-col gap-px">
      <div className="flex items-center gap-2 pl-2.5">
        <span className="cap flex-1">Projects</span>
        <button
          type="button"
          className="ib"
          onClick={pickFolder ? browse : () => setTyping(true)}
          aria-label="Open project folder…"
          title="Open project folder…"
        >
          <FolderOpen size={14} strokeWidth={1.5} aria-hidden />
        </button>
      </div>
      <ul aria-label="Projects" className="m-0 flex list-none flex-col p-0">
        {projects.map(({ path, connections }) => (
          <li key={path} className="flex items-center gap-1">
            <FilterButton
              label={projectName(path)}
              count={connections.length}
              title={path}
              pressed={selected === path}
              onClick={() => onSelect(path)}
              icon={<Folder size={14} strokeWidth={1.5} aria-hidden />}
            />
            <button
              type="button"
              className="ib"
              onClick={() => {
                onProblem('');
                setImporting(path);
              }}
              aria-label={`Import from ${projectName(path)}`}
              title="Import from .env and test configuration…"
            >
              <Download size={13} strokeWidth={1.5} aria-hidden />
            </button>
            <button
              type="button"
              className="ib"
              onClick={() => close(path)}
              aria-label={`Close project ${projectName(path)}`}
              title="Close project. Its files stay."
            >
              <X size={13} strokeWidth={1.5} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <FilterButton
        label="This machine"
        count={personal}
        title="Connections saved only on this machine"
        pressed={selected === ''}
        onClick={() => onSelect('')}
        icon={<Monitor size={14} strokeWidth={1.5} aria-hidden />}
      />
      {typing && <OpenProject open={open} onClose={() => setTyping(false)} />}
      {importing !== undefined && (
        <ImportReview
          fetchJson={fetchJson}
          source={API_PATHS.importEnv}
          project={importing}
          about="Read from .env and the test configuration."
          onClose={() => setImporting(undefined)}
          onSaved={({ passwordProblem }) => {
            setImporting(undefined);
            if (passwordProblem) onProblem(passwordProblem);
            onChange();
          }}
        />
      )}
    </div>
  );
}

/** Where there is no picker: the path of the folder, typed. */
function OpenProject({ open, onClose }: { open: (path: string) => Promise<unknown>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const id = useId();
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setError('');
          open(path).then(onClose, (reason) => setError(errorText(reason)));
        }}
      >
        <h2 id={`${id}-title`} className="h m-0 text-[20px]">
          Open project folder
        </h2>
        <label className="lbl" htmlFor={id}>
          Folder
        </label>
        <input
          id={id}
          className="input mono"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="~/code/shop"
          aria-describedby={`${id}-help`}
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        <span id={`${id}-help`} className="help">
          The full path of the folder on the machine Agentable runs on.
        </span>
        {error && (
          <p role="alert" className="banner-danger m-0">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Open
          </button>
        </div>
      </form>
    </dialog>
  );
}
