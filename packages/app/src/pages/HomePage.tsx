import {
  API_PATHS,
  LAYOUTS,
  safetyOf,
  TIER_DEFAULTS,
  TIERS,
  type Connection,
  type ConnectionList as Connections,
  type ConnectionRef,
  type HomeChange,
  type HomeState,
  type Layout,
  type PasswordOutcome,
  type ProjectConnections,
} from '@agentable/shared';
import { Clock, Database, KeyRound, Pin, Plus, Settings } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { connectionPath, errorText, type FetchJson } from '../api.ts';
import { ConnectionDetails } from '../components/ConnectionDetails.tsx';
import { ConnectionList, type ItemActions } from '../components/ConnectionList.tsx';
import { CrossCheck } from '../components/CrossCheck.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { FilterButton } from '../components/FilterButton.tsx';
import { FirstRun } from '../components/FirstRun.tsx';
import { ProjectsNav } from '../components/ProjectsNav.tsx';
import { TIER_NAMES, TierTag } from '../components/Safety.tsx';
import { Brand, SearchField, ThemeButton } from '../components/TopBar.tsx';
import { keyOf, type Filter, type Item } from '../home.ts';
import { projectName, type PickPath } from '../paths.ts';
import { MAC } from '../platform.ts';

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
  /** Opens the workbench, on that Connection if there is one. */
  onWorkbench: (on?: ConnectionRef) => void;
  pickFolder?: PickPath;
  onNew: (projects: ProjectConnections[]) => void;
  /** `project`: the one it is in, if it is not a Personal connection. */
  onEdit: (connection: Connection, project: string | undefined, projects: ProjectConnections[]) => void;
}

const VIEWS = [
  ['all', 'All connections', Database],
  ['recent', 'Recent', Clock],
  ['pinned', 'Pinned', Pin],
] as const;
const VIEW_TITLES = { all: 'All connections', recent: 'Recent', pinned: 'Pinned' };
const EVERYTHING: Filter = { view: 'all' };
const SEARCH_KEY = MAC ? '⌘K' : 'Ctrl K';

/** The Connections of one place, or of a view that goes across places, and what is wrong there. */
interface Section {
  key: string;
  label: string;
  title?: string;
  path?: string;
  problem?: string;
  items: Item[];
  /** Said when it is a Project with none. */
  empty?: string;
}

