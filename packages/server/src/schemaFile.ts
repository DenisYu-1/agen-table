/**
 * `GET`/`POST /api/schema/file`: the SQL of a schema change as a file in a Project.
 *
 * A `FileGenerator` says where a change's file goes and what it holds; `plainSql` is the one that writes the
 * statements as they are. Other formats (Migrations) are further generators behind the same `place` and `text`.
 */
import { API_PATHS } from '@agentable/shared';
import {
  DEFAULT_SQL_FILE,
  fileNameOf,
  isProblem,
  nameOfChange,
  nextSequence,
  safeFolder,
  sqlFileText,
  type Checked,
  type SqlFileRequest as Request,
  type SqlFileResult,
  type SqlFileSettings,
} from '@agentable/shared/sqlFile';
import type { FastifyInstance } from 'fastify';
import { versionedFile } from './jsonFile.ts';
import { projectFolder } from './projectFiles.ts';
import type { projectsIn } from './projects.ts';

/** What a generator is asked to place: the change, and when. */
export interface Change {
  table: string;
  now: Date;
}

/** One output format of a schema change. */
export interface FileGenerator<S = SqlFileSettings> {
  /** Where the file goes (`folder` is as `safeFolder` keeps it) and its name; `existing` lists a folder's names. */
  place(settings: S, change: Change, existing: (folder: string) => string[]): Checked<{ folder: string; name: string }>;
  /** What the file holds. */
  text(statements: readonly string[]): string;
}

export const plainSql: FileGenerator = {
  place({ folder, pattern }, { table, now }, existing) {
    const kept = safeFolder(folder);
    if (isProblem(kept)) return kept;
    const named = fileNameOf(pattern, {
      now,
      sequence: nextSequence(pattern, existing(kept.folder)),
      name: nameOfChange(table),
    });
    return isProblem(named) ? named : { folder: kept.folder, name: named.name };
  },
  text: sqlFileText,
};

/** What each Project's user chose, in the data folder: it names a place to write to, so no shared file holds it. */
export function sqlFileSettingsIn(path: string) {
  const file = versionedFile<{ version: number; projects: Record<string, SqlFileSettings> }>(
    path,
    () => ({ version: 1, projects: {} }),
    ({ projects }) =>
      typeof projects === 'object' &&
      projects !== null &&
      Object.values(projects).every((one) => typeof one?.folder === 'string' && typeof one?.pattern === 'string'),
  );
  return {
    get: (project: string): SqlFileSettings => file.read().projects[project] ?? DEFAULT_SQL_FILE,
    set(project: string, { folder, pattern }: SqlFileSettings) {
      const data = file.read();
      file.write({ ...data, projects: { ...data.projects, [project]: { folder, pattern } } });
    },
  };
}

/** Where the change's file goes, and with `create` makes it. Nothing is written for a problem. */
export function writeSqlFile(
  generator: FileGenerator,
  project: string,
  request: Pick<Request, 'table' | 'statements' | 'folder' | 'pattern' | 'create'>,
  now = new Date(),
): SqlFileResult {
  if (!request.statements.length) return { problem: 'There are no changes to write' };
  const { folder, pattern } = request;
  // An unsafe folder is refused by `place` before it asks for the names in it.
  const placed = generator.place({ folder, pattern }, { table: request.table, now }, (at) => projectFolder(project, at).names());
  if (isProblem(placed)) return placed;
  const where = projectFolder(project, placed.folder);
  const path = where.pathOf(placed.name);
  const relative = [placed.folder, placed.name].filter(Boolean).join('/');
  if (!request.create) return { path, relative, ...(where.names().includes(placed.name) && { exists: true as const }) };
  const made = where.create(placed.name, generator.text(request.statements));
  return made.exists ? { path, relative, exists: true } : { path, relative, created: true };
}

export function schemaFileRoutes(
  app: FastifyInstance,
  { settingsFile, projects }: { settingsFile: string; projects: ReturnType<typeof projectsIn> },
) {
  const settings = sqlFileSettingsIn(settingsFile);
  const text = { type: 'string' };
  app.get<{ Querystring: { project?: string } }>(API_PATHS.schemaFile, async (req): Promise<SqlFileSettings> => {
    const { project } = req.query;
    projects.file(project);
    return settings.get(project as string);
  });
  app.post<{ Body: Request }>(
    API_PATHS.schemaFile,
    {
      schema: {
        body: {
          type: 'object',
          required: ['project', 'table', 'statements', 'folder', 'pattern'],
          properties: {
            project: text,
            table: text,
            folder: text,
            pattern: text,
            create: { const: true },
            statements: { type: 'array', items: text },
          },
        },
      },
    },
    async (req): Promise<SqlFileResult> => {
      const { project } = req.body;
      // Refuses a Project that is not open, or gone from its place.
      projects.file(project);
      const result = writeSqlFile(plainSql, project, req.body);
      if (result.created) settings.set(project, { folder: safeFolderOf(req.body.folder), pattern: req.body.pattern });
      return result;
    },
  );
}

const safeFolderOf = (typed: string) => (safeFolder(typed) as { folder: string }).folder;
