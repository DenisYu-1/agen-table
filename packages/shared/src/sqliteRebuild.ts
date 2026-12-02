/**
 * Changing a table in SQLite. It can add, rename and drop a column and make an index, but cannot change a
 * column's type, nullability or default. Those changes (and the drop of a column that something uses) are done
 * by a table rebuild: a new table is made with the final columns and the rows are copied into it, the old one is
 * dropped and the new one takes its name, all in one transaction.
 *
 * A rebuild keeps the columns, the primary key, unique keys, foreign keys, checks and indexes the table was read
 * with. It does not keep what the structure does not say: `AUTOINCREMENT`, collations, generated columns,
 * partial indexes, and triggers on the table.
 */
import type { Engine, TableStructure } from './index.ts';
import { quoteName } from './sql.ts';

// The changes as `schemaChanges.ts` and `indexChanges.ts` tell them, in the shape this needs: those files
// use this one, so they are not imported here.
interface ColumnDraft {
  name: string;
  type: string;
  nullable: boolean;
  default?: string;
}
type ColumnChange =
  | { kind: 'add'; column: ColumnDraft }
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'change'; name: string; from: ColumnDraft; to: ColumnDraft }
  | { kind: 'drop'; name: string };
type IndexChange =
  | { kind: 'add'; index: { name: string; columns: string[]; unique: boolean } }
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'drop'; name: string };

type Table = { schema: string; table: string };
type Made = { name: string; columns: string[]; unique: boolean };

const q = (name: string) => quoteName('sqlite', name);
const fallbackOf = ({ default: fallback }: ColumnDraft) => fallback?.trim() || undefined;
/** An expression (it has a parenthesis) is written as it is; a name is quoted. */
const inIndex = (column: string) => (column.includes('(') ? column : q(column));

/** The words of an expression, lower case. */
const wordsOf = (expression: string): string[] => expression.toLowerCase().match(/[\w$]+/g) ?? [];

/** Whether a column is in a key, an index, a foreign key or a check of the table. */
const used = (name: string, structure: TableStructure) =>
  [...structure.keys, ...structure.indexes, ...structure.foreignKeys].some(({ columns }) => columns.includes(name)) ||
  structure.checks.some(({ expression }) => wordsOf(expression).includes(name.toLowerCase()));

/** Whether SQLite can make the change with `ALTER TABLE`. */
function alterable(change: ColumnChange, structure: TableStructure): boolean {
  switch (change.kind) {
    case 'rename':
      return true;
    case 'change':
      return false;
    case 'add':
      return change.column.nullable || fallbackOf(change.column) !== undefined;
    case 'drop':
      return !used(change.name, structure);
  }
}

/** Whether the changes to the columns are done by a table rebuild, which the preview should say. */
export const rebuilds = (engine: Engine, columns: readonly ColumnChange[], structure?: TableStructure): boolean =>
  engine === 'sqlite' && structure !== undefined && columns.some((change) => !alterable(change, structure));

const definition = (column: ColumnDraft) =>
  [
    q(column.name),
    column.type.trim(),
    column.nullable ? '' : 'NOT NULL',
    fallbackOf(column) ? `DEFAULT ${fallbackOf(column)}` : '',
  ]
    .filter(Boolean)
    .join(' ');

const createIndex = (schema: string, table: string, { name, columns, unique }: Made) =>
  `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${q(schema)}.${q(name)} ON ${q(table)} (${columns.map(inIndex).join(', ')});`;

/** The indexes the table is to have, in order: those read that stay, then those added. */
function finalIndexes(structure: TableStructure, changes: readonly IndexChange[]): Made[] {
  const kept = structure.indexes
    .filter(({ name }) => !changes.some((change) => change.kind === 'drop' && change.name === name))
    .map(({ name, columns, unique }): Made => {
      const renamed = changes.find((change) => change.kind === 'rename' && change.from === name);
      return { name: renamed?.kind === 'rename' ? renamed.to : name, columns, unique: unique === true };
    });
  return [...kept, ...changes.flatMap((change) => (change.kind === 'add' ? [change.index] : []))];
}

