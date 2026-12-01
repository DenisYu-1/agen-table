import {
  API_PATHS,
  safetyOf,
  type Connection,
  type ConnectionList,
  type PasswordOutcome,
} from '@agentable/shared';
import { Copy, Lock, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { connectionPath, errorText, type FetchJson } from '../api.ts';
import { TierTag } from '../components/Safety.tsx';
import { Brand, SearchField, ThemeButton } from '../components/TopBar.tsx';
import { ENGINE_INFO } from '../engines.ts';

interface Props {
  fetchJson: FetchJson;
  /** The server's name and version, or why it did not answer. */
  status: string;
  error: string;
  /** What the last change left for the user to know. */
  notice?: string;
  onNotice: (notice?: string) => void;
  onToggleTheme: () => void;
  onSettings: () => void;
  onNew: () => void;
  onEdit: (connection: Connection) => void;
}

/** The design's home: groups and details still empty, the Connections between them. */
export function HomePage(props: Props) {
  const { fetchJson, status, error, notice, onNotice, onToggleTheme, onSettings, onNew, onEdit } = props;
  const [connections, setConnections] = useState<Connection[]>();
  /** Why the Connections could not be read or changed. */
  const [problem, setProblem] = useState('');
  const [deleting, setDeleting] = useState<Connection>();

  const read = useCallback(
    () =>
      fetchJson(API_PATHS.connections).then(
        (list) => setConnections((list as ConnectionList).connections),
        (reason) => setProblem(errorText(reason)),
      ),
    [fetchJson],
  );
  useEffect(() => void read(), [read]);

  const change = (path: string, method: string) => {
    setProblem('');
    onNotice(undefined);
    fetchJson(path, { method }).then(
      (outcome) => {
        onNotice((outcome as PasswordOutcome).passwordProblem);
        return read();
      },
      (reason) => {
        setProblem(errorText(reason));
        void read();
      },
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="topbar">
        <Brand />
        <span className="vr" />
        <nav aria-label="Primary" className="flex gap-0.5">
          <button type="button" className="navlink h-7! w-auto!" aria-current="page">
            Connections
          </button>
          <button type="button" className="navlink h-7! w-auto!" disabled title="Not built yet">
            Workbench
          </button>
        </nav>
        <div className="flex flex-1 justify-center">
          <div className="w-full max-w-[440px]">
            <SearchField label="Search connections" placeholder="Search connections, hosts, projects" kbd="⌘K" />
          </div>
        </div>
        <ThemeButton onClick={onToggleTheme} />
        <button type="button" className="ib" onClick={onSettings} aria-label="Settings" title="Settings">
          <Settings size={15} strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside aria-label="Groups" className="w-[236px] flex-none border-r border-divider" />
        {/* In a small panel the page scrolls rather than squeeze the Connections away. */}
        <main className="flex min-h-0 min-w-[300px] flex-1 flex-col">
          <div className="flex flex-none items-end gap-3 px-6 pt-4.5 pb-3.5">
            <h1 className="h m-0 flex-1 text-[28px]">Connections</h1>
            <button type="button" className="btn btn-primary" onClick={onNew}>
              <Plus size={14} strokeWidth={1.75} aria-hidden />
              New connection
            </button>
          </div>
          <div className="flex min-h-0 flex-1">
            <div className="min-w-0 flex-1 overflow-auto px-6 pb-6">
              {problem && (
                <p role="alert" className="banner-danger mt-0 mb-3">
                  {problem}
                </p>
              )}
              {/* An alert, which is announced as it appears; a status has to be there beforehand. */}
              {notice && (
                <p role="alert" className="banner-warn mt-0 mb-3">
                  {notice}
                </p>
              )}
              {connections?.length === 0 && <p className="help m-0">No connections yet.</p>}
              {!!connections?.length && (
                <ul aria-label="Saved connections" className="cards">
                  {connections.map((connection) => (
                    <li key={connection.id} className="card flex-col gap-2 p-3" data-color={connection.color}>
                      <div className="flex items-center gap-2">
                        <h2 className="h m-0 min-w-0 flex-1 truncate text-[17px]">{connection.name}</h2>
                        <TierTag tier={safetyOf(connection).tier} />
                      </div>
                      <span className="help truncate font-mono" title={address(connection)}>
                        {ENGINE_INFO[connection.engine].name} · {address(connection)}
                      </span>
                      <div className="flex items-center justify-end gap-0.5">
                        {safetyOf(connection).readOnly && (
                          <span className="help mr-auto flex items-center gap-1">
                            <Lock size={12} strokeWidth={1.5} aria-hidden />
                            Read-only
                          </span>
                        )}
                        {(
                          [
                            ['Edit', Pencil, () => onEdit(connection)],
                            ['Duplicate', Copy, () => change(`${connectionPath(connection.id)}/duplicate`, 'POST')],
                            ['Delete', Trash2, () => setDeleting(connection)],
                          ] as const
                        ).map(([action, Icon, onClick]) => (
                          <button
                            key={action}
                            type="button"
                            className="ib"
                            onClick={onClick}
                            aria-label={`${action} ${connection.name}`}
                            title={action}
                          >
                            <Icon size={14} strokeWidth={1.5} aria-hidden />
                          </button>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <aside aria-label="Connection details" className="w-[330px] flex-none border-l border-divider" />
          </div>
        </main>
      </div>

      <footer className="statusbar">
        {error && <span role="status">{error}</span>}
        <span className="flex-1" />
        <span className="font-mono">{status}</span>
      </footer>

      {deleting && (
        <ConfirmDelete
          connection={deleting}
          onCancel={() => setDeleting(undefined)}
          onDelete={() => {
            setDeleting(undefined);
            change(connectionPath(deleting.id), 'DELETE');
          }}
        />
      )}
    </div>
  );
}

/** Where the database is: `host:port/database`, or the file. */
const address = (connection: Connection) =>
  connection.engine === 'sqlite'
    ? connection.file
    : `${connection.host}:${connection.port}${connection.database ? `/${connection.database}` : ''}`;

/** A modal dialog of the browser's own: it holds the focus, and Esc cancels. */
function ConfirmDelete({
  connection,
  onCancel,
  onDelete,
}: {
  connection: Connection;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      ref={dialog}
      className="dialog"
      data-color={connection.color}
      aria-labelledby={title}
      onClose={onCancel}
    >
      <h2 id={title} className="h m-0 text-[20px] wrap-anywhere">
        Delete {connection.name}?
      </h2>
      <div className="mt-2">
        <TierTag tier={safetyOf(connection).tier} />
      </div>
      <p className="mt-2 mb-4">The connection is removed from Agentable. The database itself is not touched.</p>
      <div className="flex justify-end gap-2">
        {/* First, so it has the focus when the dialog opens. */}
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" onClick={onDelete}>
          Delete
        </button>
      </div>
    </dialog>
  );
}
