/** The API contract between the server and the app. */

export const API_PATHS = {
  info: '/api/info',
  settings: '/api/settings',
  /**
   * `GET` and `POST`; one Connection is at `<this>/<id>`, copied by `POST <this>/<id>/duplicate`. The id is
   * looked for in the Personal connections, or with `?project=<path>` in that Project's.
   */
  connections: '/api/connections',
  /** `POST` an `OpenProjectRequest`; `DELETE <this>?path=<path>` forgets one, leaving its folder as it is. */
  projects: '/api/projects',
  /**
   * `GET <this>?project=<path>` answers an `ImportScan` of that Project's `.env` and test configuration, and
   * saves nothing; `POST` an `ImportRequest` saves what was accepted and answers a `PasswordOutcome`.
   */
  importEnv: '/api/import/env',
  /** `POST` a `TestConnectionRequest`. */
  testConnection: '/api/test-connection',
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

/** The Engines reached over the network. SQLite, the other one, is a file. */
export const SERVER_ENGINES = ['mysql', 'mariadb', 'postgresql'] as const;
export const ENGINES = [...SERVER_ENGINES, 'sqlite'] as const;
export type Engine = (typeof ENGINES)[number];

/**
 * How a server Connection uses TLS. `prefer` falls back to no encryption when the server offers none;
 * the modes after it never do. Only the `verify` ones check the server's certificate.
 */
export const TLS_MODES = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;
export type TlsMode = (typeof TLS_MODES)[number];

export interface TlsSettings {
  /** Left out, it is the Tier's: see `TIER_DEFAULTS`. */
  tlsMode?: TlsMode;
  /** Absolute paths of PEM files on the server's machine; the files stay where they are. */
  tlsCa?: string;
  tlsCert?: string;
  tlsKey?: string;
}

/** How dangerous a Connection is, from the least to the most. */
export const TIERS = ['local', 'test', 'staging', 'production'] as const;
export type Tier = (typeof TIERS)[number];

/** The colors a Connection may be given; without one, it has none. */
export const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'violet'] as const;
export type Color = (typeof COLORS)[number];

/** When a person must confirm their own write, from the weakest to the strongest. */
export const CONFIRM_WRITES = ['never', 'outside-transactions', 'always'] as const;
export type ConfirmWrites = (typeof CONFIRM_WRITES)[number];

export interface SafetySettings {
  /** Left out, it is `local`. This and the next two follow `TIER_DEFAULTS` when left out. */
  tier?: Tier;
  color?: Color;
  readOnly?: boolean;
  confirmWrites?: ConfirmWrites;
}

/** What each Tier starts with: the one place that says so. */
export const TIER_DEFAULTS: Record<Tier, { color: Color; readOnly: boolean; confirmWrites: ConfirmWrites; tlsMode: TlsMode }> = {
  local: { color: 'green', readOnly: false, confirmWrites: 'never', tlsMode: 'prefer' },
  test: { color: 'blue', readOnly: false, confirmWrites: 'never', tlsMode: 'prefer' },
  staging: { color: 'orange', readOnly: false, confirmWrites: 'always', tlsMode: 'verify-full' },
  production: { color: 'red', readOnly: true, confirmWrites: 'always', tlsMode: 'verify-full' },
};

/** How safe a Connection is in effect: what it says, and its Tier's default for what it leaves out. */
export function safetyOf({ tier = 'local', readOnly, confirmWrites, tlsMode }: SafetySettings & TlsSettings) {
  const defaults = TIER_DEFAULTS[tier];
  return {
    tier,
    readOnly: readOnly ?? defaults.readOnly,
    confirmWrites: confirmWrites ?? defaults.confirmWrites,
    tlsMode: tlsMode ?? defaults.tlsMode,
  };
}

/** What the user decides about a Connection. It never carries a password. */
export type ConnectionInput = SafetySettings & { name: string } & (
  | (TlsSettings & {
      engine: (typeof SERVER_ENGINES)[number];
      host: string;
      port: number;
      user?: string;
      database?: string;
      /** The password is asked for on each connect, and never stored. */
      askPassword?: true;
    })
  | { engine: 'sqlite'; file: string }
);

/**
 * A saved Connection, as it is in `connections.json`: `{ "version": 1, "connections": [...] }`. A Project's
 * file has the same schema. What a file holds beyond these fields is kept.
 */
