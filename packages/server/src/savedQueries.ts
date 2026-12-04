/**
 * Saved queries are `.sql` files: the user's own in `queries/` of the data folder, a Project's in `queries/`
 * of the Store's folder there. The file's name is the query's name.
 */
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  API_PATHS,
  type SavedQuery,
  type SavedQueryList,
  type SavedQueryRef,
  type SavedQuerySummary,
  type SaveQueryResult,
} from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { httpError, MAX_BYTES, readText } from './jsonFile.ts';
import type { projectsIn } from './projects.ts';

const EXTENSION = '.sql';
/** How much of a file is read for its line in the list. */
const PREVIEW_BYTES = 400;
/** A file name may be 255 bytes long, and more is added to the query's name than `.sql`. */
const NAME_BYTES = 200;
/** A body carries the text with its quotes and line breaks escaped. */
const BODY_LIMIT = 6 * MAX_BYTES;
const statsOf = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** One file in the folder and no other: nothing that leads out of it, and not a hidden one. */
const isFileName = (name: string) => name !== '' && !/^\.|[/\\\0]/.test(name);

/** A name to save under has to do on every system, as a Project's files are shared: not what Windows refuses. */
const canBeSaved = (name: string) =>
  isFileName(name) &&
  // eslint-disable-next-line no-control-regex
  !/[\x00-\x1f<>:"|?*]|^ |[. ]$/.test(name) &&
  !/^(con|prn|aux|nul|com\d|lpt\d) *(\.|$)/i.test(name) &&
  Buffer.byteLength(name) <= NAME_BYTES;

function preview(path: string): string {
  const start = Buffer.alloc(PREVIEW_BYTES);
  const file = openSync(path, 'r');
  try {
    return start.toString('utf8', 0, readSync(file, start)).replace(/\s+/g, ' ').trim();
  } finally {
    closeSync(file);
  }
}

const badName = (name: string) => httpError(400, `A saved query cannot be named ${JSON.stringify(name)}`);

/**
 * The Saved queries of one folder: `root`, and the `parts` that lead down from it. A `shared` one is a
 * Project's: what is in it may come from others.
 */
export function queriesFolder(root: string, parts: string[], shared: boolean) {
  const folder = join(root, ...parts);
  /** A pulled link could lead anywhere, to be read from or written into. */
  const checkWay = () => {
    if (!shared) return;
    parts.forEach((_, at) => {
      const path = join(root, ...parts.slice(0, at + 1));
      if (statsOf(path)?.isSymbolicLink()) throw httpError(409, `${path} is a link, which is not followed`);
    });
  };
  const fileOf = (name: string) => {
    if (!isFileName(name)) throw badName(name);
    checkWay();
    return join(folder, `${name}${EXTENSION}`);
  };

  /** Written aside and moved into place, as the other files are. */
  const replaceFile = (path: string, text: string) => {
    rmSync(`${path}.tmp`, { force: true });
    writeFileSync(`${path}.tmp`, text, { flag: 'wx' });
    renameSync(`${path}.tmp`, path);
  };

  return {
    /** The names of the queries there are, in order. */
    names(): string[] {
      checkWay();
      let entries;
      try {
        entries = readdirSync(folder, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(EXTENSION))
        .map((entry) => entry.name.slice(0, -EXTENSION.length))
        .filter(isFileName)
        .sort((one, other) => one.localeCompare(other));
    },
    list(): { name: string; sql: string }[] {
      return this.names().map((name) => ({ name, sql: preview(fileOf(name)) }));
    },
    /** The query's text, or undefined when there is no such query. */
    read(name: string): string | undefined {
      const path = fileOf(name);
      return statsOf(path)?.isFile() ? readText(path) : undefined;
    },
    write(name: string, text: string, overwrite: boolean): SaveQueryResult {
      if (!canBeSaved(name)) throw badName(name);
      if (Buffer.byteLength(text) > MAX_BYTES) throw httpError(413, 'The query is too large to be saved');
      const path = fileOf(name);
      mkdirSync(folder, { recursive: true, mode: shared ? 0o777 : 0o700 });
      if (!overwrite) {
        try {
          writeFileSync(path, text, { flag: 'wx' });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { file: path, exists: true };
          throw error;
        }
        return { file: path };
      }
      replaceFile(path, text);
      return { file: path };
    },
    /** New text for a query that is there. Its name stays, also one that `write` would not give. */
    replace(name: string, text: string) {
      replaceFile(fileOf(name), text);
    },
    remove(name: string) {
      rmSync(fileOf(name), { force: true });
    },
  };
}

interface Deps {
  dataDir: string;
  projects: ReturnType<typeof projectsIn>;
  /** This Store's folder inside a Project. */
  projectFolder: string;
}

/** The Saved queries of this install: the user's own, and each opened Project's. */
export function savedQueriesIn({ dataDir, projects, projectFolder }: Deps) {
  /** The folder a Saved query is in: an opened Project's, or with none named the user's own. */
  function folderOf(project: unknown) {
    if (project === undefined) return queriesFolder(dataDir, ['queries'], false);
    // Refuses a Project that is not open.
    projects.file(project);
    return queriesFolder(project as string, [projectFolder, 'queries'], true);
  }

  return {
    folderOf,
    list(): SavedQueryList {
      const queries: SavedQuerySummary[] = [];
      const problems: string[] = [];
      const attempt = (run: () => void) => {
        try {
          run();
        } catch (error) {
          problems.push((error as Error).message);
        }
      };
      const add = (project?: string) =>
        attempt(() => {
          const found = folderOf(project).list();
          queries.push(...found.map(({ name, sql }) => ({ name, ...(project !== undefined && { project }), sql })));
        });
      add();
      attempt(() => projects.list().forEach(add));
      return { queries, problems };
    },
    /** The query's text, or undefined when there is no such query. */
    read: ({ name, project }: SavedQueryRef): string | undefined => folderOf(project).read(name),
  };
}

export function savedQueryRoutes(app: FastifyInstance, deps: Deps) {
  const { folderOf, list } = savedQueriesIn(deps);

  app.get<{ Querystring: Partial<SavedQueryRef> }>(
    API_PATHS.savedQueries,
    async (req): Promise<SavedQueryList | SavedQuery> => {
      const { name, project } = req.query;
      if (name === undefined) return list();
      if (typeof name !== 'string') throw httpError(400, 'name must be text');
      const text = folderOf(project).read(name);
      if (text === undefined) throw httpError(404, `There is no saved query ${JSON.stringify(name)}`);
      return { name, ...(project !== undefined && { project }), text };
    },
  );
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.savedQueries,
    { schema: { body: { type: 'object' } }, bodyLimit: BODY_LIMIT },
    async (req): Promise<SaveQueryResult> => {
      const { name, project, text, overwrite } = req.body;
      if (typeof name !== 'string' || typeof text !== 'string') throw httpError(400, 'name and text must be text');
      return folderOf(project).write(name, text, overwrite === true);
    },
  );
}
