import { TOKEN_QUERY_PARAM } from '@agentable/shared';

const STORAGE_KEY = 'agentable-token';

/** Takes the token out of the page URL, keeping it for reloads of this tab. */
export function takeToken(): string {
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get(TOKEN_QUERY_PARAM);
  if (!fromUrl) return sessionStorage.getItem(STORAGE_KEY) ?? '';
  sessionStorage.setItem(STORAGE_KEY, fromUrl);
  url.searchParams.delete(TOKEN_QUERY_PARAM);
  window.history.replaceState(null, '', url);
  return fromUrl;
}
