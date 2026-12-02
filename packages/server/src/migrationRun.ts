/**
 * `GET`/`PUT`/`POST /api/schema/run`: run a new Migration with the Project's own command.
 *
 * The command is kept in `<dataDir>/run-commands.json`, keyed by the Project, and nowhere else: no file of the
 * Project is read for it, so a pulled repository cannot choose what runs. It is run without a shell (the words are
 * split by `argvOf`), in the Project's folder, and only if the request holds the very command that is stored: the
 * client shows it and asks first. Only `local` and `test` Connections are offered a run, and the server holds to it.
 */
import { spawn } from 'node:child_process';
import { API_PATHS } from '@agentable/shared';
import {
  argvOf,
  canRunMigration,
  type MigrationRunRequest,
  type MigrationRunResult,
  type MigrationRunSettings,
} from '@agentable/shared/migrationRun';
import { isProblem } from '@agentable/shared/sqlFile';
import type { ConnectionInput, ConnectionRef } from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { httpError, versionedFile } from './jsonFile.ts';
import type { projectsIn } from './projects.ts';

/** A command is a line or two; far more is not one. */
const MAX_COMMAND = 2000;
/** What of the output is kept; the end, where a failure is. */
const MAX_OUTPUT = 200_000;
const TIMEOUT_MS = 10 * 60_000;

export function runCommandsIn(path: string) {
  const file = versionedFile<{ version: number; projects: Record<string, string> }>(
    path,
    () => ({ version: 1, projects: {} }),
    ({ projects }) => typeof projects === 'object' && projects !== null && Object.values(projects).every((one) => typeof one === 'string'),
  );
  return {
    get: (project: string) => file.read().projects[project] ?? '',
    set(project: string, command: string) {
      const data = file.read();
      const others = Object.fromEntries(Object.entries(data.projects).filter(([key]) => key !== project));
      file.write({ ...data, projects: command ? { ...others, [project]: command } : others });
    },
  };
}

/** Runs the words in the folder, with no shell; never rejects. */
export function runIn(cwd: string, argv: string[], timeoutMs = TIMEOUT_MS): Promise<MigrationRunResult> {
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const finish = (result: Omit<MigrationRunResult, 'argv' | 'output'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ argv, output: output.length > MAX_OUTPUT ? `... (cut)\n${output.slice(-MAX_OUTPUT)}` : output, ...result });
    };
    const child = spawn(argv[0]!, argv.slice(1), { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      finish({ exitCode: null, problem: `It did not finish in ${timeoutMs / 60_000} minutes and was stopped` });
    }, timeoutMs);
    const take = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      // Not kept whole: a chatty command must not fill the memory.
      if (output.length > MAX_OUTPUT * 2) output = output.slice(-MAX_OUTPUT);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (error) => finish({ exitCode: null, problem: `${argv[0]} did not start: ${error.message}` }));
    child.on('close', (code, signal) =>
      finish(code === null ? { exitCode: null, problem: `It was stopped by ${signal}` } : { exitCode: code }),
    );
  });
}

export function migrationRunRoutes(
  app: FastifyInstance,
  {
    commandsFile,
    projects,
    connectionOf,
  }: {
    commandsFile: string;
    projects: ReturnType<typeof projectsIn>;
    connectionOf: (ref: ConnectionRef) => ConnectionInput | undefined;
  },
) {
  const commands = runCommandsIn(commandsFile);
  const text = { type: 'string' };
  const tierOf = (project: string, id: string) => {
    projects.file(project);
    const found = connectionOf({ id, project });
    if (!found) throw httpError(404, 'There is no such connection in the Project');
    return found.tier;
  };
  app.get<{ Querystring: { project?: string; id?: string } }>(
    API_PATHS.schemaRun,
    { schema: { querystring: { type: 'object', required: ['project', 'id'], properties: { project: text, id: text } } } },
    async (req): Promise<MigrationRunSettings> => {
      const { project, id } = req.query as { project: string; id: string };
      return { command: commands.get(project), offered: canRunMigration(tierOf(project, id)) };
    },
  );
  app.put<{ Body: { project: string; command: string } }>(
    API_PATHS.schemaRun,
    {
      schema: {
        body: { type: 'object', required: ['project', 'command'], properties: { project: text, command: { type: 'string', maxLength: MAX_COMMAND } } },
      },
    },
    async (req) => {
      const { project } = req.body;
      projects.file(project);
      const command = req.body.command.trim();
      if (command) {
        const argv = argvOf(command);
        if (isProblem(argv)) throw httpError(400, argv.problem);
      }
      commands.set(project, command);
      return { command };
    },
  );
  app.post<{ Body: MigrationRunRequest }>(
    API_PATHS.schemaRun,
    {
      schema: {
        body: { type: 'object', required: ['project', 'id', 'command'], properties: { project: text, id: text, command: text } },
      },
    },
    async (req): Promise<MigrationRunResult> => {
      const { project, id, command } = req.body;
      if (!canRunMigration(tierOf(project, id))) throw httpError(403, 'A Migration is run only on a local or test connection');
      const stored = commands.get(project);
      if (!stored || command !== stored) throw httpError(409, 'That is not the stored command; it was not run');
      const argv = argvOf(stored);
      if (isProblem(argv)) throw httpError(400, argv.problem);
      return runIn(project, argv);
    },
  );
}
