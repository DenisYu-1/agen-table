import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse } from 'node:path';
import { once } from 'node:events';
import {
  API_PATHS,
  type ConnectionRef,
  type Engine,
  type ExportFormat,
  type ExportRequest,
  type ExportResult,
  type ExportSource,
  type ResultColumn,
  type Value,
  EXPORT_FORMATS,
} from '@agentable/shared';
import { classify, quoteName, splitStatements } from '@agentable/shared/sql';
import type { FastifyInstance } from 'fastify';
import type { Session } from './drivers/driver.ts';
import { exclusively, literal, selectOf } from './grid.ts';
import { httpError } from './jsonFile.ts';
import { reason } from './openSession.ts';

/** How many rows are read at a time. */
const PAGE = 1000;
/** What is gathered before it is written. */
const CHUNK = 64 * 1024;
const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
/** What a spreadsheet takes as the start of a formula. */
const FORMULA = /^[=+\-@\t\r]/;

export interface ExportOptions {
  format: ExportFormat;
  source: ExportSource;
  /** CSV: leave formulas as they are. */
  raw?: boolean;
}

/** Where the text goes. The next chunk is not made before this answers. */
export type Sink = (chunk: string) => void | Promise<void>;

const hexOf = (value: { hex: string }) => `0x${value.hex}`;

interface Writer {
  head(columns: ResultColumn[]): string;
  row(columns: ResultColumn[], row: Value[], first: boolean): string;
  tail(): string;
}

const isNumber = (column: ResultColumn, value: Value): value is string => !!column.numeric && typeof value === 'string' && NUMBER.test(value);

