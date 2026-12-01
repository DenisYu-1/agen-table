import { join } from 'node:path';
import { LAYOUTS, type ConnectionRef, type HomeChange, type HomeEntry, type HomeState } from '@agentable/shared';
import { newerVersionError, readText, writeJson } from './jsonFile.ts';

const VERSION = 1;

/**
 * `<dataDir>/home.json`: what this install's user chose on the home page. It is apart from the Connections,
 * so that none of it reaches a Project file.
 */
export function homeFile(dataDir: string, projectFolder: string) {
  const path = join(dataDir, 'home.json');

  /** A missing or damaged file counts as empty; one that cannot be read throws. */
  const stored = (): Record<string, unknown> & { connections: HomeEntry[] } => {
    let data: Record<string, unknown> = {};
    const text = readText(path);
    try {
      if (text !== undefined) data = { ...(JSON.parse(text) as object) };
    } catch {
      // Nothing here that cannot be chosen again.
    }
    const connections = Array.isArray(data.connections) ? data.connections : [];
    return { ...data, connections: connections.filter((entry) => typeof entry?.id === 'string') };
  };

  const toState = (data: ReturnType<typeof stored>): HomeState => ({
    layout: LAYOUTS.find((layout) => layout === data.layout) ?? 'cards',
    connections: data.connections,
    personalFile: join(dataDir, 'connections.json'),
    projectFile: `${projectFolder}/datasources.json`,
  });

  const save = (data: ReturnType<typeof stored>) => {
    if (typeof data.version === 'number' && data.version > VERSION) throw newerVersionError(path);
    writeJson(path, { ...data, version: VERSION });
    return toState(data);
  };

  const same = (a: ConnectionRef, b: ConnectionRef) => a.id === b.id && a.project === b.project;

  return {
    read: () => toState(stored()),
    change({ layout, connection, pinned, tested, serverVersion }: HomeChange) {
      const data = stored();
      if (layout) data.layout = layout;
      if (connection) {
        const { id, project } = connection;
        let entry = data.connections.find((entry) => same(entry, connection));
        if (!entry) data.connections.push((entry = { id, ...(project !== undefined && { project }) }));
        if (pinned === true) entry.pinned = true;
        if (pinned === false) delete entry.pinned;
        if (tested) {
          entry.testedAt = new Date().toISOString();
          // The one of this test, or none: an earlier one may be another server's.
          entry.serverVersion = serverVersion;
        }
      }
      return save(data);
    },
    /** A Connection moved between a Project and this machine keeps what was chosen for it. */
    moved(from: ConnectionRef, project: string | undefined) {
      const data = stored();
      const entry = data.connections.find((entry) => same(entry, from));
      if (!entry) return;
      entry.project = project;
      save(data);
    },
  };
}