export type Connection = ConnectionInput & {
  /** Stable and random. */
  id: string;
  /** When it was last changed, as an ISO 8601 time. */
  updatedAt: string;
};

/**
 * What `POST` and `PUT` carry. The password goes to the keychain, bound to the host and port beside it, and
 * is never answered back. Left out or empty, what is saved stays.
 */
export type SaveConnectionRequest = ConnectionInput & {
  password?: string;
  /**
   * The opened Project to store it in; left out, it is a Personal connection. A `PUT` naming another place
   * than the one it is in moves it there.
   */
  project?: string;
};

/** What a change to the Connections says about their passwords. */
export interface PasswordOutcome {
  /** Why the keychain was not changed, to be shown to the user. The Connection itself was. */
  passwordProblem?: string;
}

/** What `POST`, `PUT` and duplicate answer; `DELETE` answers a `PasswordOutcome`. */
export type SavedConnection = Connection & PasswordOutcome;

/**
 * An opened Project and its Project connections. Paths inside it, which its file holds relative to the
 * Project (or to the home folder as `~/…`), are given here as paths on this machine.
 */
export interface ProjectConnections {
  /** The Project's folder. */
  path: string;
  /** Where its connections are saved, whether or not the file is there yet. */
  file: string;
  connections: Connection[];
  /** Why they cannot be shown: the folder is not there, or the file is broken. */
  problem?: string;
}

/** What `GET` on the connections path answers. */
export interface ConnectionList {
  /** The Personal connections. */
  connections: Connection[];
  /** Why the Personal connections cannot be shown. */
  problem?: string;
  /** In the order they were opened. */
  projects: ProjectConnections[];
  /** Why the opened Projects cannot be told. */
  projectsProblem?: string;
}

export interface OpenProjectRequest {
  /** A full path on the server's machine; `~/` stands for the home folder. */
  path: string;
}

/** A Connection found in a Project's files, offered for review. It never carries a password. */
export interface ImportCandidate {
  /** Names it in an `ImportRequest`. Another one once the files describe it differently. */
  key: string;
  /** The files that say so. */
  source: string;
  /** Paths in it are paths on the server's machine. */
  connection: ConnectionInput;
  /** The files hold its password, which goes to the keychain if it is accepted. */
  hasPassword?: true;
  /** A Personal connection, or one of the Project's, already goes there. */
  added?: true;
  /** What was found but is not taken over. */
  note?: string;
}

/** What the files describe but cannot be a Connection, and why. */
export interface ImportSkipped {
  source: string;
  reason: string;
}

export interface ImportScan {
  candidates: ImportCandidate[];
  skipped: ImportSkipped[];
  /** Files that could not be read. */
  problems: string[];
}

export interface ImportRequest {
  /** The opened Project whose files were reviewed. */
  project: string;
  /** What is to be saved: in the Project, or else only on this machine. The rest is skipped. */
  accept: { key: string; inProject: boolean }[];
}

/** What Test connection is asked to try. The name does not matter to it. */
export interface TestConnectionRequest {
  connection: ConnectionInput;
  /** Typed for this test only: it is not stored. Left out, the saved one is used, if it may be. */
  password?: string;
  /** The saved Connection being tried, whose password may be used. */
  id?: string;
  /**
   * The typed password answers a `passwordNeeded`: if it signs in and none is kept for `id`, it is kept in
   * the keychain.
   */
  keep?: boolean;
}

/** `open` is SQLite's, whose file has nothing to resolve, reach or sign in to. */
export type TestStepId = 'resolve' | 'reach' | 'signIn' | 'open' | 'version';

export interface TestStep {
  id: TestStepId;
  /** `skipped`: an earlier step failed, so this one did not run. */
  status: 'ok' | 'failed' | 'skipped';
  /** What was found, or why it failed. For `signIn`, the TLS version, or that there is no encryption. */
  detail?: string;
}

/** The steps that apply to the Engine, in the order they run. */
export interface TestConnectionResult {
  steps: TestStep[];
  /** Nothing was tried: the user has to type the password, and this says why. */
  passwordNeeded?: string;
  /** Why a password that was to be kept was not. */
  passwordProblem?: string;
}

/** The Store of the Desktop app and `pnpm dev`, which share `~/.agentable/`. */
export const AGENTABLE_STORE = { id: 'agentable', label: 'Agentable', projectFolder: '.agentable' };
