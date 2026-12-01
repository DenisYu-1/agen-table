/**
 * What the Drivers share about a statement that takes its time: reading its result page by page, and
 * cancelling it.
 */
import { setTimeout as delay } from 'node:timers/promises';
import type { Value } from '@agentable/shared';

/** A result that is being read from the database. */
export interface Source {
  /** Up to `rows` more rows; fewer only when there are no more. */
  read(rows: number): Promise<Value[][]>;
  /** Stops reading and frees what the result holds. Asked once, also after `read` failed. */
  close(): Promise<void>;
}

export interface Page {
  rows: Value[][];
  /** Rows are left unread. */
  more?: true;
}

/** The one result of a session that is not read to its end. */
export function unreadResult() {
  /** `ahead`: read to know that there is more, and not yet answered. */
  let held: { source: Source; ahead: Value[][] } | undefined;

  const release = async () => {
    const source = held?.source;
    held = undefined;
    await source?.close();
  };
  const page = async (rows: number): Promise<Page> => {
    const { source, ahead } = held!;
    let got: Value[][];
    try {
      got = ahead.concat(await source.read(rows + 1 - ahead.length));
    } catch (error) {
      await release().catch(() => {});
      throw error;
    }
    if (got.length <= rows) {
      await release();
      return { rows: got };
    }
    held = { source, ahead: got.slice(rows) };
    return { rows: got.slice(0, rows), more: true };
  };

  return {
    /** The first page of a result. Whatever was read before must have been released. */
    first(source: Source, rows: number) {
      held = { source, ahead: [] };
      return page(rows);
    },
    async more(rows: number) {
      if (!held) throw new Error('the rest of the result is no longer being read; run the query again');
      return page(rows);
    },
    release,
    unread: () => held !== undefined,
  };
}

const cancelled = () => new Error('the query was cancelled');
/** How long one request to stop may take to have its effect before it is made again. */
const STOP_AGAIN_MS = 1000;
const STOP_TRIES = 5;

interface Work {
  cancelled?: boolean;
  running?: boolean;
  done: Promise<void>;
  /** A request to stop that is on its way. */
  stopping?: Promise<void>;
}

/**
 * The work of a session that can be cancelled. `stop` asks the database to stop what the session is running;
 * it may come too early or too late for it, which does no harm.
 */
export function cancellable(stop: () => Promise<void>) {
  const works = new Set<Work>();

  return {
    /**
     * One piece of work, from the moment it is asked for. `inTurn` queues it; `ask` is given a check that
     * throws once the work is cancelled, for between the steps it takes.
     */
    async work<T>(
      inTurn: (turn: () => Promise<T>) => Promise<T>,
      ask: (check: () => void) => Promise<T>,
    ): Promise<T> {
      let done!: () => void;
      const work: Work = { done: new Promise<void>((resolve) => (done = resolve)) };
      works.add(work);
      const check = () => {
        if (work.cancelled) throw cancelled();
      };
      try {
        return await inTurn(async () => {
          check();
          work.running = true;
          try {
            return await ask(check);
          } finally {
            work.running = false;
            // A request to stop must not reach what runs next.
            await work.stopping?.catch(() => {});
          }
        });
      } finally {
        works.delete(work);
        done();
      }
    },
    busy: () => works.size > 0,
    /**
     * Cancels all that was asked for. Answers when what runs has stopped, or has been asked to a few times;
     * fails if the database cannot be asked.
     */
    async cancel() {
      const mine = [...works];
      for (const work of mine) work.cancelled = true;
      const running = mine.find((work) => work.running);
      if (!running) return;
      for (let tries = 0; tries < STOP_TRIES && running.running; tries++) {
        running.stopping = stop();
        await running.stopping;
        const over = new AbortController();
        await Promise.race([running.done, delay(STOP_AGAIN_MS, undefined, { signal: over.signal }).catch(() => {})]);
        over.abort();
      }
    },
  };
}

/** For closing: what runs is stopped in the database first, if that can be done in a moment. */
export async function stopBeforeClosing(work: ReturnType<typeof cancellable>) {
  if (!work.busy()) return;
  const over = new AbortController();
  await Promise.race([
    work.cancel().catch(() => {}),
    delay(2000, undefined, { signal: over.signal }).catch(() => {}),
  ]);
  over.abort();
}
