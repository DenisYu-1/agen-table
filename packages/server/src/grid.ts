import {
  API_PATHS,
  GRID_PAGE_MAX,
  type ConnectionRef,
  type Engine,
  type GridPage,
  type GridRequest,
  type GridTotal,
} from '@agentable/shared';
import { quoteName } from '@agentable/shared/sql';
import type { FastifyInstance } from 'fastify';
import type { Session } from './drivers/driver.ts';
import { httpError } from './jsonFile.ts';
import { reason } from './openSession.ts';

/** The rows counted, no more: past this the total is said to be at least so many, or is the Engine's estimate. */
const COUNT_UP_TO = 100_000;

/** What of a request says which rows. */
export type TableRead = Omit<GridRequest, keyof ConnectionRef>;

/** Text as a string literal. MySQL's backslash is an escape, which a doubled one undoes. */
export const literal = (engine: Engine, text: string) =>
  `'${(engine === 'mysql' || engine === 'mariadb' ? text.replaceAll('\\', '\\\\') : text).replaceAll("'", "''")}'`;

/** Bytes as a literal, from their hex digits. */
export const binaryLiteral = (engine: Engine, hex: string) => (engine === 'postgresql' ? `'\\x${hex}'` : `X'${hex}'`);

/**
 * A raw piece of SQL on a line of its own, in brackets when `wrapped`, so that a comment at its end does not
 * swallow what follows it.
 */
const clause = (keyword: string, text: string | undefined, wrapped = false) => {
  const given = text?.trim();
  if (!given) return '';
  return wrapped ? `\n${keyword} (\n${given}\n)` : `\n${keyword}\n${given}`;
};

/** The Engine's own figure for the rows of a table, where it has one. */
async function estimated(engine: Engine, session: Session, { schema, table }: TableRead): Promise<number | undefined> {
  let sql: string;
  if (engine === 'postgresql') {
    const name = `${quoteName(engine, schema)}.${quoteName(engine, table)}`;
    sql = `SELECT reltuples::bigint FROM pg_class WHERE oid = to_regclass(${literal(engine, name)})`;
  } else if (engine === 'mysql' || engine === 'mariadb') {
    sql = `SELECT table_rows FROM information_schema.tables WHERE table_schema = ${literal(engine, schema)} AND table_name = ${literal(engine, table)}`;
  } else return undefined;
  const result = await session.run(sql).catch(() => undefined);
  const figure = result && 'rows' in result ? Number(result.rows[0]?.[0]) : NaN;
  // PostgreSQL says -1 for a table it has not looked at yet.
  return figure >= COUNT_UP_TO ? figure : undefined;
}

async function totalOf(engine: Engine, session: Session, read: TableRead, from: string): Promise<GridTotal | undefined> {
  const where = clause('WHERE', read.where, true);
  const counting = `SELECT count(*) FROM (SELECT 1 FROM ${from}${where}\nLIMIT ${COUNT_UP_TO + 1}\n) AS counted`;
  const result = await session.run(counting).catch(() => undefined);
  if (!result || !('rows' in result)) return undefined;
  const count = Number(result.rows[0]?.[0]);
  if (!(count > COUNT_UP_TO)) return { count, kind: 'exact' };
  const guess = read.where?.trim() ? undefined : await estimated(engine, session, read);
  return guess === undefined ? { count: COUNT_UP_TO, kind: 'atLeast' } : { count: guess, kind: 'estimate' };
}

type Which = Pick<TableRead, 'schema' | 'table' | 'where' | 'orderBy'> & { columns?: string[] };
/** What each session is doing for the grid: an export reads on, which a read of a page would end. */
const turns = new WeakMap<Session, Promise<unknown>>();

/** Runs `work` once what the session was asked before is done. */
export function exclusively<T>(session: Session, work: () => Promise<T>): Promise<T> {
  const next = (turns.get(session) ?? Promise.resolve()).then(work, work);
  turns.set(session, next.catch(() => {}));
  return next;
}

const fromOf = (engine: Engine, { schema, table }: Which) => `${quoteName(engine, schema)}.${quoteName(engine, table)}`;

/** The query for the rows a request means, all of them: the grid reads it a page at a time, an export whole. */
export const selectOf = (engine: Engine, read: Which) =>
  `SELECT ${read.columns?.length ? read.columns.map((name) => quoteName(engine, name)).join(', ') : '*'} FROM ${fromOf(engine, read)}${clause('WHERE', read.where, true)}${clause('ORDER BY', read.orderBy)}`;

/**
 * Reads some rows of a table, as the grid asks. `where` and `orderBy` are the user's own SQL; the names are
 * quoted. What the database refuses is answered as `error`, with the query that was refused.
 */
export async function readTable(engine: Engine, session: Session, read: TableRead): Promise<GridPage> {
  const from = fromOf(engine, read);
  const base = selectOf(engine, read);
  const sql = `${base}\nLIMIT ${read.limit} OFFSET ${read.offset}`;
  let result;
  try {
    result = await session.run(sql);
  } catch (error) {
    return { sql, error: reason(error) };
  }
  if (!('rows' in result)) return { sql, error: 'The query answered no rows' };
  const total = read.count ? await totalOf(engine, session, read, from) : undefined;
  return { sql, columns: result.columns, rows: result.rows, ...(total && { total }) };
}

/** `POST /api/grid`: the rows of a table, through the explorer's session of its Connection. */
export function gridRoutes(app: FastifyInstance, sessionOf: (ref: ConnectionRef) => { session: Session; engine: Engine }) {
  const text = { type: 'string' };
  const integer = { type: 'integer', minimum: 0 };
  app.post<{ Body: GridRequest }>(
    API_PATHS.grid,
    {
      schema: {
        body: {
          type: 'object',
          required: ['id', 'schema', 'table', 'offset', 'limit'],
          properties: {
            id: text,
            project: text,
            schema: text,
            table: text,
            where: text,
            orderBy: text,
            offset: integer,
            limit: { type: 'integer', minimum: 1, maximum: GRID_PAGE_MAX },
            count: { type: 'boolean' },
          },
        },
      },
    },
    async (req): Promise<GridPage> => {
      const { id, project, ...read } = req.body;
      const { session, engine } = sessionOf({ id, ...(project !== undefined && { project }) });
      if (session.lost()) throw httpError(409, 'Not connected');
      return exclusively(session, () => readTable(engine, session, read));
    },
  );
}
