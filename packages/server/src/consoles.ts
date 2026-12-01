import {
  API_PATHS,
  type ConsoleExplainResult,
  type ConsoleMoreResult,
  type ConsoleRunResult,
  type ConnectionInput,
  type ConnectionRef,
  type Engine,
  type RunOutcome,
} from '@agentable/shared';
import { classify, splitStatements } from '@agentable/shared/sql';
import type { FastifyInstance } from 'fastify';
import type { Session } from './drivers/driver.ts';
import { leadingTo, type ExplorerDependencies } from './explorer.ts';
import { isCancellation, type History } from './history.ts';
import { httpError } from './jsonFile.ts';
import { reason, type Opened } from './openSession.ts';

/** How much SQL one run may carry: a dump pasted into a Console is more than Fastify takes by itself. */
const SQL_LIMIT = 16 * 1024 * 1024;
/** How many rows of a result are read at a time. */
const PAGE = 500;
/** A result that is not read on holds locks in the database: it is not kept longer than this. */
const UNREAD_MS = 5 * 60_000;

/** One Console's session, from the moment it is being opened. */
interface Own {
  /** The Connection it is of, and how that led there when it was opened: see `leadingTo`. */
  of: string;
  opening: Promise<Opened & { serverVersion?: string }>;
  engine: Engine;
  /** The Connection as it is saved now. */
  target: ConnectionInput;
  /** There once it is open. */
  session?: Session;
  /** How often it was cancelled: a run that sees this change stops. */
  cancels: number;
  /** The runs and further readings in progress. */
  busy: number;
  /** While a result is unread: ends the reading in time. */
  unread?: NodeJS.Timeout;
}

