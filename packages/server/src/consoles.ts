import {
  API_PATHS,
  safetyOf,
  type ConsoleDatabasesResult,
  type ConsoleExplainResult,
  type ConsoleMoreResult,
  type ConsoleRunResult,
  type ConsoleTransaction,
  type ConsoleTransactionResult,
  type ConnectionInput,
  type ConnectionRef,
  type Engine,
  type RunOutcome,
  type TransactionState,
  type WritesToConfirm,
  type WriteToConfirm,
} from '@agentable/shared';
import { beginsInManual, classify, splitStatements, type Statement } from '@agentable/shared/sql';
import type { FastifyInstance } from 'fastify';
import { unapproved } from './confirmation.ts';
import type { Session } from './drivers/driver.ts';
import { writeEstimate } from './drivers/plan.ts';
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
/** A session that nothing is asked of for this long is closed, unless it has a transaction open. */
const IDLE_MS = 30 * 60_000;
/** Of the statements to be confirmed, no more than this many are asked about for their estimate. */
const ESTIMATES = 20;
/** After these, the next statements may mean other tables than they do now. */
const MOVES = /^(use|set)\b/i;

/** One Console's session, from the moment it is being opened. */
interface Own {
  ref: ConnectionRef;
  /** The Connection it is of, and how that led there when it was opened: see `leadingTo`. */
  of: string;
  /** The database it was opened on, if not the Connection's own. */
  database?: string;
  opening: Promise<Opened & { serverVersion?: string }>;
  engine: Engine;
  /** The Connection as it is saved now, with `database` in place of its own. */
  target: ConnectionInput;
  /** There once it is open. */
  session?: Session;
  /** How often it was cancelled: a run that sees this change stops. */
  cancels: number;
  /** The runs and further readings in progress. */
  busy: number;
  /** While a result is unread: ends the reading in time. */
  unread?: NodeJS.Timeout;
  /** While nothing is in progress: ends the session in time. */
  idle?: NodeJS.Timeout;
  /** What the last answer said was open: what is lost if the session is. */
  transaction?: TransactionState;
}