function rebuild(
  { schema, table }: Table,
  columns: readonly ColumnChange[],
  indexes: readonly IndexChange[],
  structure: TableStructure,
): string[] {
  const renamed = new Map<string, string>();
  const dropped = new Set<string>();
  const changed = new Map<string, ColumnDraft>();
  for (const change of columns) {
    if (change.kind === 'rename') renamed.set(change.from, change.to);
    else if (change.kind === 'drop') dropped.add(change.name);
    else if (change.kind === 'change') changed.set(change.from.name, change.to);
  }
  const now = (name: string) => renamed.get(name) ?? name;
  const kept = structure.columns.filter(({ name }) => !dropped.has(name));
  const final: ColumnDraft[] = [
    ...kept.map((column) => changed.get(column.name) ?? { ...column, name: now(column.name) }),
    ...columns.flatMap((change) => (change.kind === 'add' ? [change.column] : [])),
  ];
  const mapped = (names: string[]) => names.map((name) => (name.includes('(') ? name : now(name)));
  const lost = (names: string[]) => names.some((name) => dropped.has(name));

  const keys = structure.keys
    .filter(({ columns: on }) => !lost(on))
    .map(({ primary, columns: on }) => `${primary ? 'PRIMARY KEY' : 'UNIQUE'} (${mapped(on).map(q).join(', ')})`);
  const foreign = structure.foreignKeys
    .filter(({ columns: on }) => !lost(on))
    .map(({ columns: on, references, onDelete, onUpdate }) => {
      const there = (name: string) => (references.table === table ? now(name) : name);
      return `FOREIGN KEY (${mapped(on).map(q).join(', ')}) REFERENCES ${q(references.table)} (${references.columns.map((name) => q(there(name))).join(', ')}) ON DELETE ${onDelete} ON UPDATE ${onUpdate}`;
    });
  // A check on a dropped column goes with it; one on a renamed column says its new name (found by its words).
  const rename = (expression: string) =>
    expression.replace(/[\w$]+/g, (word) => [...renamed].find(([from]) => from.toLowerCase() === word.toLowerCase())?.[1] ?? word);
  const checks = structure.checks
    .filter(({ expression }) => !wordsOf(expression).some((word) => [...dropped].some((name) => name.toLowerCase() === word)))
    .map(({ name, expression }) =>
      /^check \d+$/.test(name) ? `CHECK (${rename(expression)})` : `CONSTRAINT ${q(name)} CHECK (${rename(expression)})`,
    );

  const next = `agentable_rebuild_${table}`;
  const on = (name: string) => `${q(schema)}.${q(name)}`;
  const copied = kept.map(({ name }) => name);
  return [
    // The driver turns foreign keys off around the transaction: dropping a table must not act on the rows that refer to it.
    'PRAGMA foreign_keys = OFF;',
    `CREATE TABLE ${on(next)} (\n  ${[...final.map(definition), ...keys, ...foreign, ...checks].join(',\n  ')}\n);`,
    ...(copied.length
      ? [
          `INSERT INTO ${on(next)} (${copied.map((name) => q(now(name))).join(', ')}) SELECT ${copied.map(q).join(', ')} FROM ${on(table)};`,
        ]
      : []),
    `DROP TABLE ${on(table)};`,
    `ALTER TABLE ${on(next)} RENAME TO ${q(table)};`,
    ...finalIndexes(structure, indexes)
      .filter(({ columns: of }) => !lost(of))
      .map((index) => createIndex(schema, table, { ...index, columns: mapped(index.columns) })),
  ];
}

/** The statements for the changes of a table's columns and indexes in SQLite. */
export function sqliteSql(
  { schema, table }: Table,
  columns: readonly ColumnChange[],
  indexes: readonly IndexChange[],
  structure: TableStructure | undefined,
): string[] {
  if (!structure) throw new Error('Changing an SQLite table needs its structure');
  if (rebuilds('sqlite', columns, structure)) return rebuild({ schema, table }, columns, indexes, structure);
  const alter = `ALTER TABLE ${q(schema)}.${q(table)}`;
  const index = (change: IndexChange): string[] => {
    switch (change.kind) {
      case 'add':
        return [createIndex(schema, table, change.index)];
      case 'drop':
        return [`DROP INDEX ${q(schema)}.${q(change.name)};`];
      case 'rename': {
        const read = structure.indexes.find(({ name }) => name === change.from);
        return [
          `DROP INDEX ${q(schema)}.${q(change.from)};`,
          ...(read ? [createIndex(schema, table, { name: change.to, columns: read.columns, unique: read.unique === true })] : []),
        ];
      }
    }
  };
  const column = (change: ColumnChange): string[] => {
    switch (change.kind) {
      case 'add':
        return [`${alter} ADD COLUMN ${definition(change.column)};`];
      case 'rename':
        return [`${alter} RENAME COLUMN ${q(change.from)} TO ${q(change.to)};`];
      case 'drop':
        return [`${alter} DROP COLUMN ${q(change.name)};`];
      case 'change':
        return [];
    }
  };
  return [
    ...indexes.filter(({ kind }) => kind !== 'add').flatMap(index),
    ...columns.flatMap(column),
    ...indexes.filter(({ kind }) => kind === 'add').flatMap(index),
  ];
}