/** The Consoles' sessions: one of its own for each, opened by its first run. */
export function consoleRoutes(app: FastifyInstance, dependencies: ExplorerDependencies, history: History) {
  const { sessions, connectionOf, answersIn } = dependencies;
  const open = new Map<string, Own>();

  const drop = (id: string) => {
    const own = open.get(id);
    open.delete(id);
    clearTimeout(own?.unread);
    // One still on its way is closed when it arrives; one that fails has nothing to close. Closing stops
    // what runs.
    own?.opening.then(
      ({ session }) => session?.close(),
      () => {},
    );
  };

  /** Notes whether the Console now has a result that is unread. */
  const holds = (own: Own, more: boolean) => {
    clearTimeout(own.unread);
    own.unread = more ? setTimeout(() => void release(own), UNREAD_MS).unref() : undefined;
  };
  const release = async (own: Own) => {
    holds(own, false);
    // A session that is gone has nothing left to free.
    await own.session?.release().catch(() => {});
  };
  /**
   * An unread result may keep others from writing, in SQLite from the whole file: before one Console writes,
   * the other Consoles of the Connection stop reading.
   */
  const releaseOthers = async (writer: Own) => {
    const others = [...open.values()].filter(
      (own) => own !== writer && own.of === writer.of && own.unread && !own.busy,
    );
    await Promise.all(others.map(release));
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
    if (there?.of === of && !there.session?.lost()) {
      there.target = target!;
      return { own: there, opens: false };
    }
    drop(id);
    // Without a target, opening says what is wrong.
    const own = { of, engine: target?.engine, target, cancels: 0, busy: 0 } as Own;
    own.opening = (async () => {
      const opened = await sessions.open(ref, answersIn(body));
      if (!opened.session) return opened;
      try {
        const serverVersion = await opened.session.serverVersion();
        own.session = opened.session;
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
  async function openedFor(id: string, { own, opens }: ReturnType<typeof sessionOf>) {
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
    return { session, serverVersion, passwordProblem: opens ? opened.passwordProblem : undefined };
  }

  /** Counts what is done for a Console as in progress, so that cancelling reaches it. */
  async function working<T>(own: Own, work: (cancelled: () => boolean) => Promise<T>): Promise<T> {
    const asked = own.cancels;
    own.busy++;
    try {
      return await work(() => own.cancels !== asked);
    } finally {
      own.busy--;
    }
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
      const found = sessionOf(id, ref, req.body);
      const { own } = found;
      return working(own, async (cancelled) => {
        const opened = await openedFor(id, found);
        if (opened.answer) return opened.answer;
        const { session, serverVersion, passwordProblem } = opened;
        const statements = splitStatements(own.engine, sql, delimiter);
        const outcomes: RunOutcome[] = [];
        // Ends the reading of an earlier result now: its time must not run out on what this run reads.
        await release(own);
        for (const { from, to, text } of statements) {
          const reads = classify(own.engine, text) === 'read';
          if (!reads) await releaseOthers(own);
          // Closed or cancelled meanwhile: the rest is not wanted.
          if (open.get(id) !== own || cancelled()) break;
          const started = performance.now();
          const done = <T>(result: T) => ({ from, to, ms: Math.round(performance.now() - started), ...result });
          const ran = { ref, target: own.target, sql: text };
          try {
            // Only a read is paged: a write that is read in part would be done in part.
            const result = done(await session.run(text, reads ? PAGE : undefined));
            outcomes.push(result);
            history.record({ ...ran, outcome: result });
            holds(own, 'more' in result);
          } catch (error) {
            holds(own, false);
            const { at } = error as { at?: number };
            const outcome = done({ error: reason(error), ...(at !== undefined && { at }) });
            outcomes.push(outcome);
            // Cancelling, and closing the Console, stop what it runs.
            const stopped = cancelled() || open.get(id) !== own || isCancellation(error);
            history.record({ ...ran, outcome, cancelled: stopped });
            break;
          }
        }
        const notRun = statements.length - outcomes.length;
        return {
          serverVersion,
          outcomes,
          ...(notRun && { notRun }),
          ...(cancelled() && { cancelled: true as const }),
          ...(passwordProblem && { passwordProblem }),
        };
      });
    },
  );

  const named = { type: 'object', required: ['console'], properties: { console: {} } };
  /** The Console a request names; the body is not coerced, so a number is no name. */
  const consoleOf = ({ console: id }: Record<string, unknown>) => {
    if (typeof id !== 'string') throw httpError(400, 'console must be text');
    return open.get(id);
  };
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.consoleMore,
    { schema: { body: named } },
    async (req): Promise<ConsoleMoreResult> => {
      const own = consoleOf(req.body);
      const session = own?.session;
      if (!session) throw new Error('the rest of the result is no longer being read; run the query again');
      return working(own, async () => {
        const started = performance.now();
        // Its time must not run out while it is being read.
        holds(own, false);
        try {
          const { rows, more } = await session.more(PAGE);
          holds(own, !!more);
          return { rows, ...(more && { more }), ms: Math.round(performance.now() - started) };
        } catch (error) {
          throw new Error(reason(error), { cause: error });
        }
      });
    },
  );
  app.post<{ Body: Record<string, unknown> }>(API_PATHS.consoleCancel, { schema: { body: named } }, async (req) => {
    const own = consoleOf(req.body);
    // With nothing in progress there is nothing to cancel.
    if (own?.busy) {
      own.cancels++;
      await own.session?.cancel();
    }
    return {};
  });
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.consoleExplain,
    { schema: { body: run }, bodyLimit: SQL_LIMIT },
    async (req): Promise<ConsoleExplainResult> => {
      const { console: id, ref, sql, delimiter } = sentIn(req.body);
      const found = sessionOf(id, ref, req.body);
      const { own } = found;
      return working(own, async (cancelled) => {
        const opened = await openedFor(id, found);
        if (opened.answer) return opened.answer;
        const { session, serverVersion, passwordProblem } = opened;
        const answer = { serverVersion, ...(passwordProblem && { passwordProblem }) };
        const statements = splitStatements(own.engine, sql, delimiter);
        if (statements.length !== 1) return { ...answer, failure: { error: 'Explain takes one statement' } };
        const { from, text } = statements[0]!;
        await release(own);
        if (cancelled()) return { ...answer, failure: { error: 'the query was cancelled' } };
        const started = performance.now();
        try {
          const plan = await session.explain(text);
          return { ...answer, plan, ms: Math.round(performance.now() - started) };
        } catch (error) {
          const { at } = error as { at?: number };
          return { ...answer, failure: { error: reason(error), ...(at !== undefined && { at: from + at }) } };
        }
      });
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