/** The Consoles' sessions: one of its own for each, opened by its first run. */
export function consoleRoutes(app: FastifyInstance, dependencies: ExplorerDependencies, history: History) {
  const { sessions, connectionOf, answersIn } = dependencies;
  const open = new Map<string, Own>();

  const drop = (id: string) => {
    const own = open.get(id);
    open.delete(id);
    clearTimeout(own?.unread);
    clearTimeout(own?.idle);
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

  const closeIdle = async (id: string, own: Own) => {
    await release(own);
    if (open.get(id) === own && !own.busy && !own.session?.transaction()) drop(id);
  };

  /** What a session of a Connection is of: another once the Connection leads elsewhere. */
  const ofWhat = (ref: ConnectionRef, target: ConnectionInput | undefined) =>
    JSON.stringify([ref.id, ref.project ?? '', leadingTo(target)]);

  /** The target, on the database that was picked for the Console. */
  const on = (target: ConnectionInput | undefined, database: string | undefined) =>
    target && target.engine !== 'sqlite' && database ? { ...target, database } : target;

  /** What the Console has open, for an answer from its session. */
  function stateOf(own: Own): ConsoleTransaction {
    const { session } = own;
    if (!session) return {};
    // A session that is gone says what it had when it went.
    const now = session.transaction();
    const lost = session.lost();
    own.transaction = lost ? undefined : now;
    if (!now) return {};
    return lost ? { transactionLost: true } : { transaction: now };
  }

  /**
   * Whether the Console's session cannot be gone on with, and a transaction goes with it: then it is dropped, and
   * that is all that is to be answered, so that nothing runs outside the transaction it was meant for.
   */
  function lostWith(id: string, ref: ConnectionRef, database: string | undefined): boolean {
    const there = open.get(id);
    if (!there?.transaction) return false;
    let target;
    try {
      target = connectionOf(ref);
    } catch {
      // Its file cannot be read, or its Project was closed.
    }
    const same = target && there.of === ofWhat(ref, target) && there.database === database;
    if (same && !there.session?.lost()) return false;
    drop(id);
    return true;
  }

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
    const of = ofWhat(ref, target);
    const database = body.database as string | undefined;
    const there = open.get(id);
    if (there?.of === of && there.database === database && !there.session?.lost()) {
      there.target = on(target, database)!;
      return { own: there, opens: false };
    }
    drop(id);
    // Without a target, opening says what is wrong.
    const own = { ref, of, database, engine: target?.engine, target: on(target, database), cancels: 0, busy: 0 } as Own;
    own.opening = (async () => {
      const opened = await sessions.open(ref, answersIn(body), database);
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
    const { console: id, id: connection, project, sql, delimiter = ';', database } = body;
    for (const value of [id, connection, sql, project ?? '', database ?? '']) {
      if (typeof value !== 'string') throw httpError(400, 'console, id, project, sql and database must be text');
    }
    if (typeof delimiter !== 'string' || !delimiter) throw httpError(400, 'delimiter must be text');
    const ref = { id: connection as string, ...(project !== undefined && { project: project as string }) };
    return {
      console: id as string,
      ref: ref as ConnectionRef,
      sql: sql as string,
      delimiter,
      database: database as string | undefined,
    };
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

  /**
   * What the user has to confirm before the statements run, if anything: nothing on a Read-only connection, which
   * refuses writes, or once they have agreed to exactly this. It leaves an unread result as it is.
   */
  async function unconfirmed(
    own: Own,
    session: Session,
    run: { sql: string; delimiter: string; manual: boolean; statements: Statement[]; confirmed: unknown },
    cancelled: () => boolean,
  ): Promise<WritesToConfirm | undefined> {
    const { readOnly, confirmWrites, tier } = safetyOf(own.target);
    if (readOnly) return undefined;
    const { sql, delimiter, manual, statements } = run;
    const texts = statements.map(({ text }) => text);
    const inTransaction = session.transaction() !== undefined;
    const { name } = own.target;
    const unasked = unapproved(
      own.engine,
      texts,
      { confirmWrites, manual, inTransaction },
      [own.of, own.database, name, tier, delimiter],
      sql,
      run.confirmed,
    );
    if (!unasked) return undefined;
    const { asked, approval } = unasked;

    const moved = texts.findIndex((text) => MOVES.test(text));
    const listed: WriteToConfirm[] = [];
    for (const [at, { index, noWhere }] of asked.entries()) {
      const { from, to, text } = statements[index]!;
      // Asking the session anything would end the reading of an unread result.
      const estimated = at < ESTIMATES && !own.unread && !cancelled() && (moved < 0 || index <= moved);
      // One that cannot be explained has no estimate.
      const rows = estimated
        ? await writeEstimate(own.engine, text, (one) => session.explain(one)).catch(() => undefined)
        : undefined;
      listed.push({ from, to, ...(noWhere && { noWhere }), ...(rows !== undefined && { rows }) });
    }
    return { connection: name, tier, statements: listed, approval };
  }

  /** Counts what is done for a Console as in progress, so that cancelling reaches it. */
  async function working<T>(id: string, own: Own, work: (cancelled: () => boolean) => Promise<T>): Promise<T> {
    const asked = own.cancels;
    own.busy++;
    clearTimeout(own.idle);
    try {
      return await work(() => own.cancels !== asked);
    } finally {
      own.busy--;
      if (!own.busy && open.get(id) === own) own.idle = setTimeout(() => void closeIdle(id, own), IDLE_MS).unref();
    }
  }

  const text = { type: 'string' };
  const run = {
    type: 'object',
    required: ['console', 'id', 'sql'],
    // Checked below as well: the body is not coerced, so a number is not the id that reads the same.
    properties: {
      console: {},
      id: {},
      project: {},
      sql: {},
      delimiter: {},
      database: {},
      manual: {},
      confirmed: {},
    },
  };
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.consoleRun,
    { schema: { body: run }, bodyLimit: SQL_LIMIT },
    async (req): Promise<ConsoleRunResult> => {
      const { console: id, ref, sql, delimiter, database } = sentIn(req.body);
      if (lostWith(id, ref, database)) return { transactionLost: true };
      const found = sessionOf(id, ref, req.body);
      const { own } = found;
      return working(id, own, async (cancelled) => {
        const opened = await openedFor(id, found);
        if (opened.answer) return opened.answer;
        const { session, serverVersion, passwordProblem } = opened;
        const manual = req.body.manual === true && !safetyOf(own.target).readOnly;
        const statements = splitStatements(own.engine, sql, delimiter);
        const outcomes: RunOutcome[] = [];
        const { confirmed } = req.body;
        const asking = { sql, delimiter, manual, statements, confirmed };
        const confirm = await unconfirmed(own, session, asking, cancelled);
        if (open.get(id) !== own) return {};
        if (cancelled()) {
          return { serverVersion, ...stateOf(own), outcomes, notRun: statements.length, cancelled: true };
        }
        if (confirm) {
          return { serverVersion, ...stateOf(own), confirm, ...(passwordProblem && { passwordProblem }) };
        }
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
            if (manual && !session.transaction() && beginsInManual(text)) {
              await session.run('BEGIN');
              // Cancelling reached only that.
              if (cancelled()) throw new Error('the query was cancelled');
            }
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
          ...stateOf(own),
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
      return working(req.body.console as string, own, async () => {
        const started = performance.now();
        // Its time must not run out while it is being read.
        holds(own, false);
        try {
          const { rows, more } = await session.more(PAGE);
          holds(own, !!more);
          return { rows, ...(more && { more }), ...stateOf(own), ms: Math.round(performance.now() - started) };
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
    API_PATHS.consoleTransaction,
    { schema: { body: named } },
    async (req): Promise<ConsoleTransactionResult> => {
      const { action } = req.body;
      if (action !== 'commit' && action !== 'rollback') throw httpError(400, 'action must be commit or rollback');
      const own = consoleOf(req.body);
      const id = req.body.console as string;
      // No session, no transaction: whoever asks to end one had it, and it is gone.
      if (!own?.session || lostWith(id, own.ref, own.database) || own.session.lost()) return { transactionLost: true };
      const { session, ref, target } = own;
      if (!session.transaction()) return stateOf(own);
      if (action === 'commit' && session.transaction() === 'failed') {
        return { ...stateOf(own), failure: 'The transaction failed and cannot be committed: roll it back.' };
      }
      return working(id, own, async () => {
        await release(own);
        // A commit writes: SQLite refuses it while another Console is reading.
        await releaseOthers(own);
        const sql = action.toUpperCase();
        const started = performance.now();
        const took = () => Math.round(performance.now() - started);
        const done = <T>(result: T) => ({ from: 0, to: sql.length, ms: took(), ...result });
        try {
          const outcome = done(await session.run(sql));
          history.record({ ref, target, sql, outcome });
          return stateOf(own);
        } catch (error) {
          const outcome = done({ error: reason(error) });
          history.record({ ref, target, sql, outcome, cancelled: isCancellation(error) });
          return { ...stateOf(own), failure: reason(error) };
        }
      });
    },
  );
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.consoleExplain,
    { schema: { body: run }, bodyLimit: SQL_LIMIT },
    async (req): Promise<ConsoleExplainResult> => {
      const { console: id, ref, sql, delimiter, database } = sentIn(req.body);
      if (lostWith(id, ref, database)) return { transactionLost: true };
      const found = sessionOf(id, ref, req.body);
      const { own } = found;
      return working(id, own, async (cancelled) => {
        const opened = await openedFor(id, found);
        if (opened.answer) return opened.answer;
        const { session, serverVersion, passwordProblem } = opened;
        const answer = { serverVersion, ...(passwordProblem && { passwordProblem }) };
        const statements = splitStatements(own.engine, sql, delimiter);
        if (statements.length !== 1) {
          return { ...answer, ...stateOf(own), failure: { error: 'Explain takes one statement' } };
        }
        const { from, text } = statements[0]!;
        await release(own);
        if (cancelled()) return { ...answer, ...stateOf(own), failure: { error: 'the query was cancelled' } };
        const started = performance.now();
        try {
          const plan = await session.explain(text);
          return { ...answer, ...stateOf(own), plan, ms: Math.round(performance.now() - started) };
        } catch (error) {
          const { at } = error as { at?: number };
          const failure = { error: reason(error), ...(at !== undefined && { at: from + at }) };
          return { ...answer, ...stateOf(own), failure };
        }
      });
    },
  );
  // Over a session of its own on the Connection's database: the Console's is left alone, and the list is there
  // when the picked database no longer is.
  app.post<{ Body: Record<string, unknown> }>(
    API_PATHS.consoleDatabases,
    { schema: { body: { type: 'object' } } },
    async (req): Promise<ConsoleDatabasesResult> => {
      const { id, project } = req.body;
      if (typeof id !== 'string' || (project !== undefined && typeof project !== 'string')) {
        throw httpError(400, 'id and project must be text');
      }
      const ref = { id, ...(project !== undefined && { project: project as string }) };
      const opened = await sessions.open(ref, answersIn(req.body));
      if (!opened.session) return opened.asked;
      const { session, passwordProblem } = opened;
      try {
        if (!session.databases) throw httpError(404, 'This Engine has no databases to pick from');
        return { databases: await session.databases(), ...(passwordProblem && { passwordProblem }) };
      } finally {
        await session.close();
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
