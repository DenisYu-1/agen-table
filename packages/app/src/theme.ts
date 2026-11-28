import { API_PATHS, type Settings, type Theme } from '@agentable/shared';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { errorText, type FetchJson } from './api.ts';

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)');

function watchSystem(onChange: () => void) {
  const query = systemDark();
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** The theme choice, the host's or else the saved one, and whether the shell is dark right now. */
export function useTheme(fetchJson: FetchJson, hostTheme?: Theme, onChange?: (theme: Theme) => void) {
  /** Undefined until the server answered, so a saved choice does not start as a flash of the other theme. */
  const [saved, setSaved] = useState<Theme>();
  const hosted = hostTheme !== undefined;
  const theme = hostTheme ?? saved;
  const [error, setError] = useState('');
  const system = useSyncExternalStore(
    watchSystem,
    () => systemDark().matches,
    () => false,
  );
  const saves = useRef(Promise.resolve());

  useEffect(() => {
    if (hosted) return;
    fetchJson(API_PATHS.settings).then(
      (settings) => setSaved((settings as Settings).theme),
      (reason) => {
        setSaved('system');
        setError(`Settings were not read: ${errorText(reason)}`);
      },
    );
  }, [fetchJson, hosted]);

  const choose = useCallback(
    (next: Theme) => {
      onChange?.(next);
      if (hosted) return;
      setSaved(next);
      // One after another, so the last choice is the one that stays.
      saves.current = saves.current.then(() =>
        fetchJson(API_PATHS.settings, { method: 'PUT', body: { theme: next } satisfies Settings }).then(
          () => setError(''),
          (reason) => setError(`Theme not saved: ${errorText(reason)}`),
        ),
      );
    },
    [fetchJson, hosted, onChange],
  );

  const dark = theme === 'dark' || ((theme ?? 'system') === 'system' && system);
  return { theme, dark, choose, error };
}
