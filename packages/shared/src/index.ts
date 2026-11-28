/** The API contract between the server and the app. */

export const API_PATHS = {
  info: '/api/info',
  settings: '/api/settings',
} as const;

/** Every API request carries the launch token in this header. */
export const TOKEN_HEADER = 'x-agentable-token';

/** The browser receives the token once, as this query parameter of the page URL. */
export const TOKEN_QUERY_PARAM = 'token';

export interface AppInfo {
  name: string;
  version: string;
}

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** What `GET` and `PUT` on the settings path carry. */
export interface Settings {
  theme: Theme;
}

/** The Store of the Desktop app and `pnpm dev`, which share `~/.agentable/`. */
export const AGENTABLE_STORE = { id: 'agentable', label: 'Agentable', projectFolder: '.agentable' };
