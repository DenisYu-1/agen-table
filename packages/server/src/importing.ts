/** Offering Connections found in a Project's files for review, whatever kind of file they came from. */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type {
  Connection,
  ConnectionInput,
  ImportScan,
  ImportSkipped,
  PasswordOutcome,
  SavedConnection,
} from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { filesOf } from './allowedFiles.ts';
import type { connectionsFile } from './connections.ts';
import { httpError, readText } from './jsonFile.ts';
import { pathInside } from './projects.ts';

/** A Connection as a Project's files describe it, with paths on this machine. */
export interface Found {
  /** The files that say so. */
  source: string;
  connection: ConnectionInput;
  /** Stays on the server. */
  password?: string;
  note?: string;
}

export interface Scan {
  found: Found[];
  skipped: ImportSkipped[];
  /** Files that could not be read. */
  problems: string[];
}

/** Reads the Project's own files: undefined for one that is not there or not to be read, told in `problems`. */
export function projectReader(project: string, problems: string[]) {
  const root = realpathSync(project);
  return <T>(name: string, parse: (text: string) => T): T | undefined => {
    try {
      const path = realpathSync(join(root, name));
      // A link in a pulled repository must not bring in what another folder holds.
      if (pathInside(root, path) === undefined) {
        problems.push(`${name} is a link out of the Project and was not read.`);
        return undefined;
      }
      const text = readText(path);
      return text === undefined ? undefined : parse(text);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') problems.push((error as Error).message);
      return undefined;
    }
  };
}

const target = (connection: ConnectionInput) =>
  JSON.stringify(
    connection.engine === 'sqlite'
      ? [connection.file]
      : [
          // One protocol: a MariaDB server is often written down as MySQL.
          connection.engine === 'mariadb' ? 'mysql' : connection.engine,
          connection.host.toLowerCase(),
          connection.port,
          connection.user ?? '',
          connection.database ?? '',
          // Through a tunnel, the same host and port are another machine's.
          connection.sshHost?.toLowerCase() ?? '',
          connection.sshHost ? (connection.sshPort ?? 22) : '',
        ],
  );

/** Whether both go to the same database, as the same user. */
export const sameDatabase = (a: ConnectionInput, b: ConnectionInput) => target(a) === target(b);

/**
 * One thing to accept: where it was found, all it says and where the files it names lead, so that what was
 * reviewed is what gets saved.
 */
const keyOf = ({ source, connection }: Found) =>
  createHash('sha256')
    .update(JSON.stringify([source, connection, filesOf(connection)]))
    .digest('base64url');

type File = ReturnType<typeof connectionsFile>;

interface Places {
  personal: File;
  /** Throws for a Project that is not open. */
  projectFile: (project: unknown) => File;
  /** Puts the secrets of a new Connection where secrets go. `project`: where it was saved, if in one. */
  keepSecrets: (
    saved: Connection,
    project: unknown,
    secrets: { password: string | undefined; sshSecret: string | undefined },
  ) => Promise<SavedConnection>;
}

/** What is already saved on this machine or in the Project. A file that cannot be read has nothing to compare. */
function savedIn(files: File[]): Connection[] {
  return files.flatMap((file) => {
    try {
      return file.list();
    } catch {
      return [];
    }
  });
}

/** `GET` reviews what `scan` finds in an opened Project, and `POST` saves what was accepted of it. */
export function importRoutes(app: FastifyInstance, path: string, scan: (project: string) => Scan, places: Places) {
  const { personal, projectFile, keepSecrets } = places;
  /** The scan of an opened Project, each thing found with its key and whether it is saved already. */
  const reviewed = (project: unknown) => {
    const shared = projectFile(project);
    const { found, ...rest } = scan(project as string);
    const saved = savedIn([personal, shared]);
    const entries = found.map((entry) => ({
      ...entry,
      key: keyOf(entry),
      added: saved.some((connection) => sameDatabase(connection, entry.connection)),
    }));
    return { ...rest, shared, entries };
  };

  app.get<{ Querystring: { project?: string } }>(path, async (req): Promise<ImportScan> => {
    const { entries, skipped, problems } = reviewed(req.query.project);
    return {
      // Field by field: the password must not go along.
      candidates: entries.map(({ key, source, connection, password, added, note }) => {
        const files = filesOf(connection);
        return {
          key,
          source,
          connection,
          ...(files.length > 0 && { files }),
          ...(password !== undefined && { hasPassword: true as const }),
          ...(added && { added }),
          ...(note && { note }),
        };
      }),
      skipped,
      problems,
    };
  });

  app.post<{ Body: Record<string, unknown> }>(
    path,
    { schema: { body: { type: 'object' } } },
    async (req): Promise<PasswordOutcome> => {
      const { project, accept } = req.body;
      const chosen = (Array.isArray(accept) ? accept : [undefined]).map((one: unknown) => {
        const { key, inProject } = (one ?? {}) as Record<string, unknown>;
        if (typeof key !== 'string' || typeof inProject !== 'boolean') {
          throw httpError(400, 'accept must list the key and inProject of each connection to be saved');
        }
        return { key, inProject };
      });
      const { shared, entries } = reviewed(project);
      // All are checked, and the files read, before the first one is written.
      const writes = chosen.map(({ key, inProject }) => {
        const entry = entries.find((candidate) => candidate.key === key);
        if (!entry || entry.added) {
          throw httpError(409, 'The files or the saved connections have changed. Review them again.');
        }
        const file = inProject ? shared : personal;
        file.list();
        return { file, entry, savedIn: inProject ? project : undefined };
      });
      let passwordProblem: string | undefined;
      for (const { file, entry, savedIn } of writes) {
        const secrets = { password: entry.password, sshSecret: undefined };
        const kept = await keepSecrets(file.create(entry.connection), savedIn, secrets);
        passwordProblem ??= kept.passwordProblem;
      }
      return passwordProblem ? { passwordProblem } : {};
    },
  );
}
