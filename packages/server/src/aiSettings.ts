import { join } from 'node:path';
import {
  AI_ACCESS,
  AI_ACCESS_DEFAULTS,
  type AiAccess,
  type AiAccessChange,
  type AiConnection,
  type AiConnectionList,
  type AiMasking,
  type AiMaskingChange,
  type Connection,
  type ConnectionRef,
  type Tier,
  safetyOf,
} from '@agentable/shared';
import { httpError, versionedFile } from './jsonFile.ts';

const VERSION = 1;

/** What this install decided about AI for one Connection. */
export type AiConnectionSettings = ConnectionRef & {
  access?: AiAccess;
  askBeforeWrites?: boolean;
  masking?: AiMasking;
};

/** Whether an AI client's write waits for the user: as set, on until set, and always on `production`. */
export const asksBeforeWrites = (tier: Tier, set: boolean | undefined) => tier === 'production' || set !== false;

/** `toolsOff`: the MCP tools turned off, by name. A tool not in it is on, so a tool added later starts on. */
type Data = { version: number; connections: AiConnectionSettings[]; toolsOff?: string[] };

const same = (a: ConnectionRef, b: ConnectionRef) => a.id === b.id && a.project === b.project;

/** The Connection of `list` that `ref` names. */
export const aiConnectionOf = (list: AiConnectionList, ref: ConnectionRef): AiConnection | undefined =>
  list.connections.find((each) => same(each, ref));

/**
 * `<dataDir>/ai-settings.json`: the AI settings of this install. Never part of a Connections file, so never part
 * of the Cross-check (ADR 0002).
 */
export function aiSettingsFile(dataDir: string) {
  const file = versionedFile<Data>(
    join(dataDir, 'ai-settings.json'),
    () => ({ version: VERSION, connections: [] }),
    ({ connections, toolsOff }) => Array.isArray(connections) && (toolsOff === undefined || Array.isArray(toolsOff)),
  );

  /** Sets some of what is decided for a Connection. */
  function set({ id, project }: ConnectionRef, change: Omit<AiConnectionSettings, 'id' | 'project'>) {
    if (typeof id !== 'string' || !id) throw httpError(400, 'id must be text');
    if (project !== undefined && typeof project !== 'string') throw httpError(400, 'project must be text');
    const data = file.read();
    const ref = { id, ...(project !== undefined && { project }) };
    const current = data.connections.find((entry) => same(entry, ref));
    const next = { ...current, ...ref, ...change };
    file.write({
      ...data,
      connections: current
        ? data.connections.map((entry) => (entry === current ? next : entry))
        : [...data.connections, next],
    });
  }

  return {
    /** What was set for a Connection; nothing when nothing was. */
    of: (ref: ConnectionRef): AiConnectionSettings | undefined =>
      file.read().connections.find((entry) => same(entry, ref)),
    /** `tier`: the Connection's, as it is now; a `production` one keeps asking before writes. */
    change({ id, project, access, askBeforeWrites }: AiAccessChange, tier: Tier | undefined) {
      if (access !== undefined && !AI_ACCESS.includes(access)) {
        throw httpError(400, `access must be one of ${AI_ACCESS.join(', ')}`);
      }
      if (askBeforeWrites !== undefined && typeof askBeforeWrites !== 'boolean') {
        throw httpError(400, 'askBeforeWrites must be true or false');
      }
      if (tier === 'production' && askBeforeWrites === false) {
        throw httpError(400, 'A production connection always asks before writes');
      }
      set(
        { id, project },
        { ...(access !== undefined && { access }), ...(askBeforeWrites !== undefined && { askBeforeWrites }) },
      );
    },
    mask({ id, project, on, patterns }: AiMaskingChange) {
      if (typeof on !== 'boolean') throw httpError(400, 'on must be true or false');
      if (!Array.isArray(patterns) || !patterns.every((each) => typeof each === 'string')) {
        throw httpError(400, 'patterns must be a list of text');
      }
      set({ id, project }, { masking: { on, patterns: patterns.map((each) => each.trim()).filter(Boolean) } });
    },
    /** Whether the MCP tool of that name is on. */
    toolOn: (name: string): boolean => !(file.read().toolsOff ?? []).includes(name),
    /** Turns a tool on or off; the caller checks it is a tool. */
    turnTool(name: string, on: unknown) {
      if (typeof on !== 'boolean') throw httpError(400, 'on must be true or false');
      const data = file.read();
      const others = (data.toolsOff ?? []).filter((each) => each !== name);
      file.write({ ...data, toolsOff: on ? others : [...others, name] });
    },
    /** A Connection moved between a Project and this machine keeps what was decided for it. */
    moved(from: ConnectionRef, project: string | undefined) {
      const data = file.read();
      const entry = data.connections.find((entry) => same(entry, from));
      if (!entry) return;
      const next: AiConnectionSettings = { ...entry, project };
      if (project === undefined) delete next.project;
      file.write({ ...data, connections: data.connections.map((each) => (each === entry ? next : each)) });
    },
  };
}

export type AiSettings = ReturnType<typeof aiSettingsFile>;

/** Where the Store's Connections are read from. */
export interface StoreConnections {
  personal: () => Connection[];
  projects: () => string[];
  project: (path: string) => Connection[];
}

/**
 * Every Connection of the Store with its AI access in effect. What cannot be read is a problem beside the rest.
 * Only what is safe to show an AI client is taken from a Connection: no host, user, path or secret.
 */
export function aiConnections(store: StoreConnections, settings: AiSettings): AiConnectionList {
  const problems: string[] = [];
  const read = <T>(list: () => T[]): T[] => {
    try {
      return list();
    } catch (error) {
      problems.push((error as Error).message);
      return [];
    }
  };
  const entryOf = (connection: Connection, project?: string): AiConnection => {
    const ref = { id: connection.id, ...(project !== undefined && { project }) };
    const { tier, readOnly } = safetyOf(connection);
    const set = settings.of(ref);
    const access = set?.access ?? AI_ACCESS_DEFAULTS[tier];
    const askBeforeWrites = asksBeforeWrites(tier, set?.askBeforeWrites);
    const masking = set?.masking;
    return {
      ...ref,
      name: connection.name,
      engine: connection.engine,
      tier,
      access,
      readOnly,
      askBeforeWrites,
      ...(masking && { masking }),
    };
  };
  const connections = [
    ...read(store.personal).map((connection) => entryOf(connection)),
    ...read(store.projects).flatMap((path) => read(() => store.project(path)).map((each) => entryOf(each, path))),
  ];
  return { connections, ...(problems.length > 0 && { problems }) };
}
