import {
  API_PATHS,
  type CellValue,
  type ColumnInfo,
  type ConnectionRef,
  type Engine,
  type GridChangeFailure,
  type GridChangesRequest,
  type GridChangesResult,
  type GridEditable,
  type GridEditRequest,
  type WritesToConfirm,
  safetyOf,
  type RowChange,
  type TableStructure,
  type Value,
} from '@agentable/shared';
import { quoteName, toConfirm } from '@agentable/shared/sql';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Session, Step } from './drivers/driver.ts';
import { literal } from './grid.ts';
import { httpError } from './jsonFile.ts';

type Table = { schema: string; table: string };

const isDefault = (cell: CellValue): cell is { default: true } =>
  cell !== null && typeof cell === 'object' && 'default' in cell;

/** What is wrong with a change; it is never run. */
class Invalid extends Error {}

/** A piece of a statement: SQL, or a value that is sent as a parameter. */
type Part = string | { value: Value };
const param = (value: Value): Part => ({ value });

/** The key of a table by which its rows are identified, else why they cannot be. */
function keyOf(structure: TableStructure, readOnly: boolean): GridEditable {
  if (readOnly) return { editable: false, reason: 'The connection is Read-only, so its rows cannot be changed' };
  if (!structure.columns.length) return { editable: false, reason: 'The table is not there' };
  const nullable = new Map(structure.columns.map((column) => [column.name, column.nullable]));
  const key =
    structure.keys.find((found) => found.primary) ??
    structure.keys.find((found) => found.columns.every((column) => nullable.get(column) === false));
  return key
    ? { editable: true, key: key.columns }
    : {
        editable: false,
        reason: 'The table has no primary key and no unique key of columns that cannot be NULL, so its rows cannot be told apart',
      };
}

/** Whether the rows of a table can be changed, and by which key. */
export async function editableOf(session: Session, { schema, table }: Table, readOnly: boolean) {
  return keyOf(await session.table(schema, table), readOnly);
}

/** One statement, written once: as it runs, with parameters, and as the user reads it, with the values in. */
function statement(engine: Engine, parts: Part[], expect?: number, probe?: Step['probe']): Step & { review: string } {
  const params: Value[] = [];
  let sql = '';
  let review = '';
  for (const part of parts) {
    if (typeof part === 'string') {
      sql += part;
      review += part;
      continue;
    }
    params.push(part.value);
    sql += engine === 'postgresql' ? `$${params.length}` : '?';
    review += written(engine, part.value);
  }
  return { sql, params, review, ...(expect !== undefined && { expect }), ...(probe && { probe }) };
}

function written(engine: Engine, value: Value): string {
  if (value === null) return 'NULL';
  if (typeof value === 'string') return literal(engine, value);
  return engine === 'postgresql' ? `'\\x${value.hex}'::bytea` : `X'${value.hex}'`;
}