function csv(raw: boolean): Writer {
  const cell = (text: string, safe = false) => {
    const shown = !raw && !safe && FORMULA.test(text) ? `'${text}` : text;
    return /[",\r\n]/.test(shown) ? `"${shown.replaceAll('"', '""')}"` : shown;
  };
  return {
    head: (columns) => `${columns.map(({ name }) => cell(name)).join(',')}\r\n`,
    row: (columns, row) =>
      `${row
        .map((value, at) => {
          if (value === null) return '';
          if (typeof value !== 'string') return hexOf(value);
          // An empty text is not a NULL.
          return value === '' ? '""' : cell(value, isNumber(columns[at]!, value));
        })
        .join(',')}\r\n`,
    tail: () => '',
  };
}

function json(): Writer {
  return {
    head: () => '[',
    row: (columns, row, first) => {
      const fields = row.map((value, at) => {
        const column = columns[at]!;
        const text =
          value === null
            ? 'null'
            : typeof value !== 'string'
              ? JSON.stringify(value)
              : // Digits as the database wrote them: a decimal is not rounded through a float.
                isNumber(column, value)
                ? value
                : JSON.stringify(value);
        return `${JSON.stringify(column.name)}:${text}`;
      });
      return `${first ? '\n' : ',\n'}{${fields.join(',')}}`;
    },
    tail: () => '\n]\n',
  };
}

function inserts(engine: Engine, table: { schema: string; table: string } | undefined): Writer {
  const into = table ? `${quoteName(engine, table.schema)}.${quoteName(engine, table.table)}` : quoteName(engine, 'result');
  const bytes = (hex: string) => (engine === 'postgresql' ? `'\\x${hex}'` : `X'${hex}'`);
  return {
    head: () => '',
    row: (columns, row) => {
      const names = columns.map(({ name }) => quoteName(engine, name)).join(', ');
      const values = row.map((value, at) =>
        value === null
          ? 'NULL'
          : typeof value !== 'string'
            ? bytes(value.hex)
            : isNumber(columns[at]!, value)
              ? value
              : literal(engine, value),
      );
      return `INSERT INTO ${into} (${names}) VALUES (${values.join(', ')});\n`;
    },
    tail: () => '',
  };
}

function markdown(): Writer {
  const cell = (value: Value) =>
    value === null ? 'NULL' : typeof value !== 'string' ? hexOf(value) : value.replaceAll('|', '\\|').replace(/\r\n|\r|\n/g, '<br>');
  const line = (cells: string[]) => `| ${cells.join(' | ')} |\n`;
  return {
    head: (columns) => line(columns.map(({ name }) => cell(name))) + line(columns.map(() => '---')),
    row: (_, row) => line(row.map(cell)),
    tail: () => '',
  };
}

/** The SQL that reads what is to be exported. A statement is let through only when it reads. */
function queryOf(engine: Engine, source: ExportSource): string {
  if ('table' in source) return selectOf(engine, source);
  if (classify(engine, source.sql) !== 'read') throw new Error('Export only reads: give one statement that reads rows');
  return splitStatements(engine, source.sql)[0]!.text;
}

/**
 * Reads the rows `source` means from the session a page at a time, and hands the text of `format` to `write`
 * as it goes. No more than a page and a chunk is held. Fails with what the database said.
 */
export function exportRows(
  engine: Engine,
  session: Session,
  { format, source, raw = false }: ExportOptions,
  write: Sink,
): Promise<{ rows: number }> {
  return exclusively(session, async () => {
    const query = queryOf(engine, source);
    const writer =
      format === 'csv'
        ? csv(raw)
        : format === 'json'
          ? json()
          : format === 'sql'
            ? inserts(engine, 'table' in source ? source : undefined)
            : markdown();
    let pending = '';
    const put = async (text: string, force = false) => {
      pending += text;
      if (pending.length < CHUNK && !force) return;
      const chunk = pending;
      pending = '';
      if (chunk) await write(chunk);
    };

    let page = await session.run(query, PAGE);
    if (!('rows' in page)) throw new Error('The query answered no rows');
    const { columns } = page;
    let rows = 0;
    try {
      await put(writer.head(columns));
      for (;;) {
        for (const row of page.rows) await put(writer.row(columns, row, rows++ === 0));
        if (!page.more) break;
        const next = await session.more(PAGE);
        page = { columns, ...next };
      }
      await put(writer.tail(), true);
    } finally {
      await session.release().catch(() => {});
    }
    return { rows };
  });
}

const EXTENSIONS: Record<ExportFormat, string> = { csv: 'csv', json: 'json', sql: 'sql', markdown: 'md' };

/** A new file in the user's Downloads folder, or home. */
async function defaultPath(home: string, name: string, format: ExportFormat): Promise<string> {
  const downloads = join(home, 'Downloads');
  const folder = await stat(downloads).then(
    (found) => (found.isDirectory() ? downloads : home),
    () => home,
  );
  const stem = name.replace(/[^\w.-]+/g, '_') || 'export';
  for (let at = 0; ; at++) {
    const path = join(folder, `${stem}${at ? ` (${at})` : ''}.${EXTENSIONS[format]}`);
    if (await stat(path).then(() => false, () => true)) return path;
  }
}

/** Streams to a file that is made now: a file that was there is never replaced, and a failed export leaves none. */
async function toFile(path: string, run: (write: Sink) => Promise<{ rows: number }>): Promise<{ rows: number }> {
  await mkdir(dirname(path), { recursive: true });
  const out = createWriteStream(path, { flags: 'wx' });
  const failed = new Promise<never>((_, reject) => out.once('error', reject));
  failed.catch(() => {});
  const write: Sink = async (chunk) => {
    if (out.write(chunk)) return;
    await Promise.race([once(out, 'drain'), failed]);
  };
  try {
    const result = await Promise.race([run(write), failed]);
    out.end();
    await Promise.race([once(out, 'close'), failed]);
    return result;
  } catch (error) {
    // The file is opened asynchronously: removed only once the stream is done with it.
    if (!out.closed) {
      const closed = once(out, 'close').catch(() => {});
      out.destroy();
      await closed;
    }
    // A file that was there before is not ours to remove.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await rm(path, { force: true });
    throw error;
  }
}

/** `POST /api/export`: writes what the grid or a Console shows, all of it, to a file. */
export function exportRoutes(
  app: FastifyInstance,
  home: string,
  sessionOf: (ref: ConnectionRef) => { session: Session; engine: Engine },
) {
  const text = { type: 'string' };
  app.post<{ Body: ExportRequest }>(
    API_PATHS.export,
    {
      schema: {
        body: {
          type: 'object',
          required: ['id', 'format', 'source'],
          properties: {
            id: text,
            project: text,
            format: { enum: EXPORT_FORMATS },
            raw: { type: 'boolean' },
            path: text,
            source: {
              type: 'object',
              properties: { schema: text, table: text, where: text, orderBy: text, sql: text },
              oneOf: [{ required: ['schema', 'table'] }, { required: ['sql'] }],
            },
          },
        },
      },
    },
    async (req): Promise<ExportResult> => {
      const { id, project, format, source, raw, path: given } = req.body;
      const ref = { id, ...(project !== undefined && { project }) };
      let found;
      try {
        found = sessionOf(ref);
      } catch {
        // A Console has its own session, but a result is read again through the explorer's.
        throw httpError(409, 'Connect this Connection in the explorer first');
      }
      const { session, engine } = found;
      if (session.lost()) throw httpError(409, 'Not connected');
      if (given !== undefined && !isAbsolute(given)) throw httpError(400, 'The file must be an absolute path');
      const path =
        given ?? (await defaultPath(home, 'table' in source ? source.table : 'result', format));
      try {
        const { rows } = await toFile(path, (write) =>
          exportRows(engine, session, { format, source, raw: raw === true }, write),
        );
        return { path, rows };
      } catch (error) {
        throw httpError(
          (error as NodeJS.ErrnoException).code === 'EEXIST' ? 409 : 422,
          (error as NodeJS.ErrnoException).code === 'EEXIST' ? `${parse(path).base} is there already` : reason(error),
        );
      }
    },
  );
}
