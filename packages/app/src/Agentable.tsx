import { API_PATHS, type AppInfo, type Theme } from '@agentable/shared';
import { useEffect, useState } from 'react';
import { errorText, type FetchJson } from './api.ts';
import { HomePage } from './pages/HomePage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { useTheme } from './theme.ts';

export type AgentableProps = {
  /** The data access. It must stay the same function between renders: everything is read again when it changes. */
  fetchJson: FetchJson;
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
export function Agentable({ fetchJson, theme: hostTheme, onThemeChange }: AgentableProps) {
  const { theme, dark, choose, error } = useTheme(fetchJson, hostTheme, onThemeChange);
  // Not in the page URL: a host owns that.
  const [page, setPage] = useState<'home' | 'settings'>('home');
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
          <HomePage status={status} error={error} onToggleTheme={toggle} onSettings={() => setPage('settings')} />
        ) : (
          <SettingsPage
            theme={theme}
            error={error}
            onTheme={choose}
            onToggleTheme={toggle}
            onBack={() => setPage('home')}
          />
        ))}
    </div>
  );
}
