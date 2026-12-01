import {
  API_PATHS,
  type ConsoleExplainResult,
  type ConsoleRunResult,
  type ConnectionInput,
  type ConnectionRef,
  type Engine,
  type RunOutcome,
} from '@agentable/shared';
import { splitStatements } from '@agentable/shared/sql';
import type { FastifyInstance } from 'fastify';
import { leadingTo, type ExplorerDependencies } from './explorer.ts';
import { isCancellation, type History } from './history.ts';
import { httpError } from './jsonFile.ts';
import { reason, type Opened } from './openSession.ts';

/** How much SQL one run may carry: a dump pasted into a Console is more than Fastify takes by itself. */
const SQL_LIMIT = 16 * 1024 * 1024;

/** One Console's session, from the moment it is being opened. */
interface Own {
  /** The Connection it is of, and how that led there when it was opened: see `leadingTo`. */
  of: string;
  opening: Promise<Opened & { serverVersion?: string }>;
  engine: Engine;
  /** The Connection as it is saved now. */
  target: ConnectionInput;
  /** There once it is open. */
  lost?: () => boolean;
}

/** The Consoles' sessions: one of its own for each, opened by its first run. */
export function consoleRoutes(app: FastifyInstance, dependencies: ExplorerDependencies, history: History) {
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
    if (there?.of === of && !there.lost?.()) {
      there.target = target!;
      return { own: there, opens: false };
    }
    drop(id);
    // Without a target, opening says what is wrong.
    const own = { of, engine: target?.engine, target } as Own;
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

  /** The Console, Connection and SQL a body names. */
  function sentIn(body: Record<string, unknown>) {
    const { console: id, id: connection, project, sql, delimiter = ';' } = body;
    for (const value of [id, connection, sql, project ?? '']) {
      if (typeof value !== 'string') throw httpError(400, 'console, id, project and sql must be text');
    }
    if (typeof delimiter !== 'string' || !delimiter) throw httpError(400, 'delimiter must be text');
    const ref = { id: connection as string, ...(project !== undefined && { project: project as string }) };
    return { console: id as string, ref: ref as ConnectionRef, sql: sql as string, delimiter };
  }

  /** The Console's open session; without one, what is to be answered instead. */
  async function openedFor(id: string, ref: ConnectionRef, body: Record<string, unknown>) {
    const { own, opens } = sessionOf(id, ref, body);
    let opened;
    try {
      opened = await own.opening;
    } catch (error) {
      if (open.get(id) === own) open.delete(id);
      throw error;
    }
    // Closed meanwhile: there is nobody to answer.
    if (open.get(id) !== own) return { answer: {} };
    if (!opened.session) {
      open.delete(id);
      return { answer: opened.asked };
    }
    const { session, serverVersion } = opened;
    // Said once, by whatever opened the session.
    return { own, session, serverVersion, passwordProblem: opens ? opened.passwordProblem : undefined };
  }

  const text = { type: 'string' };
  const run = {
    type: 'object',
    required: ['console', 'id', 'sql'],
    // Checked below as well: the body is not coerced, so a number is not the id that reads the same.
    properties: { console: {}, id: {}, project: {}, sql: {}, delimiter: {} },
  };
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.consoleRun,
    { schema: { body: run }, bodyLimit: SQL_LIMIT },
    async (req): Promise<ConsoleRunResult> => {
      const { console: id, ref, sql, delimiter } = sentIn(req.body);
      const opened = await openedFor(id, ref, req.body);
      if (opened.answer) return opened.answer;
      const { own, session, serverVersion, passwordProblem } = opened;
      const statements = splitStatements(own.engine, sql, delimiter);
      const outcomes: RunOutcome[] = [];
      for (const { from, to, text } of statements) {
        // Closed meanwhile: the rest is not wanted.
        if (open.get(id) !== own) break;
        const started = performance.now();
        const done = <T>(result: T) => ({ from, to, ms: Math.round(performance.now() - started), ...result });
        const ran = { ref, target: own.target, sql: text };
        try {
          const outcome = done(await session.run(text));
          outcomes.push(outcome);
          history.record({ ...ran, outcome });
        } catch (error) {
          const { at } = error as { at?: number };
          const outcome = done({ error: reason(error), ...(at !== undefined && { at }) });
          outcomes.push(outcome);
          // Closing the Console stops what it runs.
          history.record({ ...ran, outcome, cancelled: open.get(id as string) !== own || isCancellation(error) });
          break;
        }
      }
      const notRun = statements.length - outcomes.length;
      return { serverVersion, outcomes, ...(notRun && { notRun }), ...(passwordProblem && { passwordProblem }) };
    },
  );
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.consoleExplain,
    { schema: { body: run }, bodyLimit: SQL_LIMIT },
    async (req): Promise<ConsoleExplainResult> => {
      const { console: id, ref, sql, delimiter } = sentIn(req.body);
      const opened = await openedFor(id, ref, req.body);
      if (opened.answer) return opened.answer;
      const { own, session, serverVersion, passwordProblem } = opened;
      const answer = { serverVersion, ...(passwordProblem && { passwordProblem }) };
      const statements = splitStatements(own.engine, sql, delimiter);
      if (statements.length !== 1) return { ...answer, failure: { error: 'Explain takes one statement' } };
      const { from, text } = statements[0]!;
      const started = performance.now();
      try {
        const plan = await session.explain(text);
        return { ...answer, plan, ms: Math.round(performance.now() - started) };
      } catch (error) {
        const { at } = error as { at?: number };
        return { ...answer, failure: { error: reason(error), ...(at !== undefined && { at: from + at }) } };
      }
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
