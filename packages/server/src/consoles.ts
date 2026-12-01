import {
  API_PATHS,
  type ConsoleMoreResult,
  type ConsoleRunResult,
  type ConnectionRef,
  type Engine,
  type RunOutcome,
} from '@agentable/shared';
import { classify, splitStatements } from '@agentable/shared/sql';
import type { FastifyInstance } from 'fastify';
import type { Session } from './drivers/driver.ts';
import { leadingTo, type ExplorerDependencies } from './explorer.ts';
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
export function consoleRoutes(app: FastifyInstance, dependencies: ExplorerDependencies) {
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
    if (there?.of === of && !there.session?.lost()) return { own: there, opens: false };
    drop(id);
    // Without a target, opening says what is wrong.
    const own = { of, engine: target?.engine, cancels: 0, busy: 0 } as Own;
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
      const { console: id, id: connection, project, sql, delimiter = ';' } = req.body;
      for (const value of [id, connection, sql, project ?? '']) {
        if (typeof value !== 'string') throw httpError(400, 'console, id, project and sql must be text');
      }
      if (typeof delimiter !== 'string' || !delimiter) throw httpError(400, 'delimiter must be text');
      const ref = { id: connection as string, ...(project !== undefined && { project: project as string }) };
      const { own, opens } = sessionOf(id as string, ref, req.body);
      const asked = own.cancels;
      own.busy++;
      try {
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
        const statements = splitStatements(own.engine, sql as string, delimiter);
        const outcomes: RunOutcome[] = [];
        // Ends the reading of an earlier result now: its time must not run out on what this run reads.
        await release(own);
        for (const { from, to, text } of statements) {
          const reads = classify(own.engine, text) === 'read';
          if (!reads) await releaseOthers(own);
          // Closed or cancelled meanwhile: the rest is not wanted.
          if (open.get(id as string) !== own || own.cancels !== asked) break;
          const started = performance.now();
          const done = <T>(result: T) => ({ from, to, ms: Math.round(performance.now() - started), ...result });
          try {
            // Only a read is paged: a write that is read in part would be done in part.
            const result = done(await session.run(text, reads ? PAGE : undefined));
            outcomes.push(result);
            holds(own, 'more' in result);
          } catch (error) {
            holds(own, false);
            const { at } = error as { at?: number };
            outcomes.push(done({ error: reason(error), ...(at !== undefined && { at }) }));
            break;
          }
        }
        const notRun = statements.length - outcomes.length;
        return {
          serverVersion,
          outcomes,
          ...(notRun && { notRun }),
          ...(own.cancels !== asked && { cancelled: true as const }),
          ...(passwordProblem && { passwordProblem }),
        };
      } finally {
        own.busy--;
      }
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
      if (!own?.session) throw new Error('the rest of the result is no longer being read; run the query again');
      own.busy++;
      const started = performance.now();
      // Its time must not run out while it is being read.
      holds(own, false);
      try {
        const { rows, more } = await own.session.more(PAGE);
        holds(own, !!more);
        return { rows, ...(more && { more }), ms: Math.round(performance.now() - started) };
      } catch (error) {
        holds(own, false);
        throw new Error(reason(error), { cause: error });
      } finally {
        own.busy--;
      }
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
  app.delete<{ Querystring: { console: string } }>(
    API_PATHS.consoles,
    { schema: { querystring: { type: 'object', required: ['console'], properties: { console: text } } } },
    async (req) => {
      drop(req.query.console);
      return {};
    },
  );
}