/** The statements of the changes, one for each, in order. */
export function buildChanges(engine: Engine, structure: TableStructure, key: string[], { schema, table }: Table, changes: RowChange[]) {
  const quoted = (name: string) => quoteName(engine, name);
  const from = `${quoted(schema)}.${quoted(table)}`;
  const mysqlLike = engine === 'mysql' || engine === 'mariadb';
  const columns = new Map(structure.columns.map((column) => [column.name, column]));
  const columnOf = (name: string): ColumnInfo => {
    const found = columns.get(name);
    if (!found) throw new Invalid(`The table has no column ${name}`);
    return found;
  };

  /** `column = value` as the column's type needs it to be said. */
  const matches = (name: string, value: Value): Part[] => {
    const { type } = columnOf(name);
    const column = quoted(name);
    if (value === null) return [`${column} IS NULL`];
    // JSON and XML have no equality of their own on every Engine: their text is compared.
    if (/^(json|jsonb|xml)$/i.test(type)) {
      if (engine === 'postgresql') return [`${column}::text = `, param(value)];
      if (mysqlLike) return [`CAST(${column} AS CHAR) = `, param(value)];
    }
    // Compared as text, a decimal would be taken for a float, and not match past 15 digits.
    if (mysqlLike && /^(decimal|numeric)/i.test(type)) return [`${column} = CAST(`, param(value), ' AS DECIMAL(65,30))'];
    return [`${column} = `, param(value)];
  };
  const all = (conditions: Part[][]): Part[] => conditions.flatMap((condition, at) => (at ? [' AND ', ...condition] : condition));

  const rowOf = (given: Record<string, Value>): Part[][] => {
    const names = Object.keys(given);
    if (names.length !== key.length || key.some((name) => !(name in given))) {
      throw new Invalid(`The row is found by the key ${key.join(', ')}, and by nothing else`);
    }
    if (key.some((name) => given[name] === null)) throw new Invalid('A key value cannot be NULL');
    return key.map((name) => matches(name, given[name]!));
  };
  const rowText = (given: Record<string, Value>) =>
    key.map((name) => `${name} = ${typeof given[name] === 'string' ? given[name] : JSON.stringify(given[name])}`).join(', ');

  const objectIn = (given: unknown, what: string) => {
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Invalid(`${what} is not given`);
  };
  const built = changes.map((change, at) => {
    try {
      if (change.kind === 'insert') objectIn(change.values, 'The values');
      else {
        objectIn(change.key, 'The key');
        if (change.kind === 'update') {
          objectIn(change.original, 'The original values');
          objectIn(change.set, 'What is set');
        }
      }
      if (change.kind === 'insert') {
        const given = Object.entries(change.values);
        for (const [name] of given) columnOf(name);
        const set = given.filter((entry): entry is [string, Value] => !isDefault(entry[1]));
        if (!set.length) {
          return statement(engine, [`INSERT INTO ${from} ` + (mysqlLike ? '() VALUES ()' : 'DEFAULT VALUES')]);
        }
        const values = set.flatMap(([, value], index): Part[] => (index ? [', ', param(value)] : [param(value)]));
        return statement(engine, [`INSERT INTO ${from} (${set.map(([name]) => quoted(name)).join(', ')}) VALUES (`, ...values, ')']);
      }
      const rowKey = rowOf(change.key);
      const probe = statement(engine, [`SELECT 1 FROM ${from} WHERE `, ...all(rowKey)]);
      const found = { sql: probe.sql, params: probe.params };
      if (change.kind === 'delete') {
        const original = Object.entries(change.original ?? {}).filter(([name]) => !key.includes(name));
        const conditions = [...rowKey, ...original.map(([name, value]) => matches(name, value))];
        return statement(engine, [`DELETE FROM ${from} WHERE `, ...all(conditions)], 1, found);
      }
      const set = Object.entries(change.set);
      if (!set.length) throw new Invalid('Nothing is set');
      const assigns = set.flatMap(([name, cell], index): Part[] => {
        columnOf(name);
        if (isDefault(cell) && engine === 'sqlite') throw new Invalid('SQLite cannot set a column to its default');
        return [index ? ', ' : '', `${quoted(name)} = `, isDefault(cell) ? 'DEFAULT' : param(cell)];
      });
      const originals = set
        .filter(([name]) => !key.includes(name))
        .map(([name]) => {
          if (!(name in change.original)) throw new Invalid(`The original value of ${name} is not given`);
          return matches(name, change.original[name]!);
        });
      return statement(engine, [`UPDATE ${from} SET `, ...assigns, ' WHERE ', ...all([...rowKey, ...originals])], 1, found);
    } catch (error) {
      if (error instanceof Invalid) throw Object.assign(error, { at });
      throw error;
    }
  });
  return { steps: built, review: built.map(({ review }) => `${review};`), rowText };
}

/**
 * Turns changes to a table into statements, and with `apply` runs them in one transaction. Whatever fails,
 * nothing is applied: a row that changed or vanished, or what the database refuses.
 */
