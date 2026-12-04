/**
 * `GET`/`POST /api/schema/file`: a schema change as a file in a Project, in the format asked for.
 *
 * A `FileGenerator` (`fileGenerator.ts`) says where a change's file goes and what it holds; `GENERATORS` has one for
 * each of `FILE_FORMATS`. The folder and pattern a Project chose are remembered for each format.
 */
import { API_PATHS } from '@agentable/shared';
import {
  DEFAULT_FORMAT,
  FILE_FORMATS,
  isProblem,
  safeFolder,
  type FileFormat,
  type SqlFileRequest as Request,
  type SqlFileResult,
  type SqlFileSettings,
} from '@agentable/shared/sqlFile';
import type { FastifyInstance } from 'fastify';
import { plainSql, type FileGenerator } from './fileGenerator.ts';
import { doctrine } from './doctrineMigration.ts';
import { laravel } from './laravelMigration.ts';
import { versionedFile } from './jsonFile.ts';
import { projectFolder } from './projectFiles.ts';
import type { projectsIn } from './projects.ts';

/** Every format, by its id in `FILE_FORMATS`; a format missing here does not compile. */
export const GENERATORS: Record<FileFormat, FileGenerator> = { sql: plainSql, laravel, doctrine };

/** The file of `sqlFileSettingsIn`, in the data folder. */
export const SQL_FILES = 'sql-files.json';

/**
 * What each Project's user chose, in the data folder: it names a place to write to, so no shared file holds it.
 * Besides a folder and pattern for each format, the format the Project's last file was made in: the Project's
 * generator, which an AI client's proposed Migration is written with.
 */
export function sqlFileSettingsIn(path: string) {
  const file = versionedFile<{
    version: number;
    projects: Record<string, SqlFileSettings>;
    formats?: Record<string, FileFormat>;
  }>(
    path,
    () => ({ version: 1, projects: {} }),
    ({ projects }) =>
      typeof projects === 'object' &&
      projects !== null &&
      Object.values(projects).every((one) => typeof one?.folder === 'string' && typeof one?.pattern === 'string'),
  );
  // Plain SQL keeps the key it always had; another format is kept beside it.
  const keyOf = (project: string, format: FileFormat) => (format === DEFAULT_FORMAT ? project : `${project}\0${format}`);
  return {
    get: (project: string, format: FileFormat = DEFAULT_FORMAT): SqlFileSettings =>
      file.read().projects[keyOf(project, format)] ?? GENERATORS[format].defaults,
    set(project: string, { folder, pattern }: SqlFileSettings, format: FileFormat = DEFAULT_FORMAT) {
      const data = file.read();
      file.write({
        ...data,
        projects: { ...data.projects, [keyOf(project, format)]: { folder, pattern } },
        formats: { ...data.formats, [project]: format },
      });
    },
    /**
     * The format the Project's last file was made in; before one is made, the only format that has a folder set
     * for the Project; else plain SQL.
     */
    format(project: string): FileFormat {
      const data = file.read();
      const last = data.formats?.[project];
      if (last !== undefined && last in GENERATORS) return last;
      const set = FILE_FORMATS.filter(({ id }) => keyOf(project, id) in data.projects);
      return set.length === 1 ? set[0]!.id : DEFAULT_FORMAT;
    },
  };
}

/** Where the change's file goes, and with `create` makes it. Nothing is written for a problem. */
export function writeSqlFile(
  generator: FileGenerator,
  project: string,
  request: Pick<Request, 'table' | 'statements' | 'folder' | 'pattern' | 'create' | 'change'>,
  now = new Date(),
): SqlFileResult {
  if (!request.statements.length) return { problem: 'There are no changes to write' };
  const { folder, pattern } = request;
  // An unsafe folder is refused by `place` before it asks for the names in it.
  const placed = generator.place({ folder, pattern }, { table: request.table, now }, (at) => projectFolder(project, at).names());
  if (isProblem(placed)) return placed;
  // Made before the folder is touched: a format that cannot be made writes nothing.
  const text = generator.text({ statements: request.statements, now, ...(request.change && { change: request.change }) });
  if (typeof text !== 'string') return text;
  const where = projectFolder(project, placed.folder);
  const path = where.pathOf(placed.name);
  const relative = [placed.folder, placed.name].filter(Boolean).join('/');
  if (!request.create) return { path, relative, ...(where.names().includes(placed.name) && { exists: true as const }) };
  const made = where.create(placed.name, text);
  return made.exists ? { path, relative, exists: true } : { path, relative, created: true };
}

export function schemaFileRoutes(
  app: FastifyInstance,
  { settingsFile, projects }: { settingsFile: string; projects: ReturnType<typeof projectsIn> },
) {
  const settings = sqlFileSettingsIn(settingsFile);
  const text = { type: 'string' };
  const formats = { type: 'string', enum: FILE_FORMATS.map(({ id }) => id) };
  app.get<{ Querystring: { project?: string; format?: FileFormat } }>(
    API_PATHS.schemaFile,
    { schema: { querystring: { type: 'object', properties: { project: text, format: formats } } } },
    async (req): Promise<SqlFileSettings> => {
      const { project, format } = req.query;
      projects.file(project);
      return settings.get(project as string, format);
    },
  );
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
            format: formats,
            change: { type: 'object' },
            statements: { type: 'array', items: text },
          },
        },
      },
    },
    async (req): Promise<SqlFileResult> => {
      const { project } = req.body;
      // Refuses a Project that is not open, or gone from its place.
      projects.file(project);
      const format = req.body.format ?? DEFAULT_FORMAT;
      const result = writeSqlFile(GENERATORS[format], project, req.body);
      if (result.created) {
        settings.set(project, { folder: safeFolderOf(req.body.folder), pattern: req.body.pattern }, format);
      }
      return result;
    },
  );
}

const safeFolderOf = (typed: string) => (safeFolder(typed) as { folder: string }).folder;
