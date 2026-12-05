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
  /** The same for that Project's PhpStorm data sources. */
  importPhpStorm: '/api/import/phpstorm',
  /** `POST` a `TestConnectionRequest`. */
  testConnection: '/api/test-connection',
  /**
   * `POST` answers the Personal connection to the sample SQLite database in the data folder, a `SavedConnection`;
   * the file and the Connection are made if they are not there.
   */
  sample: '/api/sample',
  /** `GET` the `HomeState`; `PUT` a `HomeChange`, which answers the new one. */
  home: '/api/home',
  /**
   * `GET` a `CrossCheck`, which first does what was remembered; `POST` a `CrossCheckRequest`, which answers a
   * `CrossCheckOutcome`; `PUT` a `CrossCheckSettings`; `DELETE` forgets everything the user chose to have
   * remembered.
   */
  crossCheck: '/api/cross-check',
  /**
   * The explorer's sessions, one for each connected Connection. `GET` answers an `ExplorerState`; `POST` a
   * `ConnectRequest`, which answers a `ConnectResult`; `DELETE <this>?id=<id>&project=<path>` disconnects.
   */
  explorer: '/api/explorer',
  /** `GET <this>?id=<id>&project=<path>` of a connected Connection answers its `SchemaInfo[]`. */
  explorerSchemas: '/api/explorer/schemas',
  /** The same with `&schema=<name>` answers that schema's `TableInfo[]`. */
  explorerTables: '/api/explorer/tables',
  /**
   * The same with `&schema=<name>&kind=<ObjectKind>` answers what `SchemaObjects` says for that kind. An Engine
   * without the kind answers 404; one that will not say, its error.
   */
  explorerObjects: '/api/explorer/objects',
  /** The same with `&schema=<name>&table=<name>` answers a `TableStructure`. */
  explorerTable: '/api/explorer/table',
  /**
   * The same with `&schema=<name>` and the fields of a `DdlObject` answers an `ObjectDdl`; for what is not
   * there, or may not be seen, its error.
   */
  explorerDdl: '/api/explorer/ddl',
  /** `DELETE` forgets what was introspected through every explorer session; it is read again when asked for. */
  explorerCache: '/api/explorer/cache',
  /** `POST` a `GridRequest` answers a `GridPage`: some rows of a table, through the explorer's session. */
  grid: '/api/grid',
  /** `POST` a `GridEditRequest` answers a `GridEditable`: whether the rows of a table can be changed, and by which key. */
  gridEdit: '/api/grid/edit',
  /** `POST` a `GridChangesRequest` answers a `GridChangesResult`: the SQL of the changes, and with `apply` their effect. */
  gridChanges: '/api/grid/changes',
  /**
   * `POST` a `SchemaApplyRequest` answers a `SchemaApplyResult`: runs the SQL that changes a table's structure,
   * as the Connection's Confirm writes allows, and forgets what was introspected so the new structure is read.
   */
  schemaApply: '/api/schema/apply',
  /**
   * `GET <this>?project=<path>` answers the `SqlFileSettings` remembered for an opened Project (the defaults where
   * there are none). `POST` a `SqlFileRequest` answers a `SqlFileResult`: where the SQL's file would go, or, with
   * `create`, writes it there (never over a file that is there) and remembers the settings for the Project.
   */
  schemaFile: '/api/schema/file',
  /**
   * Running a new Migration with the Project's own command, kept in the data folder only. `GET <this>?project=&id=`
   * answers a `MigrationRunSettings`; `PUT {project, command}` stores the command; `POST` a `MigrationRunRequest`
   * runs it in the Project's folder (no shell) for a `local` or `test` Connection, and answers a `MigrationRunResult`.
   */
  schemaRun: '/api/schema/run',
  /**
   * `POST` an `ExportRequest` answers an `ExportResult`: the rows of a table, a filter of it or a Console
   * statement, written to a file on the server's machine as they are read.
   */
  export: '/api/export',
  /**
   * The Consoles' sessions, one for each Console that has run something. `DELETE <this>?console=<id>` closes one.
   */
  consoles: '/api/consoles',
  /** `POST` a `ConsoleRunRequest`, which answers a `ConsoleRunResult`. */
  consoleRun: '/api/consoles/run',
  /** The open Console tabs, to be there again after a restart. `GET` and `PUT` carry `OpenConsoles`. */
  consoleTabs: '/api/consoles/tabs',
  /**
   * `POST` a `ConsoleRunRequest` of one statement, which answers a `ConsoleExplainResult`: its plan, in the
   * Console's session. The statement is not run.
   */
  consoleExplain: '/api/consoles/explain',
  /**
   * `POST` `{ console }` for the next rows of the result that its last statement left unread, which answers a
   * `ConsoleMoreResult`.
   */
  consoleMore: '/api/consoles/more',
  /** `POST` `{ console }` stops what the Console runs, in the database too. */
  consoleCancel: '/api/consoles/cancel',
  /** `POST` a `ConsoleTransactionRequest`, which answers a `ConsoleTransactionResult`. */
  consoleTransaction: '/api/consoles/transaction',
  /**
   * `GET` answers a `SavedQueryList`; `GET <this>?name=<name>&project=<path>` one `SavedQuery`; `POST` a
   * `SaveQueryRequest`, which answers a `SaveQueryResult`.
   */
  savedQueries: '/api/saved-queries',
  /**
   * `GET` answers a `HistoryList`, with `?search=<text>` only what has that text; `GET <this>?id=<id>` one
   * `HistoryEntry` with all of its statement.
   */
  history: '/api/history',
  /**
   * AI access, kept by this install only. `GET` answers an `AiConnectionList` of every Connection of the Store;
   * `PUT` an `AiAccessChange`, which answers the `AiConnection` as it now is.
   */
  aiAccess: '/api/ai/access',
  /** Masked columns of a Connection, kept by this install only: `PUT` an `AiMaskingChange`, which answers the `AiConnection`. */
  aiMasking: '/api/ai/masking',
  /** `GET` answers an `AiActivityList`: the calls AI clients made or attempted. */
  aiActivity: '/api/ai/activity',
  /**
   * The MCP tools, each on or off for every Connection; kept by this install only. `GET` answers an `AiToolList`;
   * `PUT` an `AiToolChange`, which answers the `AiTool` as it now is.
   */
  aiTools: '/api/ai/tools',
  /**
   * The AI clients this install's MCP server can be added to. `GET` answers an `AiClientList`; `POST` an
   * `AiClientInstall` adds it to that client's config, which answers the `AiClient` as it now is.
   */
  aiClients: '/api/ai/clients',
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

