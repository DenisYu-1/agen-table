import { API_PATHS, type AppInfo, type Connection, type ProjectConnections, type Theme } from '@agentable/shared';
import { useEffect, useState } from 'react';
import { errorText, type FetchJson } from './api.ts';
import { ConnectionPage } from './pages/ConnectionPage.tsx';
import { HomePage } from './pages/HomePage.tsx';
import type { PickPath } from './paths.ts';
import { SshPromptDialog } from './components/SshPromptDialog.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { WorkbenchPage, type WorkbenchRequest } from './pages/WorkbenchPage.tsx';
import { useTheme } from './theme.ts';

export type AgentableProps = {
  /** The data access. It must stay the same function between renders: everything is read again when it changes. */
  fetchJson: FetchJson;
  /**
   * A native file picker, for the fields that take a path on the server's machine. Only a host that runs there
   * has one to give; left out, paths are typed.
   */
  pickFile?: PickPath;
  /** The same for a folder, to open a Project with. */
  pickFolder?: PickPath;
  /**
   * Told how many Consoles have a transaction open, whenever that changes. Unmounting the app rolls those
   * back, which it cannot stop: a host that can lose its page to something else asks first while this is above 0.
   */
  onTransactions?: (count: number) => void;
} & (
  | {
      /** Left out, the theme is the one saved in the data folder. */
      theme?: undefined;
      /** Told what the user picked. */
      onThemeChange?: (theme: Theme) => void;
    }
  | {
      /** The host's theme. Nothing is read from or saved to the data folder. */
      theme: Theme;
      /** The user picked another: it shows once the host passes it back as `theme`. */
      onThemeChange: (theme: Theme) => void;
    }
);

/** The whole app. It fills its parent, which therefore needs a height. */
export function Agentable({ fetchJson, pickFile, pickFolder, onTransactions, theme: hostTheme, onThemeChange }: AgentableProps) {
  const { theme, dark, choose, error } = useTheme(fetchJson, hostTheme, onThemeChange);
  // Not in the page URL: a host owns that.
  const [page, setPage] = useState<
    'home' | 'workbench' | 'settings' | { connection?: Connection; project?: string; projects: ProjectConnections[] }
  >('home');
  /** Where Settings and the connection form lead back to. */
  const [from, setFrom] = useState<'home' | 'workbench'>('home');
  /** There once the workbench was first opened. */
  const [workbench, setWorkbench] = useState<WorkbenchRequest>();
  const openWorkbench = (request: WorkbenchRequest) => {
    setWorkbench(request);
    setFrom('workbench');
    setPage('workbench');
  };
  const goHome = () => {
    setFrom('home');
    setPage('home');
  };
  /** What the user still has to know after leaving a page. */
  const [notice, setNotice] = useState<string>();
  const [status, setStatus] = useState('Connecting…');

  useEffect(() => {
    fetchJson(API_PATHS.info).then(
      (info) => setStatus(`${(info as AppInfo).name} ${(info as AppInfo).version}`),
      (reason) => setStatus(`The server did not answer: ${errorText(reason)}`),
    );
  }, [fetchJson]);

  const toggle = () => choose(dark ? 'light' : 'dark');

  return (
    <div className={`agentable${dark ? ' dark' : ''}`}>
      {theme &&
        (page === 'home' ? (
          <HomePage
            fetchJson={fetchJson}
            status={status}
            error={error}
            notice={notice}
            onNotice={setNotice}
            onToggleTheme={toggle}
            onSettings={() => setPage('settings')}
            onWorkbench={(on) => openWorkbench({ on })}
            pickFolder={pickFolder}
            onNew={(projects) => setPage({ projects })}
            onEdit={(connection, project, projects) => setPage({ connection, project, projects })}
          />
        ) : page === 'settings' ? (
          <SettingsPage
            theme={theme}
            error={error}
            onTheme={choose}
            onToggleTheme={toggle}
            back={from}
            onBack={() => setPage(from)}
          />
        ) : page === 'workbench' ? null : (
          <ConnectionPage
            fetchJson={fetchJson}
            pickFile={pickFile}
            connection={page.connection}
            project={page.project}
            projects={page.projects}
            onToggleTheme={toggle}
            onClose={() => setPage(from)}
            onSaved={(notice) => {
              setNotice(notice);
              // What there is to say is said on the home page.
              if (notice) goHome();
              else setPage(from);
            }}
          />
        ))}
      {theme && workbench && (
        <WorkbenchPage
          fetchJson={fetchJson}
          status={status}
          shown={page === 'workbench'}
          request={workbench}
          onHome={goHome}
          onSettings={() => setPage('settings')}
          onToggleTheme={toggle}
          onNew={(projects) => setPage({ projects })}
          onTransactions={onTransactions}
        />
      )}
      <SshPromptDialog fetchJson={fetchJson} />
    </div>
  );
}
