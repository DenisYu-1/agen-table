/**
 * Changing a table's indexes (not its keys): the form's rows, the changes they make, and their SQL for an Engine.
 * Same shape as `schemaChanges.ts` for columns; later formats take the same `IndexChange` list.
 */
import type { Engine, IndexInfo, TableStructure } from './index.ts';
import { columnSql, type ColumnChange } from './schemaChanges.ts';
import { sqliteSql } from './sqliteRebuild.ts';
import { quoteName } from './sql.ts';

/** An index as the form holds it. */
export interface IndexDraft {
  name: string;
  /** Column names, or expressions. */
  columns: string[];
  unique: boolean;
}

/** A row of the form: an index that was read, or one that is added. */
export interface IndexRow {
  /** What was read; none for an index that is added. */
  original?: IndexDraft;
  draft: IndexDraft;
  /** To be removed. */
  removed?: true;
}

export type IndexChange =
  | { kind: 'add'; index: IndexDraft }
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'drop'; name: string };

/**
 * The indexes of a table that the form can change. In MySQL and MariaDB a unique index is listed among the keys
 * (it is a unique key there, dropped with `DROP INDEX`), so those come here as unique indexes; the primary key never does.
 */
export const editableIndexes = (engine: Engine, { keys, indexes }: Pick<TableStructure, 'keys' | 'indexes'>): IndexInfo[] =>
  engine === 'mysql' || engine === 'mariadb'
    ? [...indexes, ...keys.filter(({ primary }) => !primary).map(({ name, columns }) => ({ name, columns, unique: true as const }))]
    : indexes;

export const indexRowsOf = (indexes: readonly Pick<IndexInfo, 'name' | 'columns' | 'unique'>[]): IndexRow[] =>
  indexes.map(({ name, columns, unique }) => {
    const draft: IndexDraft = { name, columns: [...columns], unique: unique === true };
    return { original: draft, draft };
  });

/** Whether a draft can be made: it has a name and columns. */
const complete = ({ name, columns }: IndexDraft) => name.trim() !== '' && columns.length > 0;

const sameDefinition = (a: IndexDraft, b: IndexDraft) =>
  a.unique === b.unique && a.columns.length === b.columns.length && a.columns.every((column, at) => column === b.columns[at]);

/** What one row changes. A changed definition is made again: dropped, then added. */
export function indexRowChanges({ original, draft, removed }: IndexRow): IndexChange[] {
  if (!original) return removed || !complete(draft) ? [] : [{ kind: 'add', index: draft }];
  if (removed) return [{ kind: 'drop', name: original.name }];
  if (!sameDefinition(draft, original))
    return complete(draft) ? [{ kind: 'drop', name: original.name }, { kind: 'add', index: draft }] : [];
  if (draft.name !== original.name && draft.name.trim()) return [{ kind: 'rename', from: original.name, to: draft.name }];
  return [];
}

/** In an order that works: drops, then renames, then additions. */
export function indexChangesOf(rows: readonly IndexRow[]): IndexChange[] {
  const all = rows.flatMap(indexRowChanges);
  const of = (kind: IndexChange['kind']) => all.filter((change) => change.kind === kind);
  return [...of('drop'), ...of('rename'), ...of('add')];
}

/** An expression (it has a parenthesis) is written as it is; a name is quoted. */
const indexed = (engine: Engine, column: string) => (column.includes('(') ? column : quoteName(engine, column));

const statementOf = (engine: Engine, { schema, table }: { schema: string; table: string }, change: IndexChange): string => {
  const q = (name: string) => quoteName(engine, name);
  const on = `${q(schema)}.${q(table)}`;
  const mysql = engine !== 'postgresql';
  switch (change.kind) {
    case 'add': {
      const { name, columns, unique } = change.index;
      return `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${q(name)} ON ${on} (${columns.map((column) => indexed(engine, column)).join(', ')});`;
    }
    case 'rename':
      return mysql
        ? `ALTER TABLE ${on} RENAME INDEX ${q(change.from)} TO ${q(change.to)};`
        : `ALTER INDEX ${q(schema)}.${q(change.from)} RENAME TO ${q(change.to)};`;
    case 'drop':
      return mysql ? `DROP INDEX ${q(change.name)} ON ${on};` : `DROP INDEX ${q(schema)}.${q(change.name)};`;
  }
};

/** The statements that make the changes to a table's indexes, in the order given. */
export function indexSql(
  engine: Engine,
  table: { schema: string; table: string },
  changes: readonly IndexChange[],
  /** What the table was read as; SQLite needs it, to remake a renamed index. */
  structure?: TableStructure,
): string[] {
  if (engine === 'sqlite') return sqliteSql(table, [], changes, structure);
  return changes.map((change) => statementOf(engine, table, change));
}

/**
 * Everything a form changes, in one order that works: indexes dropped or renamed, then the columns,
 * then indexes added (they may use new columns).
 */
export function schemaSql(
  engine: Engine,
  table: { schema: string; table: string },
  columns: readonly ColumnChange[],
  indexes: readonly IndexChange[],
  /** What the table was read as; SQLite needs it, to rebuild the table. */
  structure?: TableStructure,
): string[] {
  if (engine === 'sqlite') return sqliteSql(table, columns, indexes, structure);
  const added = indexes.filter(({ kind }) => kind === 'add');
  return [
    ...indexSql(engine, table, indexes.filter(({ kind }) => kind !== 'add')),
    ...columnSql(engine, table, columns),
    ...indexSql(engine, table, added),
  ];
}
