import { statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { connectionsFile, type FilePaths } from './connections.ts';
import { httpError, versionedFile } from './jsonFile.ts';

const VERSION = 1;

const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** `path` as seen from `folder`, with `/` on every system, or undefined when it is not inside. */
export function pathInside(folder: string, path: string): string | undefined {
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
      const inHome = pathInside(home, path);
      return pathInside(project, path) ?? (inHome === undefined ? path : `~/${inHome}`);
    },
    local: (path) => (path.startsWith('~/') ? join(home, path.slice(2)) : resolve(project, path)),
  };
}

/** The Projects opened in this install, remembered in its data folder, and the Connections file of each. */
export function projectsIn(dataDir: string, homeDir: string, projectFolder: string) {
  const remembered = join(dataDir, 'projects.json');
  const file = versionedFile<{ version: number; projects: string[] }>(
    remembered,
    () => ({ version: VERSION, projects: [] }),
    ({ version, projects }) =>
      Number.isInteger(version) && Array.isArray(projects) && projects.every((path) => typeof path === 'string'),
  );
  const fileOf = (project: string, folder = projectFolder) => join(project, folder, 'datasources.json');

  return {
    list: () => file.read().projects,
    fileOf,
    /**
     * Remembers the folder, and answers the path it is known by from now on. `allowed`: whether the host lets
     * this folder be opened (403 when not); asked with the path as it will be known.
     */
    async open(typed: unknown, allowed?: (folder: string) => boolean | Promise<boolean>): Promise<string> {
      const full = typeof typed === 'string' && typed.startsWith('~/') ? join(homeDir, typed.slice(2)) : typed;
      if (typeof full !== 'string' || !isAbsolute(full)) {
        throw httpError(400, 'A Project is opened by the full path of its folder');
      }
      const path = resolve(full);
      if (allowed && !(await allowed(path))) throw httpError(403, `${path} is not a Project this app may open`);
      if (!isFolder(path)) throw httpError(400, `There is no folder ${path}`);
      const data = file.read();
      if (!data.projects.includes(path)) file.write({ ...data, projects: [...data.projects, path] });
      return path;
    },
    close(path: unknown) {
      const data = file.read();
      file.write({ ...data, projects: data.projects.filter((project) => project !== path) });
    },
    /**
     * The Connections file of an opened Project. No other folder is read or written. `folder`: another
     * install's name for its own inside the Project.
     */
    file(project: unknown, folder = projectFolder) {
      if (typeof project !== 'string') throw httpError(400, 'project must be text');
      if (!file.read().projects.includes(project)) throw httpError(404, `The Project ${project} is not open`);
      // Or writing would make the folder of a Project that was moved or deleted.
      if (!isFolder(project)) throw httpError(409, `There is no folder ${project}; was it moved or deleted?`);
      // Others who share the Project's folder are to read what is made in it.
      return connectionsFile(fileOf(project, folder), projectPaths(project, homeDir), 0o777);
    },
  };
}
