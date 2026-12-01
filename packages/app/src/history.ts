/** The workbench's query history: what ran, newest first, and one entry with all of its statement. */
import { API_PATHS, type HistoryEntry, type HistoryList } from '@agentable/shared';
import { useCallback, useEffect, useState } from 'react';
import { errorText, type FetchJson } from './api.ts';

export const readHistoryEntry = (fetchJson: FetchJson, id: number) =>
  fetchJson(`${API_PATHS.history}?${new URLSearchParams({ id: String(id) })}`) as Promise<HistoryEntry>;

/** Read when it becomes `active`, when what is searched for changes, and again on `reload`. */
export function useHistory(fetchJson: FetchJson, active: boolean) {
  const [state, setState] = useState<{ list?: HistoryList; failure?: string }>({});
  const [search, setSearch] = useState('');
  const [times, setTimes] = useState(0);
  const reload = useCallback(() => setTimes((now) => now + 1), []);
  useEffect(() => {
    if (!active) return;
    let stale = false;
    fetchJson(`${API_PATHS.history}?${new URLSearchParams({ search })}`).then(
      (list) => !stale && setState({ list: list as HistoryList }),
      (error) => !stale && setState({ failure: errorText(error) }),
    );
    return () => {
      stale = true;
    };
  }, [fetchJson, active, search, times]);
  return { ...state, search, setSearch, reload };
}
