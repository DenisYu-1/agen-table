import {
  API_PATHS,
  safetyOf,
  type Connection,
  type ConnectionList,
  type PasswordOutcome,
  type ProjectConnections,
} from '@agentable/shared';
import { Copy, Lock, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { connectionPath, errorText, type FetchJson } from '../api.ts';
import { ProjectsNav } from '../components/ProjectsNav.tsx';
import { TierTag } from '../components/Safety.tsx';
import { Brand, SearchField, ThemeButton } from '../components/TopBar.tsx';
import { ENGINE_INFO } from '../engines.ts';
import { projectName, type PickPath } from '../paths.ts';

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
  pickFolder?: PickPath;
  onNew: (projects: ProjectConnections[]) => void;
  /** `project`: the one it is in, if it is not a Personal connection. */
  onEdit: (connection: Connection, project: string | undefined, projects: ProjectConnections[]) => void;
}

/** The design's home: the Projects, the Connections by where they are stored, and details still empty. */
export function HomePage(props: Props) {
  const { fetchJson, pickFolder, status, error, notice, onNotice, onToggleTheme, onSettings, onNew, onEdit } = props;
  const [list, setList] = useState<ConnectionList>();
  const projects = list?.projects ?? [];
  /** Why the Connections could not be read or changed. */
  const [problem, setProblem] = useState('');
  const [deleting, setDeleting] = useState<{ connection: Connection; project?: ProjectConnections }>();

  const read = useCallback(
    () =>
      fetchJson(API_PATHS.connections).then(
        (list) => setList(list as ConnectionList),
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

  const cards = (label: string, connections: Connection[], project?: ProjectConnections) => {
    // Under a heading of its group, a card's heading is one level below it.
    const Name = projects.length ? 'h3' : 'h2';
    return (
      <ul aria-label={label} className="cards">
        {connections.map((connection) => (
          <li key={connection.id} className="card flex-col gap-2 p-3" data-color={connection.color}>
            <div className="flex items-center gap-2">
              <Name className="h m-0 min-w-0 flex-1 truncate text-[17px]">{connection.name}</Name>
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
                  ['Edit', Pencil, () => onEdit(connection, project?.path, projects)],
                  [
                    'Duplicate',
                    Copy,
                    () => change(connectionPath(connection.id, project?.path, '/duplicate'), 'POST'),
                  ],
                  ['Delete', Trash2, () => setDeleting({ connection, project })],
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
        <aside aria-label="Groups" className="w-[236px] flex-none overflow-auto border-r border-divider">
          <ProjectsNav
            fetchJson={fetchJson}
            pickFolder={pickFolder}
            projects={projects}
            onChange={() => void read()}
            onProblem={setProblem}
          />
          {list?.projectsProblem && (
            <p role="alert" className="banner-danger m-2">
              {list.projectsProblem}
            </p>
          )}
        </aside>
        {/* In a small panel the page scrolls rather than squeeze the Connections away. */}
        <main className="flex min-h-0 min-w-[300px] flex-1 flex-col">
          <div className="flex flex-none items-end gap-3 px-6 pt-4.5 pb-3.5">
            <h1 className="h m-0 flex-1 text-[28px]">Connections</h1>
            <button type="button" className="btn btn-primary" onClick={() => onNew(projects)}>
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
              {list && !projects.length && !list.problem && !list.connections.length && (
                <p className="help m-0">No connections yet.</p>
              )}
              {list && (
                <div className="flex flex-col gap-5">
                  <Group title={projects.length ? 'This machine' : undefined} problem={list.problem}>
                    {!!list.connections.length && cards('Saved connections', list.connections)}
                  </Group>
                  {projects.map((project) => (
                    <Group
                      key={project.path}
                      title={projectName(project.path)}
                      path={project.path}
                      problem={project.problem}
                    >
                      {project.connections.length ? (
                        cards(`Connections in ${projectName(project.path)}`, project.connections, project)
                      ) : (
                        !project.problem && <p className="help m-0">No connections in this Project yet.</p>
                      )}
                    </Group>
                  ))}
                </div>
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
          connection={deleting.connection}
          file={deleting.project?.file}
          onCancel={() => setDeleting(undefined)}
          onDelete={() => {
            setDeleting(undefined);
            change(connectionPath(deleting.connection.id, deleting.project?.path), 'DELETE');
          }}
        />
      )}
    </div>
  );
}

/** The Connections stored in one place, and what is wrong with it. Without a title, the only place. */
function Group({
  title,
  path,
  problem,
  children,
}: {
  title?: string;
  path?: string;
  problem?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} className="flex flex-col gap-2 empty:hidden">
      {title && (
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 id={id} className="h m-0 text-[20px]">
            {title}
          </h2>
          {path && (
            <span className="help min-w-0 truncate font-mono" title={path}>
              {path}
            </span>
          )}
        </div>
      )}
      {problem && (
        <p role="alert" className="banner-danger m-0">
          {problem}
        </p>
      )}
      {children}
    </section>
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
  file,
  onCancel,
  onDelete,
}: {
  connection: Connection;
  /** The Project file it is in, which others share. */
  file?: string;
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
      <p className="mt-2 mb-4 wrap-anywhere">
        The connection is removed from {file ?? 'Agentable'}. The database itself is not touched.
      </p>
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
