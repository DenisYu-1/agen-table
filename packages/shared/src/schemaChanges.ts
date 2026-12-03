/**
 * Changing a table's columns: the form's rows, the changes they make, and the SQL of each change for an Engine.
 * Later formats (Migrations) take the same `ColumnChange` list and say it their own way.
 */
import type { ColumnInfo, Engine, TableStructure } from './index.ts';
import { sqliteSql } from './sqliteRebuild.ts';
import { quoteName } from './sql.ts';

/** A column as the form holds it. */
export interface ColumnDraft {
  name: string;
  type: string;
  nullable: boolean;
  /** An SQL expression, as it is written after `DEFAULT`; none or blank for no default. */
  default?: string;
}

/** A row of the form: a column that was read, or one that is added; its draft is what it is to be. */
export interface ColumnRow {
  /** What was read; none for a column that is added. */
  original?: ColumnDraft;
  draft: ColumnDraft;
  /** To be removed. */
  removed?: true;
}

export type ColumnChange =
  | { kind: 'add'; column: ColumnDraft }
  | { kind: 'rename'; from: string; to: string }
  /** `to.name` is the column's name after any rename. */
  | { kind: 'change'; name: string; from: ColumnDraft; to: ColumnDraft }
  | { kind: 'drop'; name: string };

export const rowsOf = (columns: readonly ColumnInfo[]): ColumnRow[] =>
  columns.map(({ name, type, nullable, default: fallback }) => {
    const draft: ColumnDraft = { name, type, nullable, ...(fallback !== undefined && { default: fallback }) };
    return { original: draft, draft };
  });

/** The default of a draft, if it has one. */
const defaultOf = ({ default: fallback }: ColumnDraft) => fallback?.trim() || undefined;

/** What one row changes. */
export function rowChanges({ original, draft, removed }: ColumnRow): ColumnChange[] {
  if (!original) return removed ? [] : [{ kind: 'add', column: draft }];
  if (removed) return [{ kind: 'drop', name: original.name }];
  const changes: ColumnChange[] = [];
  if (draft.name !== original.name) changes.push({ kind: 'rename', from: original.name, to: draft.name });
  if (
    draft.type !== original.type ||
    draft.nullable !== original.nullable ||
    defaultOf(draft) !== defaultOf(original)
  )
    changes.push({ kind: 'change', name: draft.name, from: original, to: draft });
  return changes;
}

/** In an order that works: renames and changes, then removals, then additions. */
export function changesOf(rows: readonly ColumnRow[]): ColumnChange[] {
  const all = rows.flatMap(rowChanges);
  const of = (...kinds: ColumnChange['kind'][]) => all.filter(({ kind }) => kinds.includes(kind));
  return [...of('rename', 'change'), ...of('drop'), ...of('add')];
}

/** The statements that make the changes to a table, in the order given. */
export function columnSql(
  engine: Engine,
  { schema, table }: { schema: string; table: string },
  changes: readonly ColumnChange[],
  /** What the table was read as; SQLite needs it, to rebuild the table. */
  structure?: TableStructure,
): string[] {
  if (engine === 'sqlite') return sqliteSql({ schema, table }, changes, [], structure);
  const q = (name: string) => quoteName(engine, name);
  const alter = `ALTER TABLE ${q(schema)}.${q(table)}`;
  const definition = (column: ColumnDraft) => {
    const fallback = defaultOf(column);
    return `${q(column.name)} ${column.type} ${column.nullable ? 'NULL' : 'NOT NULL'}${fallback ? ` DEFAULT ${fallback}` : ''}`;
  };
  return changes.flatMap((change): string[] => {
    switch (change.kind) {
      case 'add':
        return [`${alter} ADD COLUMN ${definition(change.column)};`];
      case 'rename':
        return [`${alter} RENAME COLUMN ${q(change.from)} TO ${q(change.to)};`];
      case 'drop':
        return [`${alter} DROP COLUMN ${q(change.name)};`];
      case 'change': {
        const { from, to } = change;
        // MySQL and MariaDB say the whole column again.
        if (engine !== 'postgresql') return [`${alter} MODIFY COLUMN ${definition(to)};`];
        const column = `${alter} ALTER COLUMN ${q(to.name)}`;
        const fallback = defaultOf(to);
        return [
          ...(to.type !== from.type ? [`${column} TYPE ${to.type};`] : []),
          ...(to.nullable !== from.nullable ? [`${column} ${to.nullable ? 'DROP' : 'SET'} NOT NULL;`] : []),
          ...(fallback !== defaultOf(from) ? [`${column} ${fallback ? `SET DEFAULT ${fallback}` : 'DROP DEFAULT'};`] : []),
        ];
      }
    }
  });
}
