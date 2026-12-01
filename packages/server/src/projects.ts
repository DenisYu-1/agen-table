import { statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { connectionsFile, type FilePaths } from './connections.ts';
import { httpError, newerVersionError, readText, writeJson } from './jsonFile.ts';

const VERSION = 1;

const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** `path` as seen from `folder`, with `/` on every system, or undefined when it is not inside. */
export function within(folder: string, path: string): string | undefined {
  const rest = relative(folder, path);
  if (!rest || rest === '..' || rest.startsWith(`..${sep}`) || isAbsolute(rest)) return undefined;
  return rest.split(sep).join('/');
}

/**
 * A Project file is shared, so it names nothing of this machine's where that can be helped: a path inside the
 * Project is written relative to it, and one inside the home folder as `~/…`.
 */
function projectPaths(project: string, home: string): FilePaths {
  return {
    stored(path) {
      if (!isAbsolute(path)) return path;
      const inHome = within(home, path);
      return within(project, path) ?? (inHome === undefined ? path : `~/${inHome}`);
    },
    local: (path) => (path.startsWith('~/') ? join(home, path.slice(2)) : resolve(project, path)),
  };
}

/** The Projects opened in this install, remembered in its data folder, and the Connections file of each. */
export function projectsIn(dataDir: string, homeDir: string, projectFolder: string) {
  const remembered = join(dataDir, 'projects.json');
  const stored = (): { version?: number; projects: string[] } => {
    const text = readText(remembered);
    if (text === undefined) return { projects: [] };
    let data: Record<string, unknown> | null = null;
    try {
      data = JSON.parse(text) as Record<string, unknown> | null;
    } catch {
      // Reported below.
    }
    const { version, projects } = data ?? {};
    if (!Number.isInteger(version) || !Array.isArray(projects) || !projects.every((path) => typeof path === 'string')) {
      throw httpError(409, `${remembered} is not valid and was left as it is`);
    }
    return { ...data, version: version as number, projects };
  };
  const save = (data: ReturnType<typeof stored>, projects: string[]) => {
    if ((data.version ?? VERSION) > VERSION) throw newerVersionError(remembered);
    writeJson(remembered, { ...data, version: VERSION, projects });
  };
  const fileOf = (project: string, folder = projectFolder) => join(project, folder, 'datasources.json');

  return {
    list: () => stored().projects,
    fileOf,
    /** Remembers the folder, and answers the path it is known by from now on. */
    open(typed: unknown): string {
      const full = typeof typed === 'string' && typed.startsWith('~/') ? join(homeDir, typed.slice(2)) : typed;
      if (typeof full !== 'string' || !isAbsolute(full)) {
        throw httpError(400, 'A Project is opened by the full path of its folder');
      }
      const path = resolve(full);
      if (!isFolder(path)) throw httpError(400, `There is no folder ${path}`);
      const data = stored();
      if (!data.projects.includes(path)) save(data, [...data.projects, path]);
      return path;
    },
    close(path: unknown) {
      const data = stored();
      save(data, data.projects.filter((project) => project !== path));
    },
    /**
     * The Connections file of an opened Project. No other folder is read or written. `folder`: another
     * install's name for its own inside the Project.
     */
    file(project: unknown, folder = projectFolder) {
      if (typeof project !== 'string') throw httpError(400, 'project must be text');
      if (!stored().projects.includes(project)) throw httpError(404, `The Project ${project} is not open`);
      // Or writing would make the folder of a Project that was moved or deleted.
      if (!isFolder(project)) throw httpError(409, `There is no folder ${project}; was it moved or deleted?`);
      // Others who share the Project's folder are to read what is made in it.
      return connectionsFile(fileOf(project, folder), projectPaths(project, homeDir), 0o777);
    },
  };
}
