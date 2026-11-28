import { API_PATHS, type AppInfo } from '@agentable/shared';
import { useEffect, useState } from 'react';
import { errorText, type FetchJson } from './api.ts';
import { HomePage } from './pages/HomePage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import './styles.css';
import { useTheme } from './theme.ts';

/** `fetchJson` must stay the same function between renders: everything is read again when it changes. */
export function App({ fetchJson }: { fetchJson: FetchJson }) {
  const { theme, dark, choose, error } = useTheme(fetchJson);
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
    <div className={`agentable h-full${dark ? ' dark' : ''}`}>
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