/** The design's home: the filters, the Connections by where they are stored, and the selected one's details. */
export function HomePage(props: Props) {
  const { fetchJson, pickFolder, status, error, notice, onNotice, onToggleTheme, onSettings, onWorkbench, onNew, onEdit } = props;
  const [list, setList] = useState<Connections>();
  /** What this install remembers of the home page. */
  const [home, setHome] = useState<HomeState>();
  const projects = list?.projects ?? [];
  /** Why the Connections could not be read or changed. */
  const [problem, setProblem] = useState('');
  const [deleting, setDeleting] = useState<Item>();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Filter>(EVERYTHING);
  const [picked, setPicked] = useState<string>();
  const search = useRef<HTMLInputElement>(null);

  const read = useCallback(
    () =>
      Promise.all([
        fetchJson(API_PATHS.connections),
        // The Connections show even if what was chosen about them cannot be read.
        fetchJson(API_PATHS.home).catch((reason) => void setProblem(errorText(reason))),
      ]).then(
        ([list, home]) => {
          setList(list as Connections);
          setHome(home as HomeState | undefined);
        },
        (reason) => setProblem(errorText(reason)),
      ),
    [fetchJson],
  );
  useEffect(() => void read(), [read]);

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      // In a host's page, keys pressed outside of Agentable stay the host's.
      const root = search.current?.closest('.agentable');
      if (event.target !== document.body && !root?.contains(event.target as Node)) return;
      event.preventDefault();
      search.current?.focus();
      search.current?.select();
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  const change = (path: string, method: string, body?: HomeChange) => {
    setProblem('');
    onNotice(undefined);
    fetchJson(path, { method, body }).then(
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

  const entries = new Map(home?.connections.map((entry) => [keyOf(entry.id, entry.project), entry]));
  const itemsOf = (connections: Connection[], project?: ProjectConnections): Item[] =>
    connections.map((connection) => {
      const key = keyOf(connection.id, project?.path);
      return { key, connection, project, entry: entries.get(key) };
    });
  const personal = itemsOf(list?.connections ?? []);
  const all = [...personal, ...projects.flatMap((project) => itemsOf(project.connections, project))];

  // A Project that was closed is no longer there to filter by.
  const filter =
    'project' in chosen && chosen.project && !projects.some(({ path }) => path === chosen.project)
      ? EVERYTHING
      : chosen;
  const view = 'view' in filter ? filter.view : undefined;
  const wanted = query.trim().toLowerCase();
  const matches = ({ connection, project, entry }: Item) => {
    if (view === 'pinned' && !entry?.pinned) return false;
    if (view === 'recent' && !entry?.testedAt) return false;
    if ('tier' in filter && safetyOf(connection).tier !== filter.tier) return false;
    if ('project' in filter && (project?.path ?? '') !== filter.project) return false;
    // SQLite has no host: its file is where it is.
    const where = connection.engine === 'sqlite' ? connection.file : connection.host;
    return [connection.name, where, project ? projectName(project.path) : ''].some((text) =>
      text.toLowerCase().includes(wanted),
    );
  };
  const shown = all.filter(matches);
  if (view === 'recent') shown.sort((a, b) => b.entry!.testedAt!.localeCompare(a.entry!.testedAt!));
  const selected = shown.find(({ key }) => key === picked) ?? shown[0];

  /** The title already names the one place a Project filter shows. */
  const headings = projects.length > 0 && !('project' in filter);
  const places: Section[] = [
    {
      key: '',
      label: 'Saved connections',
      title: headings ? 'This machine' : undefined,
      problem: list?.problem,
      items: shown.filter((item) => !item.project),
    },
    ...projects.map((project) => ({
      key: project.path,
      label: `Connections in ${projectName(project.path)}`,
      title: headings ? projectName(project.path) : undefined,
      path: headings ? project.path : undefined,
      problem: project.problem,
      items: shown.filter((item) => item.project === project),
      empty:
        !project.problem && !project.connections.length && !wanted && (view === 'all' || 'project' in filter)
          ? 'No connections in this Project yet.'
          : undefined,
    })),
  ].filter((place) => !('project' in filter) || place.key === filter.project);
  // The latest first, wherever they are stored; what is wrong with a place is still said.
  const sections: Section[] =
    view === 'recent'
      ? [
          { key: 'recent', label: 'Recent connections', items: shown },
          ...places.map((place) => ({ ...place, key: `place ${place.key}`, items: [] })),
        ]
      : places;

  const firstRun = !!list && !list.problem && !all.length && view === 'all';
  const nothing = () => {
    if (!list || shown.length || list.problem || firstRun) return;
    if (wanted) return `No connections match “${query.trim()}”.`;
    if (view === 'pinned') return 'No pinned connections.';
    if (view === 'recent') return 'No connections tested yet.';
    if ('tier' in filter) return `No ${TIER_NAMES[filter.tier]} connections.`;
  };
  const empty = nothing();

  let title = 'This machine';
  let subtitle = `${shown.length} of ${all.length} connections`;
  if ('tier' in filter) title = TIER_NAMES[filter.tier];
  else if ('view' in filter) title = VIEW_TITLES[filter.view];
  else {
    const opened = projects.find(({ path }) => path === filter.project);
    subtitle = 'Connections saved only on this machine';
    if (opened) {
      title = projectName(opened.path);
      subtitle = `${opened.path} · ${opened.connections.length} connections`;
      if (home) subtitle += ` from ${home.projectFile}`;
    }
  }

  const edit = ({ connection, project }: Item) => onEdit(connection, project?.path, projects);
  const refOf = ({ connection, project }: Item) => ({ id: connection.id, project: project?.path });
  const actions: ItemActions = {
    onSelect: ({ key }) => setPicked(key),
    onPin: ({ connection, project, entry }) =>
      change(API_PATHS.home, 'PUT', {
        connection: { id: connection.id, project: project?.path },
        pinned: !entry?.pinned,
      }),
    onEdit: edit,
    onDuplicate: ({ connection, project }) =>
      change(connectionPath(connection.id, project?.path, '/duplicate'), 'POST'),
    onDelete: setDeleting,
  };
  const layout = home?.layout ?? 'cards';
  const chooseLayout = (layout: Layout) => {
    setHome((current) => current && { ...current, layout });
    change(API_PATHS.home, 'PUT', { layout });
  };
  const count = (test: (item: Item) => unknown) => all.filter(test).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="topbar">
        <Brand />
        <span className="vr" />
        <nav aria-label="Primary" className="flex gap-0.5">
          <button type="button" className="navlink h-7! w-auto!" aria-current="page">
            Connections
          </button>
          <button
            type="button"
            className="navlink h-7! w-auto!"
            onClick={() => onWorkbench(selected && refOf(selected))}
          >
            Workbench
          </button>
        </nav>
        <div className="flex flex-1 justify-center">
          <div className="w-full max-w-[440px]">
            <SearchField
              label="Search connections"
              placeholder="Search connections, hosts, projects"
              kbd={SEARCH_KEY}
              inputRef={search}
              value={query}
              onChange={setQuery}
            />
          </div>
        </div>
        <ThemeButton onClick={onToggleTheme} />
        <button type="button" className="ib" onClick={onSettings} aria-label="Settings" title="Settings">
          <Settings size={15} strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside aria-label="Groups" className="flex w-[236px] flex-none flex-col border-r border-divider">
          <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-auto px-2 py-2.5">
            <div className="flex flex-col gap-px">
              {VIEWS.map(([id, label, Icon]) => (
                <FilterButton
                  key={id}
                  label={label}
                  count={count(({ entry }) => id === 'all' || (id === 'recent' ? entry?.testedAt : entry?.pinned))}
                  icon={<Icon size={14} strokeWidth={1.5} aria-hidden />}
                  pressed={view === id}
                  onClick={() => setChosen({ view: id })}
                />
              ))}
            </div>
            <ProjectsNav
              fetchJson={fetchJson}
              pickFolder={pickFolder}
              projects={projects}
              selected={'project' in filter ? filter.project : undefined}
              onSelect={(project) => setChosen({ project })}
              personal={personal.length}
              onChange={() => void read()}
              onProblem={setProblem}
            />
            {list?.projectsProblem && (
              <p role="alert" className="banner-danger m-0">
                {list.projectsProblem}
              </p>
            )}
            <div role="group" aria-label="Tier" className="flex flex-col gap-px">
              <span className="cap px-2.5 pb-1" aria-hidden>
                Tier
              </span>
              {TIERS.map((tier) => {
                const pressed = 'tier' in filter && filter.tier === tier;
                return (
                  <FilterButton
                    key={tier}
                    label={TIER_NAMES[tier]}
                    count={count(({ connection }) => safetyOf(connection).tier === tier)}
                    icon={<span className="sq" data-color={TIER_DEFAULTS[tier].color} aria-hidden />}
                    pressed={pressed}
                    onClick={() => setChosen(pressed ? EVERYTHING : { tier })}
                  />
                );
              })}
            </div>
          </div>
          <p className="help m-0 flex flex-none gap-1.5 border-t border-divider p-2.5 wrap-anywhere">
            <KeyRound size={13} strokeWidth={1.5} aria-hidden />
            <span className="min-w-0 flex-1">
              Passwords live in the system keychain.
              {home && ` Project connections are read from ${home.projectFile}.`}
            </span>
          </p>
        </aside>
        {/* In a small panel the page scrolls rather than squeeze the Connections away. */}
        <main className={`flex min-h-0 flex-1 flex-col ${selected ? 'min-w-[620px]' : 'min-w-[300px]'}`}>
          <div className="flex flex-none flex-wrap items-end gap-3.5 px-6 pt-4.5 pb-3.5">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <h1 className="h m-0 truncate text-[28px]">{title}</h1>
              <span className="help truncate font-mono" title={subtitle}>
                {list && subtitle}
              </span>
            </div>
            <CrossCheck fetchJson={fetchJson} connections={list} onChanged={() => void read()} />
            <div role="group" aria-label="Layout" className="seg">
              {LAYOUTS.map((option) => (
                <button key={option} type="button" aria-pressed={layout === option} onClick={() => chooseLayout(option)}>
                  {option === 'cards' ? 'Cards' : 'List'}
                </button>
              ))}
            </div>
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
              {list && (
                <div className="flex flex-col gap-5">
                  {sections
                    .filter(({ items, problem, empty }) => items.length || problem || empty)
                    .map((section) => (
                      <Group key={section.key} title={section.title} path={section.path} problem={section.problem}>
                        {!!section.items.length && (
                          <ConnectionList
                            label={section.label}
                            items={section.items}
                            layout={layout}
                            selected={selected?.key}
                            // Under a heading of its group, a card's heading is one level below it.
                            heading={section.title ? 'h3' : 'h2'}
                            {...actions}
                          />
                        )}
                        {section.empty && <p className="help m-0">{section.empty}</p>}
                      </Group>
                    ))}
                  {firstRun && (
                    <FirstRun
                      fetchJson={fetchJson}
                      pickFolder={pickFolder}
                      projects={projects}
                      onPaste={() => onNew(projects)}
                      onSample={(connection) => onEdit(connection, undefined, projects)}
                      onChange={() => void read()}
                      onProblem={setProblem}
                    />
                  )}
                </div>
              )}
              {empty && (
                <p className="help m-0">
                  {empty}{' '}
                  {wanted && !!all.length && (
                    <button type="button" className="btn btn-ghost" onClick={() => setQuery('')}>
                      Clear search
                    </button>
                  )}
                </p>
              )}
            </div>
            {selected && (
              <ConnectionDetails
                item={selected}
                personalFile={home?.personalFile ?? 'Agentable'}
                onEdit={() => edit(selected)}
                onOpen={() => onWorkbench(refOf(selected))}
              />
            )}
          </div>
        </main>
      </div>

      <footer className="statusbar">
        {list && <span>{all.length} connections</span>}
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
          <h2 id={id} className="h m-0 max-w-[60%] flex-none truncate text-[20px]">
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
  const title = useId();
  return (
    <Dialog data-color={connection.color} aria-labelledby={title} onClose={onCancel}>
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
    </Dialog>
  );
}