export async function changeTable(
  engine: Engine,
  session: Session,
  request: Pick<GridChangesRequest, 'schema' | 'table' | 'changes' | 'apply' | 'confirmed'>,
  readOnly: boolean,
  /** The Connection, for its Confirm writes; without it nothing is asked. */
  target?: Parameters<typeof safetyOf>[0] & { name: string },
): Promise<GridChangesResult> {
  const { schema, table, changes } = request;
  const structure = await session.table(schema, table);
  const editable = keyOf(structure, readOnly);
  if (!editable.editable) return { statements: [], failure: { kind: 'notEditable', message: editable.reason } };
  let built: ReturnType<typeof buildChanges>;
  try {
    built = buildChanges(engine, structure, editable.key, { schema, table }, changes);
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return { statements: [], failure: { kind: 'invalid', message: error.message, change: (error as { at?: number }).at } };
  }
  const { review } = built;
  if (!request.apply) return { statements: review };
  if (target) {
    const { confirmWrites, tier } = safetyOf(target);
    const sql = review.join('\n');
    const asked = toConfirm(engine, review, { confirmWrites, manual: false, inTransaction: false });
    if (asked.length) {
      const approval = createHash('sha256')
        .update(JSON.stringify([target.name, tier, schema, table, sql, asked]))
        .digest('base64url');
      if (request.confirmed !== approval) {
        let from = 0;
        const places = review.map((statement) => {
          const place = { from, to: from + statement.length };
          from = place.to + 1;
          return place;
        });
        const confirm: WritesToConfirm = {
          connection: target.name,
          tier,
          statements: asked.map(({ index, noWhere }) => ({ ...places[index]!, ...(noWhere && { noWhere }) })),
          approval,
        };
        return { statements: review, confirm };
      }
    }
  }
  const outcome = await session.apply(built.steps.map(({ sql, params, expect, probe }) => ({ sql, params, expect, probe })));
  if (outcome.done) return { statements: review, applied: true };
  const change = changes[outcome.at]!;
  const failure = ((): GridChangeFailure => {
    if ('error' in outcome) return { kind: 'error', message: outcome.error, change: outcome.at };
    const row = change.kind === 'insert' ? '' : ` (${built.rowText(change.key)})`;
    if (outcome.affected > 1) {
      return { kind: 'error', message: `The change of the row${row} matched ${outcome.affected} rows`, change: outcome.at };
    }
    return outcome.found === false
      ? { kind: 'vanished', message: `The row${row} is gone: someone deleted it`, change: outcome.at }
      : { kind: 'changed', message: `The row${row} has been changed by someone else`, change: outcome.at };
  })();
  return { statements: review, failure };
}

/** `POST /api/grid/edit` and `POST /api/grid/changes`: what can be changed in a table, and changing it. */
export function changeRoutes(
  app: FastifyInstance,
  sessionOf: (ref: ConnectionRef) => { session: Session; engine: Engine; readOnly: boolean; target?: Parameters<typeof safetyOf>[0] & { name: string } },
) {
  const text = { type: 'string' };
  const where = { id: text, project: text, schema: text, table: text };
  const found = ({ id, project }: ConnectionRef) => {
    const own = sessionOf({ id, ...(project !== undefined && { project }) });
    if (own.session.lost()) throw httpError(409, 'Not connected');
    return own;
  };
  app.post<{ Body: GridEditRequest }>(
    API_PATHS.gridEdit,
    { schema: { body: { type: 'object', required: ['id', 'schema', 'table'], properties: where } } },
    async (req): Promise<GridEditable> => {
      const { session, readOnly } = found(req.body);
      return editableOf(session, req.body, readOnly);
    },
  );
  app.post<{ Body: GridChangesRequest }>(
    API_PATHS.gridChanges,
    {
      schema: {
        body: {
          type: 'object',
          required: ['id', 'schema', 'table', 'changes'],
          properties: {
            ...where,
            apply: { type: 'boolean' },
            confirmed: text,
            changes: {
              type: 'array',
              items: {
                type: 'object',
                required: ['kind'],
                properties: { kind: { enum: ['insert', 'update', 'delete'] } },
              },
            },
          },
        },
      },
    },
    async (req): Promise<GridChangesResult> => {
      const { session, engine, readOnly, target } = found(req.body);
      return changeTable(engine, session, req.body, readOnly, target);
    },
  );
}
