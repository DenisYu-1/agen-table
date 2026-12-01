import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';

/**
 * Where one Connection is, or what is done to it: among the Personal ones, or in `project`. A file written by
 * hand may use any text as an id.
 */
export const connectionPath = (id: string, project?: string, action = '') =>
  `${API_PATHS.connections}/${encodeURIComponent(id)}${action}` +
  (project === undefined ? '' : `?${new URLSearchParams({ project })}`);

/** How the components reach the Embedding API. They take it as a prop, so whoever shows them decides how. */
export type FetchJson = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;

/** For a handler mounted under a path prefix, `base` is that prefix, such as `/agentable`. */
export function createFetchJson(token: string, base = ''): FetchJson {
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { [TOKEN_HEADER]: token, ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const { message } = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(message ?? `HTTP ${res.status}`);
    }
    return res.json();
  };
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