/** The fields that name a TLS file. */
export const TLS_FILE_FIELDS = ['tlsCa', 'tlsCert', 'tlsKey'] as const;
/** All fields that name a key or certificate file. */
export const KEY_FILE_FIELDS = [...TLS_FILE_FIELDS, 'sshKey'] as const;

/** Whether `a` comes before `b` in `order`: of the lists here that run from the weakest to the strictest, weaker. */
export const isBelow = <T>(order: readonly T[], a: T, b: T) => order.indexOf(a) < order.indexOf(b);

export interface TlsSettings {
  /** Left out, it is the Tier's: see `TIER_DEFAULTS`. */
  tlsMode?: TlsMode;
  /** Absolute paths of PEM files on the server's machine; the files stay where they are. */
  tlsCa?: string;
  tlsCert?: string;
  tlsKey?: string;
}

/** How the SSH tunnel is signed in to: a key file, the running SSH agent, or a password. */
export const SSH_AUTHS = ['key', 'agent', 'password'] as const;
export type SshAuth = (typeof SSH_AUTHS)[number];

/** The SSH tunnel of a server Connection. There is one when `sshHost` is there; the rest then belong to it. */
export interface SshSettings {
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuth?: SshAuth;
  /** For `key`: the absolute path of the private key file on the server's machine; the file stays there. */
  sshKey?: string;
  /** The key's passphrase, or the SSH password, is asked for on each connect, and never stored. */
  sshAskSecret?: true;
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

/** What AI clients and the AI assistant may do with a Connection, from the least to the most. */
export const AI_ACCESS = ['none', 'schema-only', 'read-only', 'read-write'] as const;
export type AiAccess = (typeof AI_ACCESS)[number];

/** The AI access a Connection has until the user sets one. */
export const AI_ACCESS_DEFAULTS: Record<Tier, AiAccess> = {
  local: 'read-write',
  test: 'read-write',
  staging: 'read-only',
  production: 'none',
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
  | (TlsSettings & SshSettings & {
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
 * What `POST` and `PUT` carry. The password goes to the keychain, bound to the host, port, user and TLS mode
 * beside it (and the SSH server, with a tunnel), and is never answered back. `sshSecret` is the key's
 * passphrase or the SSH password, as `sshAuth` says, bound to the SSH server and user. Left out or empty,
 * what is saved stays.
 */
export type SaveConnectionRequest = ConnectionInput & {
  password?: string;
  sshSecret?: string;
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
  /** The key and certificate files it names, and where those that are links really go. */
  files?: KeyFile[];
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

/** What the user gives, beyond the saved Connection, for it to be connected to. */
export interface ConnectAnswers {
  /** Typed this time: it is stored only as `keep` says. Left out, the saved one is used, if it may be. */
  password?: string;
  /**
   * The password sent answers a `passwordNeeded`: if it signs in, it is kept in the keychain, where none is
   * kept for the Connection, or where the kept one is for another address and the Connection is saved with this
   * one.
   */
  keep?: boolean;
  /** The `passwordApproval` the user has just agreed to: the saved password is sent to where it says. */
  sendSaved?: string;
  /** The same for `sshSecret`, with an `sshSecretApproval`. */
  sendSavedSshSecret?: string;
  /** The SSH key's passphrase or the SSH password, typed this time, like `password`. */
  sshSecret?: string;
  /**
   * The fingerprint of an SSH host key the user has just accepted. If the SSH server presents exactly that
   * key, it is remembered, in place of any other, and used.
   */
  trustHostKey?: string;
  /** The same as `keep` for `sshSecret`, which is kept once the tunnel is open. */
  keepSshSecret?: boolean;
  /** The `approval` of a `filesToAllow` the user has just agreed to. */
  allowFiles?: string;
}

/** What Test connection is asked to try. The name does not matter to it. */
export interface TestConnectionRequest extends ConnectAnswers {
  connection: ConnectionInput;
  /** The saved Connection being tried, whose password may be used. */
  id?: string;
  /** The opened Project that Connection is in; left out, it is a Personal one. */
  project?: string;
}

/** A key or certificate file a Connection names. */
export interface KeyFile {
  field: (typeof KEY_FILE_FIELDS)[number];
  /** The path on the server's machine. */
  path: string;
  /** The file it really is, when the path is or goes through a link. */
  leadsTo?: string;
}

/**
 * Files a Project's file names, which the user has not allowed for this Connection and server. Nothing was
 * read or sent.
 */
export interface FilesToAllow {
  files: KeyFile[];
  /** Sent back as `allowFiles`, it allows exactly these. */
  approval: string;
}

/** A host key the user has not accepted. Nothing was sent to the server that presented it. */
export interface SshHostKey {
  host: string;
  port: number;
  /** Such as `ssh-ed25519`. */
  type: string;
  /** As OpenSSH writes it: `SHA256:…`. */
  fingerprint: string;
  /** The fingerprint accepted before, when this is another key: the server changed, or is not that server. */
  previous?: string;
}

/**
 * `open` is SQLite's, whose file has nothing to resolve, reach or sign in to. `tunnel` is there with an SSH
 * tunnel: `resolve` is then about the SSH server, and `reach` goes through it.
 */
export type TestStepId = 'resolve' | 'tunnel' | 'reach' | 'signIn' | 'open' | 'version';

export interface TestStep {
  id: TestStepId;
  /** `skipped`: an earlier step failed, so this one did not run. */
  status: 'ok' | 'failed' | 'skipped';
  /** What was found, or why it failed. For `signIn`, the TLS version, or that there is no encryption. */
  detail?: string;
}

/** What the user has to be asked for before a Connection can be connected to. */
export interface ConnectQuestions {
  /** Nothing was tried: the user has to type the password, and this says why. */
  passwordNeeded?: string;
  /** The same for the SSH key's passphrase or the SSH password. */
  sshSecretNeeded?: string;
  /**
   * With `passwordNeeded`: a password is saved, for another address or a stricter TLS mode than asked for.
   * Sent back as `sendSaved`, it is sent there after all.
   */
  passwordApproval?: string;
  /** The same with `sshSecretNeeded`. */
  sshSecretApproval?: string;
  /** Nothing was tried: the user has to see these files and allow them. */
  filesToAllow?: FilesToAllow;
  /** The tunnel stopped at this host key, for the user to decide. */
  hostKey?: SshHostKey;
}

/** What an Engine, and so its Driver, can do. */
export interface Capabilities {
  /** A level of named schemas inside a database. */
  schemas: boolean;
  triggers: boolean;
  events: boolean;
  routines: boolean;
  grants: boolean;
  tls: boolean;
  /** Reached over the network, so possibly through an SSH tunnel. */
  ssh: boolean;
}

/**
 * A named set of tables: a database on MySQL and MariaDB, a schema of the connected database on PostgreSQL,
 * and `main` on SQLite.
 */
export interface SchemaInfo {
  name: string;
  /** The one a statement means when it names none. */
  isDefault?: true;
}

export interface TableInfo {
  name: string;
}

export interface ViewInfo {
  name: string;
}

/** What has DDL of its own. Indexes, keys and checks are part of their table's. */
export const DDL_KINDS = ['table', 'view', 'function', 'procedure', 'event', 'trigger'] as const;

/** One object of a schema, as far as it takes to tell it from the others. */
export type DdlObject =
  | { kind: 'table' | 'view' | 'event'; name: string }
  /** `args` as `RoutineInfo` says them: they tell overloads apart. */
  | { kind: 'function' | 'procedure'; name: string; args: string }
  | { kind: 'trigger'; name: string; table: string };

export interface ObjectDdl {
  /** The statements that make the object, as the Engine says them or as its catalog tells. */
  ddl: string;
}

/** A function or procedure. Where an Engine overloads, one for each set of parameters. */
export interface RoutineInfo {
  name: string;
  kind: 'function' | 'procedure';
  /** The parameters as the Engine writes them, without the brackets. */
  args: string;
  /** A function's result type. */
  returns?: string;
  /** `SQL`, `plpgsql`, … */
  language: string;
  /** Whose rights it runs with. */
  security: 'DEFINER' | 'INVOKER';
}

export interface EventInfo {
  name: string;
  /** `EVERY 1 DAY`, or `AT <date and time>`. */
  schedule: string;
  /** As the Engine says it: `ENABLED`, `DISABLED`, … */
  status: string;
}

export interface UserInfo {
  /** `name@host` on MySQL and MariaDB, a role's name on PostgreSQL. */
  name: string;
  /** What it may do in the schema asked about, server-wide rights included; empty for nothing. */
  grants: string;
}

/** What a schema holds beside its tables. */
export interface SchemaObjects {
  views: ViewInfo[];
  routines: RoutineInfo[];
  events: EventInfo[];
  users: UserInfo[];
}

export type ObjectKind = keyof SchemaObjects;

export const OBJECT_KINDS = ['views', 'routines', 'events', 'users'] as const satisfies readonly ObjectKind[];

export interface ColumnInfo {
  name: string;
  /** As the Engine writes it; empty where a column may have none (SQLite). */
  type: string;
  nullable: boolean;
  /** The SQL expression of its default, as written after `DEFAULT`; none for a column that has none. */
  default?: string;
}

/** The primary key or a unique key. */
export interface KeyInfo {
  name: string;
  primary?: true;
  columns: string[];
}

export interface ForeignKeyInfo {
  /** SQLite does not name them: its columns then. */
  name: string;
  columns: string[];
  references: { schema: string; table: string; columns: string[] };
  /** `NO ACTION`, `CASCADE`, … */
  onDelete: string;
  onUpdate: string;
}

/** An index that is not a key's. */
export interface IndexInfo {
  name: string;
  /** Column names, or the expressions indexed. */
  columns: string[];
  unique?: true;
  /** `BTREE`, `hash`, …; left out where the Engine has one kind only. */
  method?: string;
}

export interface CheckInfo {
  name: string;
  expression: string;
}

export interface TriggerInfo {
  name: string;
  /** `BEFORE INSERT`, `AFTER UPDATE OR DELETE`, … */
  timing: string;
}

/** What a table is made of. */
export interface TableStructure {
  /** In the table's order. */
  columns: ColumnInfo[];
  /** The primary key first. */
  keys: KeyInfo[];
  foreignKeys: ForeignKeyInfo[];
  indexes: IndexInfo[];
  checks: CheckInfo[];
  triggers: TriggerInfo[];
}

/** A Connection the explorer has a session of. */
export type ExplorerConnection = ConnectionRef & {
  /** As the server says it. */
  serverVersion: string;
  capabilities: Capabilities;
};

export interface ExplorerState {
  connected: ExplorerConnection[];
}

/** The saved Connection to connect to, and what the user gave for it. */
export type ConnectRequest = ConnectionRef & ConnectAnswers;

/** Either it is connected, or the user has to be asked for what the questions say. */
export interface ConnectResult extends ConnectQuestions {
  connected?: ExplorerConnection;
  /** Why a secret that was to be kept was not. */
  passwordProblem?: string;
}

/** The steps that apply to the Engine, in the order they run. */
export interface TestConnectionResult extends ConnectQuestions {
  steps: TestStep[];
  /** Why a secret that was to be kept was not. */
  passwordProblem?: string;
}

/** One saved Connection: its id, and the Project it is in unless it is a Personal connection. */
export interface ConnectionRef {
  id: string;
  project?: string;
}

/** One Connection as AI clients see it, and as Settings show its AI access. Never a secret. */
export type AiConnection = ConnectionRef & {
  name: string;
  engine: Engine;
  tier: Tier;
  /** In effect: the one set in Settings, or else the Tier's. */
  access: AiAccess;
  /** It is a Read-only connection: no write is let through, whatever its AI access. */
  readOnly: boolean;
  /** An AI client's write waits for the user to allow it. On by default; always on `production`. */
  askBeforeWrites: boolean;
  /** As set in Settings; none until set, which is off, with `MASK_PATTERNS`. Not shown to AI clients. */
  masking?: AiMasking;
};

/**
 * Masked columns: with it on, AI clients never get the values of columns whose names match a pattern (`*` any
 * text, `?` one character, case ignored).
 */
export interface AiMasking {
  on: boolean;
  patterns: string[];
}

/** The patterns a Connection starts with. */
export const MASK_PATTERNS = ['*password*', '*secret*', '*token*'];

export type AiMaskingChange = ConnectionRef & AiMasking;

export interface AiConnectionList {
  connections: AiConnection[];
  /** What could not be read, such as a damaged Connections file; the rest is listed. */
  problems?: string[];
}

/** What to change of a Connection's AI settings; what is left out stays. */
export type AiAccessChange = ConnectionRef & { access?: AiAccess; askBeforeWrites?: boolean };

/**
 * How an AI call ended: `blocked` by AI access or a switch in Settings, `denied` by the user when asked, `failed`
 * for any other error.
 */
export const AI_CALL_STATUSES = ['ok', 'failed', 'blocked', 'denied'] as const;
export type AiCallStatus = (typeof AI_CALL_STATUSES)[number];

/** One call an AI client made or attempted, in AI activity. */
export interface AiActivityEntry {
  id: number;
  /** When it was made, as an ISO 8601 time. */
  at: string;
  /** The AI client, as it named itself in the MCP handshake. */
  client: string;
  tool: string;
  /** The Connection it named, and what that was called then. */
  connection?: ConnectionRef;
  connectionName?: string;
  /** As JSON, with passwords cut out as in the history. In a list, only how it begins. */
  arguments: string;
  status: AiCallStatus;
  /** What came back, in short (`3 rows`), or why it did not. */
  result: string;
  ms: number;
  /** An argument set or held a password, and stops before it. */
  redacted?: true;
}

export interface AiActivityList {
  /** The newest first. */
  entries: AiActivityEntry[];
  /** There are older ones. */
  more?: true;
  /** Why there is no AI activity. */
  problem?: string;
}

/** Whether a statement, or an MCP tool, only reads or may change a database. */
export type ReadOrWrite = 'read' | 'write';

/** One MCP tool as Settings show it. A tool that is off is not listed to AI clients, and a call to it is refused. */
export interface AiTool {
  name: string;
  title: string;
  description: string;
  /** Whether it may change a database. */
  kind: ReadOrWrite;
  on: boolean;
}

export interface AiToolList {
  tools: AiTool[];
}

export interface AiToolChange {
  name: string;
  on: boolean;
}

/** The AI clients whose config Agentable can add its MCP server to, with one click. */
export const AI_CLIENTS = ['claude-code', 'claude-desktop', 'codex', 'cursor'] as const;
export type AiClientId = (typeof AI_CLIENTS)[number];

/** How an AI client starts this install's MCP server: `agentable --mcp`, as an absolute path. */
export interface McpCommand {
  command: string;
  args: string[];
}

export interface AiClient {
  id: AiClientId;
  name: string;
  /** The client's own config file, where its MCP servers are. */
  configPath: string;
  /** It has this install's server, with this install's command. */
  installed: boolean;
  /** What to add to `configPath` by hand; empty when there is no command. */
  snippet: string;
}

export interface AiClientList {
  /** The server's name in the clients' configs. */
  name: string;
  /** Left out when this install cannot be started by an AI client, as the browser app in development. */
  command?: McpCommand;
  /** For any other AI client: the `mcpServers` entry most of them read. Left out with `command`. */
  snippet?: string;
  clients: AiClient[];
}

export interface AiClientInstall {
  client: AiClientId;
}

/** How the home page shows the Connections. */
export const LAYOUTS = ['cards', 'list'] as const;
export type Layout = (typeof LAYOUTS)[number];

/** What this install remembers of one Connection. It is never part of a Connections file. */
export type HomeEntry = ConnectionRef & {
  pinned?: true;
  /** When it was last tested, as an ISO 8601 time. */
  testedAt?: string;
  /** What the server said it is, at that test. */
  serverVersion?: string;
};

export interface HomeState {
  layout: Layout;
  connections: HomeEntry[];
  /** Where Personal connections are saved. */
  personalFile: string;
  /** Where a Project's are, inside its folder. */
  projectFile: string;
}

/** Another layout, or, with `connection`, what changed about that one. */
export interface HomeChange {
  layout?: Layout;
  connection?: ConnectionRef;
  pinned?: boolean;
  /** It was tested just now. */
  tested?: true;
  /** With `tested`. */
  serverVersion?: string;
}

/** One side of a difference. */
export interface DifferenceSide {
  /** Only what the user decides about it, with paths on this machine. */
  connection: ConnectionInput;
  updatedAt: string;
}

/** A Connection that is not the same in this install's Store and another's. */
export interface Difference {
  /** Names it in a `CrossCheckRequest`. Another one once either side changes. */
  key: string;
  /** What the other Store is called. */
  store: string;
  /** The Project it is a Project connection of; left out, it is a Personal connection. */
  project?: string;
  here?: DifferenceSide;
  there?: DifferenceSide;
  /** It was seen in both Stores, and this one no longer has it. */
  deleted?: 'here' | 'there';
}

/** A Saved query that is not the same in this install's Store and another's. Queries are matched by name. */
export interface QueryDifference extends Pick<Difference, 'key' | 'store' | 'deleted'> {
  name: string;
  /** The Project it is in; left out, it is only the user's own. */
  project?: string;
  here?: { text: string };
  there?: { text: string };
}

export interface CrossCheck {
  /** Of Connections. */
  differences: Difference[];
  /** Of Saved queries. */
  queries: QueryDifference[];
  /** What could not be compared, and why. */
  notices: string[];
  /** Whether the user chose to always take the newest. */
  takeNewest: boolean;
  /** Whether there is a remembered choice to reset. */
  remembered: boolean;
  /** What was just done without asking, to be told to the user. */
  taken: string[];
}

export interface CrossCheckSettings {
  /**
   * Of two Connections that differ, the one with the later `updatedAt` is copied over the other without asking.
   * Never an addition or a deletion, nor what would loosen safety, send a password somewhere else or change
   * which key or certificate files are used. Never a Saved query: what would be written over cannot be had back.
   */
  takeNewest: boolean;
}

/**
 * `here`: this Store is made like the other. `there`: the other is made like this one. `keep`: both stay, until
 * either changes. `never`: both stay, and this one is not asked about again unless either side gets less safe.
 */
export type CrossCheckChoice = 'here' | 'there' | 'keep' | 'never';

export interface CrossCheckRequest {
  key: string;
  choice: CrossCheckChoice;
  /** The `approval` of a `filesToAllow` the user has just agreed to. */
  allowFiles?: string;
}

export interface CrossCheckOutcome extends PasswordOutcome {
  /** Nothing was written: the user has to see these files and allow them. */
  filesToAllow?: FilesToAllow;
}

/** The Store of the Desktop app and `pnpm dev`, which share `~/.agentable/`. */
export const AGENTABLE_STORE = { id: 'agentable', label: 'Agentable', projectFolder: '.agentable' };

/**
 * One value, as the database wrote it: text, so that no number, date or time zone changes on the way. `null`
 * is NULL, and bytes are in hex.
 */
export type Value = string | null | { hex: string };

/**
 * What a session has open. `failed`: a statement failed and the Engine (PostgreSQL) takes nothing more in this
 * transaction but a rollback.
 */
export type TransactionState = 'open' | 'failed';

export interface ResultColumn {
  name: string;
  /** It holds numbers. */
  numeric?: true;
}

/**
 * What a statement answered: rows, or how many rows it affected, where the Engine says. With `more`, these are
 * the first rows only, and the rest is unread.
 */
export type StatementResult = { columns: ResultColumn[]; rows: Value[][]; more?: true } | { affected?: number };

/**
 * One statement that was run: where it is in the SQL that was sent, what it answered or the database's
 * message, and how long it took. `at` is the place in the statement the database found fault with.
 */
export type RunOutcome = { from: number; to: number; ms: number } & (StatementResult | { error: string; at?: number });

/**
 * SQL to run in a Console. `console` is the id its page gave it: the first run opens a session of its own for
 * the Connection, and later runs use it. Its statements are run in order until one fails or the run is
 * cancelled. A statement that reads answers its first rows only, and `more` if there are others: those of the
 * last statement can be read on, until something else is run in the Console, another Console of the Connection
 * writes, or they are left alone for some minutes. `delimiter` is what ends statements where the SQL begins, if
 * `DELIMITER` set it to other than `;` before.
 */
export type ConsoleRunRequest = ConnectionRef &
  ConnectAnswers & {
    console: string;
    sql: string;
    delimiter?: string;
    /**
     * Manual transaction mode: a statement that finds no transaction open has one begun before it, unless it is
     * itself about transactions or settings. Nothing is committed but by Commit or the SQL. Without it, each
     * statement is committed by itself, unless the SQL began a transaction. A Read-only connection has none.
     */
    manual?: boolean;
    /** The `approval` of a `confirm` the user has just agreed to: what it listed runs without being asked about. */
    confirmed?: string;
  };

/** One statement the user is to confirm: where it is in the SQL that was sent. */
export interface WriteToConfirm {
  from: number;
  to: number;
  /** An `UPDATE` or `DELETE` without `WHERE`. */
  noWhere?: true;
  /**
   * How many rows the Engine's planner expects it to write; MySQL and MariaDB say how many it is expected to
   * look at. Left out where no estimate can be had.
   */
  rows?: string;
}

/**
 * Statements of a run that the user has to confirm, as the Connection's Confirm writes says, or because an
 * update or delete has no `WHERE`. Nothing was run.
 */
export interface WritesToConfirm {
  /** The Connection's name and Tier. */
  connection: string;
  tier: Tier;
  statements: WriteToConfirm[];
  /** Sent back as `confirmed` with the same SQL, it runs. */
  approval: string;
}

/** What a Console's session has open, as every answer from it says. */
export interface ConsoleTransaction {
  /** Open now; left out, none is. */
  transaction?: TransactionState;
  /**
   * A transaction that was open went with its session, which ended or no longer leads where the Connection
   * does: what it had not committed is gone. A run or explain that finds this does nothing else.
   */
  transactionLost?: true;
}

/** Either it ran, or the user has to be asked for what the questions say. */
export interface ConsoleRunResult extends ConnectQuestions, ConsoleTransaction {
  /** Of the Console's session, as the server says it. */
  serverVersion?: string;
  /** One for each statement that was run, in order; only the last can be an error. */
  outcomes?: RunOutcome[];
  /** How many statements after a failed one, or after cancelling, were left. */
  notRun?: number;
  /** It was cancelled: what had run by then stands. */
  cancelled?: true;
  /** Nothing was run: the user has to confirm first. */
  confirm?: WritesToConfirm;
  /** Why a secret that was to be kept was not. */
  passwordProblem?: string;
}

/** Commit or Rollback of what a Console has open. */
export interface ConsoleTransactionRequest {
  console: string;
  action: 'commit' | 'rollback';
}

export interface ConsoleTransactionResult extends ConsoleTransaction {
  /** Why it was not done; `transaction` says what is left. */
  failure?: string;
}

/** The next rows of a result, and how long they took. With `more`, rows are still unread. */
export interface ConsoleMoreResult extends ConsoleTransaction {
  rows: Value[][];
  more?: true;
  ms: number;
}

/** How many rows of a table the grid asks for at a time, at most. */
export const GRID_PAGE_MAX = 1000;

/** Some rows of a table. `where` and `orderBy` are SQL as the user wrote it, without the keywords. */
export type GridRequest = ConnectionRef & {
  schema: string;
  table: string;
  where?: string;
  orderBy?: string;
  offset: number;
  limit: number;
  /** Also count the rows. */
  count?: boolean;
};

/** How many rows the table or its filter has, and how sure that is. */
export interface GridTotal {
  count: number;
  /** `exact`; `estimate` is the Engine's own figure; `atLeast`: counting stopped here. */
  kind: 'exact' | 'estimate' | 'atLeast';
}

export interface GridPage {
  /** The query this page was read with, written for the user to read. */
  sql: string;
  /** The database's message when it refused the query. Without rows, the grid keeps those it has. */
  error?: string;
  columns?: ResultColumn[];
  rows?: Value[][];
  total?: GridTotal;
}

export const EXPORT_FORMATS = ['csv', 'json', 'sql', 'markdown'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * What to export: all rows of a table (or those `where` keeps), or the rows one statement reads. The rows are
 * read again, not taken from what the grid has loaded.
 */
export type ExportSource = (TableRef & { where?: string; orderBy?: string }) | { sql: string };

export type ExportRequest = ConnectionRef & {
  format: ExportFormat;
  source: ExportSource;
  /** CSV only: leave text that a spreadsheet would run as a formula as it is. */
  raw?: boolean;
  /** The file to write, an absolute path that is not there yet. Left out, a new file in the Downloads folder. */
  path?: string;
};

export interface ExportResult {
  path: string;
  rows: number;
}

/** A table, by its schema and name. */
export type TableRef = { schema: string; table: string };

/** The table whose rows are asked about. */
export type GridEditRequest = ConnectionRef & TableRef;

/**
 * Whether the rows of a table can be changed. Rows are identified by the primary key, else by a unique key
 * whose columns cannot be NULL. `key` is its columns, in the key's order.
 */
export type GridEditable = { editable: true; key: string[] } | { editable: false; reason: string };

/** What a cell is set to: a value, or the column's DEFAULT. */
export type CellValue = Value | { default: true };

/**
 * One change to a table, keyed by column name. An update or delete finds its row by the table's key
 * (`GridEditable.key`, as it was read) and, for an update, by the `original` value of each column it sets, and
 * it must affect exactly one row. A delete may give `original` too, to match more of the row.
 */
export type RowChange =
  | { kind: 'insert'; values: Record<string, CellValue> }
  | { kind: 'update'; key: Record<string, Value>; original: Record<string, Value>; set: Record<string, CellValue> }
  | { kind: 'delete'; key: Record<string, Value>; original?: Record<string, Value> };

/**
 * Changes to a table, in the order they are made. Without `apply` they are only turned into SQL; with it they
 * are run in one transaction, all or none.
 */
export type GridChangesRequest = ConnectionRef & TableRef & {
  changes: RowChange[];
  apply?: boolean;
  /** The `approval` of a `confirm` the user has just agreed to: these same changes are applied without asking again. */
  confirmed?: string;
};

/**
 * Why changes were not applied. `change` is the index of the one at fault, where one is. `changed`: its row is
 * there but its key or original values no longer match; `vanished`: its row is gone; `invalid`: the change is
 * not one that can be made; `error`: the database refused it (`message`); `notEditable`: see `GridEditable`.
 */
export interface GridChangeFailure {
  kind: 'changed' | 'vanished' | 'invalid' | 'error' | 'notEditable';
  message: string;
  change?: number;
}

export interface GridChangesResult {
  /** The statement of each change, in the same order, with the values written in, for the user to review. */
  statements: string[];
  /** They all ran and are committed. */
  applied?: true;
  /** Nothing was applied. */
  failure?: GridChangeFailure;
  /**
   * Nothing was applied: the Connection's Confirm writes has the user agree first. The statements it lists are
   * places in `statements` joined by a line break. Sent back as `confirmed` with the same changes, they apply.
   */
  confirm?: WritesToConfirm;
}

/** SQL that changes the structure of a table, to run in order. */
export type SchemaApplyRequest = ConnectionRef &
  TableRef & {
    statements: string[];
    /** The `approval` of a `confirm` the user has just agreed to: these same statements run without asking again. */
    confirmed?: string;
    /** The client's own finding that the changes lose data (a narrower type, which the SQL does not show). */
    losesData?: true;
    /** The user agreed to lose data. Asked for when `losesData` is set or the statements drop a column or table. */
    confirmedLoss?: true;
  };

export interface SchemaApplyResult {
  /** They all ran. */
  applied?: true;
  /**
   * Why not: `message` is the database's, or the reason it was not tried; `statement` is the index of the one that
   * failed, where one did. MySQL and MariaDB commit each statement as it runs, so those before it stand.
   */
  failure?: { message: string; statement?: number };
  /** Nothing ran: the Connection's Confirm writes has the user agree first. Places are in the statements joined by a line break. */
  confirm?: WritesToConfirm;
}

/** One step of a plan, with the steps it takes its rows from. */
export interface PlanNode {
  /** What the step does, as the Engine calls it. */
  type: string;
  /** The table or index it works on. */
  object?: string;
  /** Conditions and the like. */
  note?: string;
  /** How many rows the Engine expects, where it says. */
  rows?: string;
  children: PlanNode[];
}

/** Either the plan or why there is none, or the user has to be asked for what the questions say. */
export interface ConsoleExplainResult extends ConnectQuestions, ConsoleTransaction {
  /** Of the Console's session, as the server says it. */
  serverVersion?: string;
  plan?: PlanNode[];
  /** `at` is the place in the SQL that was sent the database found fault with. */
  failure?: { error: string; at?: number };
  ms?: number;
  /** Why a secret that was to be kept was not. */
  passwordProblem?: string;
}

/** One Saved query: its name, and the Project it is in unless it is only the user's own. */
export interface SavedQueryRef {
  name: string;
  project?: string;
}

/** A Saved query as it is listed: `sql` is how it begins, on one line. */
export type SavedQuerySummary = SavedQueryRef & { sql: string };

export interface SavedQueryList {
  /** The user's own first, then each opened Project's, each by name. */
  queries: SavedQuerySummary[];
  /** Why some are not listed. */
  problems: string[];
}

/** A Saved query and all its text. */
export type SavedQuery = SavedQueryRef & { text: string };

/** A query to save. Without `overwrite`, one that is already there is left as it is. */
export type SaveQueryRequest = SavedQuery & { overwrite?: boolean };

export interface SaveQueryResult {
  /** The `.sql` file. */
  file: string;
  /** Nothing was written: there is a query of that name already. */
  exists?: boolean;
}

/** What is kept of one open Console tab. Its session is not. */
export interface OpenConsole {
  connection: ConnectionRef;
  title: string;
  text: string;
  /** The Saved query it was opened from. */
  saved?: SavedQueryRef;
  /** It is in manual transaction mode. */
  manual?: boolean;
}

export interface OpenConsoles {
  /** In the order they are shown. */
  tabs: OpenConsole[];
  /** The index of the one that shows. */
  active?: number;
}

/** One statement that was run in a Console. */
export interface HistoryEntry {
  id: number;
  /** When it ran, as an ISO 8601 time. */
  at: string;
  /** Who ran it. */
  actor: 'you';
  connection: ConnectionRef;
  /** What the Connection was called, and its database, when it ran. */
  connectionName: string;
  database?: string;
  /** In a list, only how it begins. */
  sql: string;
  ms: number;
  status: 'ok' | 'failed' | 'cancelled';
  /** How many rows it answered; with `more`, that many had been read. */
  rows?: number;
  more?: true;
  affected?: number;
  /** The database's message. Not kept for a redacted statement. */
  error?: string;
  /** It sets or holds a password: `sql` stops before that. */
  redacted?: true;
  /** It was too long to be kept whole. */
  cut?: true;
}

export interface HistoryList {
  /** The newest first. */
  entries: HistoryEntry[];
  /** There are older ones, which only a search brings up. */
  more?: true;
  /** Why there is no history. */
  problem?: string;
}
