import { join } from 'node:path';
import { allowedFilesIn } from './allowedFiles.ts';
import type { StoreConnections } from './aiSettings.ts';
import { connectionsFile } from './connections.ts';
import { knownHostsFile } from './knownHosts.ts';
import { projectsIn } from './projects.ts';

/**
 * The files of this install's Store in its data folder, as the app's handler and the MCP server both read them:
 * the Personal Connections, the opened Projects, trusted host keys and allowed files.
 */
export function storeFilesIn(dataDir: string, homeDir: string, projectFolder: string) {
  const personal = connectionsFile(join(dataDir, 'connections.json'));
  const projects = projectsIn(dataDir, homeDir, projectFolder);
  const connections: StoreConnections = {
    personal: personal.list,
    projects: projects.list,
    project: (path) => projects.file(path).list(),
  };
  return {
    personal,
    projects,
    /** The Connections file a request means: a Project's, or with none named the Personal one. */
    fileOf: (project: unknown) => (project === undefined ? personal : projects.file(project)),
    /** Every Connection of the Store, as `aiConnections` reads them. */
    connections,
    knownHosts: knownHostsFile(join(dataDir, 'known-hosts.json')),
    allowedFiles: allowedFilesIn(join(dataDir, 'allowed-files.json')),
  };
}
