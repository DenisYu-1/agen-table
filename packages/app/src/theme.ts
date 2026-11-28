import { API_PATHS, type Settings, type Theme } from '@agentable/shared';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { errorText, type FetchJson } from './api.ts';

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)');

function watchSystem(onChange: () => void) {
  const query = systemDark();
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** The saved theme choice, and whether the shell is dark right now. */
export function useTheme(fetchJson: FetchJson) {
  /** Undefined until the server answered, so a saved choice does not start as a flash of the other theme. */
  const [theme, setTheme] = useState<Theme>();
  const [error, setError] = useState('');
  const system = useSyncExternalStore(watchSystem, () => systemDark().matches);
  const saves = useRef(Promise.resolve());

  useEffect(() => {
    fetchJson(API_PATHS.settings).then(
      (settings) => setTheme((settings as Settings).theme),
      (reason) => {
        setTheme('system');
        setError(`Settings were not read: ${errorText(reason)}`);
      },
    );
  }, [fetchJson]);

  const choose = useCallback(
    (next: Theme) => {
      setTheme(next);
      // One after another, so the last choice is the one that stays.
      saves.current = saves.current.then(() =>
        fetchJson(API_PATHS.settings, { method: 'PUT', body: { theme: next } satisfies Settings }).then(
          () => setError(''),
          (reason) => setError(`Theme not saved: ${errorText(reason)}`),
        ),
      );
    },
    [fetchJson],
  );

  const dark = theme === 'dark' || ((theme ?? 'system') === 'system' && system);
  return { theme, dark, choose, error };
}
