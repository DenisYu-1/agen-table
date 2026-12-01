/** The workbench's Saved queries: those there are, and one of them with its text. */
import { API_PATHS, type SavedQuery, type SavedQueryList, type SavedQueryRef } from '@agentable/shared';
import { useCallback, useEffect, useState } from 'react';
import { errorText, type FetchJson } from './api.ts';

export const savedQueryPath = ({ name, project }: SavedQueryRef) =>
  `${API_PATHS.savedQueries}?${new URLSearchParams({ name, ...(project !== undefined && { project }) })}`;

export const readSavedQuery = (fetchJson: FetchJson, query: SavedQueryRef) =>
  fetchJson(savedQueryPath(query)) as Promise<SavedQuery>;

/** Read when it becomes `active`, and again on `reload`: the files may change under it, as with a pull. */
export function useSavedQueries(fetchJson: FetchJson, active: boolean) {
  const [state, setState] = useState<{ list?: SavedQueryList; failure?: string }>({});
  const [times, setTimes] = useState(0);
  const reload = useCallback(() => setTimes((now) => now + 1), []);
  useEffect(() => {
    if (!active) return;
    let stale = false;
    fetchJson(API_PATHS.savedQueries).then(
      (list) => !stale && setState({ list: list as SavedQueryList }),
      (error) => !stale && setState({ failure: errorText(error) }),
    );
    return () => {
      stale = true;
    };
  }, [fetchJson, active, times]);
  return { ...state, reload };
}
