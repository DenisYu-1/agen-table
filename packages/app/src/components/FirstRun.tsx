import { API_PATHS, type Connection, type ProjectConnections } from '@agentable/shared';
import { Database, DatabaseZap, FolderOpen, Link2, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import type { PickPath } from '../paths.ts';
import { ImportReview } from './ImportReview.tsx';
import { IMPORT_PHPSTORM, OpenProject } from './ProjectsNav.tsx';

interface Props {
  fetchJson: FetchJson;
  /** The host's native folder picker. Left out, the path is typed. */
  pickFolder?: PickPath;
  projects: ProjectConnections[];
  /** To the New connection page, which starts at the paste field. */
  onPaste: () => void;
  /** The sample database's Connection, to be shown. */
  onSample: (connection: Connection) => void;
  /** A Project was opened or Connections were imported. */
  onChange: () => void;
  onProblem: (problem: string) => void;
}

/** The design's home page while there are no Connections: the ways to get the first one. */
export function FirstRun({ fetchJson, pickFolder, projects, onPaste, onSample, onChange, onProblem }: Props) {
  /** A folder's path is being typed, and what for. */
  const [typing, setTyping] = useState<'open' | 'import'>();
  /** The Project whose PhpStorm data sources are being reviewed. */
  const [importing, setImporting] = useState<string>();
  const [making, setMaking] = useState(false);

  const open = async (path: string, then: 'open' | 'import') => {
    const opened = (await fetchJson(API_PATHS.projects, { method: 'POST', body: { path } })) as { path: string };
    onChange();
    if (then === 'import') setImporting(opened.path);
  };
  const chooseFolder = (then: 'open' | 'import') => {
    onProblem('');
    if (!pickFolder) return setTyping(then);
    pickFolder()
      .then((path) => (path === undefined ? undefined : open(path, then)))
      .catch((reason) => onProblem(`Not opened: ${errorText(reason)}`));
  };
  const trySample = () => {
    onProblem('');
    setMaking(true);
    fetchJson(API_PATHS.sample, { method: 'POST' }).then(
      (connection) => onSample(connection as Connection),
      (reason) => {
        setMaking(false);
        onProblem(errorText(reason));
      },
    );
  };

  const ways: [string, string, LucideIcon, () => void][] = [
    [
      'Open a project folder',
      'Shows the connections the project holds. Its import button reads .env and the test configuration.',
      FolderOpen,
      () => chooseFolder('open'),
    ],
    ['Paste a connection URL', 'mysql://, postgres://, sqlite: and JDBC URLs fill in the form for you.', Link2, onPaste],
    [
      'Import from PhpStorm',
      'Reads the data sources of a project folder. Passwords stay where they are until you enter them.',
      DatabaseZap,
      // The only open Project is the one meant; otherwise the folder says which.
      () => (projects.length === 1 ? setImporting(projects[0]!.path) : chooseFolder('import')),
    ],
    ['Try the sample database', 'A small SQLite shop, made on this machine.', Database, trySample],
  ];

  return (
    <div className="flex max-w-[720px] flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="h m-0 text-[28px]">Connect your first database</h2>
        <p className="help m-0">Nothing is sent to a database until you test a connection.</p>
      </div>
      <ul aria-label="Ways to start" className="cards">
        {ways.map(([title, about, Icon, start]) => (
          <li key={title} className="flex">
            <button
              type="button"
              className="card card-hover w-full items-start gap-3 p-4"
              disabled={making}
              onClick={start}
            >
              <span className="abbr" aria-hidden>
                <Icon size={18} strokeWidth={1.5} />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="h text-[17px]">{title}</span>
                <span className="help">{about}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="help m-0">Engines: MySQL, MariaDB, PostgreSQL, SQLite.</p>
      {typing && <OpenProject open={(path) => open(path, typing)} onClose={() => setTyping(undefined)} />}
      {importing !== undefined && (
        <ImportReview
          fetchJson={fetchJson}
          source={IMPORT_PHPSTORM.source}
          project={importing}
          about={IMPORT_PHPSTORM.about}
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
