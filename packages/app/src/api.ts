import { API_PATHS, TOKEN_HEADER, type ConnectionRef, type HomeChange, type TestStep } from '@agentable/shared';

/**
 * Where one Connection is, or what is done to it: among the Personal ones, or in `project`. A file written by
 * hand may use any text as an id.
 */
export const connectionPath = (id: string, project?: string, action = '') =>
  `${API_PATHS.connections}/${encodeURIComponent(id)}${action}` +
  (project === undefined ? '' : `?${new URLSearchParams({ project })}`);

/** The explorer's path for one Connection, or what is asked about it. */
export const explorerPath = (path: string, { id, project }: ConnectionRef, more: Record<string, string> = {}) =>
  `${path}?${new URLSearchParams({ id, ...(project !== undefined && { project }), ...more })}`;

/** How the components reach the Embedding API. They take it as a prop, so whoever shows them decides how. */
export type FetchJson = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;

/** For a handler mounted under a path prefix, `base` is that prefix, such as `/agentable`. */
export function createFetchJson(token: string, base = ''): FetchJson {
  return async (path, { method = 'GET', body } = {}) => {
    const sent = body === undefined ? undefined : JSON.stringify(body);
    const res = await fetch(base + path, {
      method,
      headers: { [TOKEN_HEADER]: token, ...(sent !== undefined && { 'content-type': 'application/json' }) },
      body: sent,
      // What is saved or closed as the page is left must still arrive. A browser allows that for 64 KiB at most.
      keepalive: (method === 'PUT' || method === 'DELETE') && (sent?.length ?? 0) < 16_000,
    });
    if (!res.ok) {
      const { message } = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(message ?? `HTTP ${res.status}`);
    }
    return res.json();
  };
}

/** A saved Connection was tested, which makes it the most recent one. */
export function recordTest(fetchJson: FetchJson, connection: ConnectionRef, steps: TestStep[]) {
  const detail = steps.find(({ id, status }) => id === 'version' && status === 'ok')?.detail;
  const body: HomeChange = { connection, tested: true, serverVersion: detail?.match(/\d+(\.\d+)+/)?.[0] };
  // Nothing to tell the user: only the home page's order depends on it.
  return fetchJson(API_PATHS.home, { method: 'PUT', body }).catch(() => {});
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
