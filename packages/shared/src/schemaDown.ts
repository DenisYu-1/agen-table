/**
 * The down step of a schema change, for formats that have one (Migrations): the statements that undo it as far as
 * they can, and what they cannot restore. Best effort: a dropped column's data, or values cut by a narrower type,
 * are gone, and each such part is listed in `lossy` so a generator can mark it in a comment.
 */
import type { Engine } from './index.ts';
import { schemaSql, type IndexChange, type IndexDraft } from './indexChanges.ts';
import type { ColumnChange, ColumnDraft } from './schemaChanges.ts';

/** Everything a generator is told about a change: the changes, and the table as it was read before them. */
export interface SchemaChange {
  engine: Engine;
  schema: string;
  table: string;
  columns: ColumnChange[];
  indexes: IndexChange[];
  /** The columns and indexes as they were read; a dropped one is put back from here. */
  before: { columns: ColumnDraft[]; indexes: IndexDraft[] };
}

export interface Down {
  statements: string[];
  /** What the statements cannot restore, one sentence each. */
  lossy: string[];
}

export function downOf({ engine, schema, table, columns, indexes, before }: SchemaChange): Down {
  // SQLite changes are made by `ALTER` or a table rebuild decided from the structure, and the structure after the
  // change is not known here, so the down step is not generated.
  if (engine === 'sqlite') return { statements: [], lossy: ['SQLite: the change is not undone here; undo it by hand'] };
  const lossy: string[] = [];
  const column = (name: string) => before.columns.find((one) => one.name === name);
  const index = (name: string) => before.indexes.find((one) => one.name === name);

  const undoColumn = (change: ColumnChange): ColumnChange[] => {
    switch (change.kind) {
      case 'add':
        return [{ kind: 'drop', name: change.column.name }];
      case 'rename':
        return [{ kind: 'rename', from: change.to, to: change.from }];
      case 'change': {
        const { from, to } = change;
        if (from.type !== to.type) {
          lossy.push(`Column "${to.name}": the type is changed back, but values that were cut or converted stay so`);
        }
        return [{ kind: 'change', name: to.name, from: to, to: { ...from, name: to.name } }];
      }
      case 'drop': {
        const known = column(change.name);
        if (!known) {
          lossy.push(`Column "${change.name}" cannot be added again: its definition is not known`);
          return [];
        }
        lossy.push(`Column "${change.name}" is added again empty: its data is not restored`);
        return [{ kind: 'add', column: known }];
      }
    }
  };
  const undoIndex = (change: IndexChange): IndexChange[] => {
    switch (change.kind) {
      case 'add':
        return [{ kind: 'drop', name: change.index.name }];
      case 'rename':
        return [{ kind: 'rename', from: change.to, to: change.from }];
      case 'drop': {
        const known = index(change.name);
        if (!known) {
          lossy.push(`Index "${change.name}" cannot be created again: its definition is not known`);
          return [];
        }
        return [{ kind: 'add', index: known }];
      }
    }
  };

  // The last change is undone first; `schemaSql` then puts the statements in an order that works.
  const undoneColumns = [...columns].reverse().flatMap(undoColumn);
  const undoneIndexes = [...indexes].reverse().flatMap(undoIndex);
  return { statements: schemaSql(engine, { schema, table }, undoneColumns, undoneIndexes), lossy };
}
