import { TOKEN_HEADER } from '@agentable/shared';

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
