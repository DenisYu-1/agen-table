import { API_PATHS, type ConsoleRunResult, type ConnectionRef, type RunOutcome } from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { leadingTo, type ExplorerDependencies } from './explorer.ts';
import { httpError } from './jsonFile.ts';
import { reason, type Opened } from './openSession.ts';

/** How much SQL one run may carry: a dump pasted into a Console is more than Fastify takes by itself. */
const SQL_LIMIT = 16 * 1024 * 1024;

/** One Console's session, from the moment it is being opened. */
interface Own {
  /** The Connection it is of, and how that led there when it was opened: see `leadingTo`. */
  of: string;
  opening: Promise<Opened & { serverVersion?: string }>;
  /** There once it is open. */
  lost?: () => boolean;
}

/** The Consoles' sessions: one of its own for each, opened by its first run. */
export function consoleRoutes(app: FastifyInstance, dependencies: ExplorerDependencies) {
  const { sessions, connectionOf, answersIn } = dependencies;
  const open = new Map<string, Own>();

  const drop = (id: string) => {
    const own = open.get(id);
    open.delete(id);
    // One still on its way is closed when it arrives; one that fails has nothing to close.
    own?.opening.then(
      ({ session }) => session?.close(),
      () => {},
    );
  };

  /** The Console's session, opened if there is none that still serves. */
  function sessionOf(id: string, ref: ConnectionRef, body: Record<string, unknown>): { own: Own; opens: boolean } {
    let target;
    try {
      target = connectionOf(ref);
    } catch (error) {
      // Its file cannot be read, or its Project was closed.
      drop(id);
      throw error;
    }
    const of = JSON.stringify([ref.id, ref.project ?? '', leadingTo(target)]);
    const there = open.get(id);
    if (there?.of === of && !there.lost?.()) return { own: there, opens: false };
    drop(id);
    const own = { of } as Own;
    own.opening = (async () => {
      const opened = await sessions.open(ref, answersIn(body));
      if (!opened.session) return opened;
      try {
        const serverVersion = await opened.session.serverVersion();
        own.lost = opened.session.lost;
        return { ...opened, serverVersion };
      } catch (error) {
        void opened.session.close();
        throw error;
      }
    })();
    open.set(id, own);
    return { own, opens: true };
  }

  const text = { type: 'string' };
  const run = {
    type: 'object',
    required: ['console', 'id', 'sql'],
    // Checked below as well: the body is not coerced, so a number is not the id that reads the same.
    properties: { console: {}, id: {}, project: {}, sql: {} },
  };
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.consoleRun,
    { schema: { body: run }, bodyLimit: SQL_LIMIT },
    async (req): Promise<ConsoleRunResult> => {
      const { console: id, id: connection, project, sql } = req.body;
      for (const value of [id, connection, sql, project ?? '']) {
        if (typeof value !== 'string') throw httpError(400, 'console, id, project and sql must be text');
      }
      const ref = { id: connection as string, ...(project !== undefined && { project: project as string }) };
      const { own, opens } = sessionOf(id as string, ref, req.body);
      let opened;
      try {
        opened = await own.opening;
      } catch (error) {
        if (open.get(id as string) === own) open.delete(id as string);
        throw error;
      }
      // Closed meanwhile: there is nobody to answer.
      if (open.get(id as string) !== own) return {};
      if (!opened.session) {
        open.delete(id as string);
        return opened.asked;
      }
      const { session, serverVersion } = opened;
      // Said once, by the run that opened the session.
      const passwordProblem = opens ? opened.passwordProblem : undefined;
      const started = performance.now();
      const done = <T>(result: T) => ({ ...result, ms: Math.round(performance.now() - started) });
      let outcome: RunOutcome;
      try {
        outcome = done(await session.run(sql as string));
      } catch (error) {
        outcome = done({ error: reason(error) });
      }
      return { serverVersion, outcome, ...(passwordProblem && { passwordProblem }) };
    },
  );
  app.delete<{ Querystring: { console: string } }>(
    API_PATHS.consoles,
    { schema: { querystring: { type: 'object', required: ['console'], properties: { console: text } } } },
    async (req) => {
      drop(req.query.console);
      return {};
    },
  );
}
