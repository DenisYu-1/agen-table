import { API_PATHS, type AppInfo, type Connection, type ProjectConnections, type Theme } from '@agentable/shared';
import { useEffect, useState } from 'react';
import { errorText, type FetchJson } from './api.ts';
import { ConnectionPage } from './pages/ConnectionPage.tsx';
import { HomePage } from './pages/HomePage.tsx';
import type { PickPath } from './paths.ts';
import { SettingsPage } from './pages/SettingsPage.tsx';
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
export function Agentable({ fetchJson, pickFile, pickFolder, theme: hostTheme, onThemeChange }: AgentableProps) {
  const { theme, dark, choose, error } = useTheme(fetchJson, hostTheme, onThemeChange);
  // Not in the page URL: a host owns that.
  const [page, setPage] = useState<
    'home' | 'settings' | { connection?: Connection; project?: string; projects: ProjectConnections[] }
  >('home');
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
            onBack={() => setPage('home')}
          />
        ) : (
          <ConnectionPage
            fetchJson={fetchJson}
            pickFile={pickFile}
            connection={page.connection}
            project={page.project}
            projects={page.projects}
            onToggleTheme={toggle}
            onClose={() => setPage('home')}
            onSaved={(notice) => {
              setNotice(notice);
              setPage('home');
            }}
          />
        ))}
    </div>
  );
}
