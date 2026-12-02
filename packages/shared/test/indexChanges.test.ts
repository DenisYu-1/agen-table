import { describe, expect, it } from 'vitest';
import { columnSql, type ColumnChange } from '../src/schemaChanges.ts';
import {
  indexChangesOf,
  indexRowsOf,
  indexSql,
  schemaSql,
  type IndexDraft,
  type IndexRow,
} from '../src/indexChanges.ts';

const table = { schema: 'shop', table: 'orders' };
const byNote: IndexDraft = { name: 'by_note', columns: ['note'], unique: false };
const [original] = indexRowsOf([{ name: 'by_note', columns: ['note'] }]) as [IndexRow];
const edited = (draft: Partial<IndexDraft>): IndexRow => ({ ...original, draft: { ...byNote, ...draft } });
const sql = (engine: 'mysql' | 'mariadb' | 'postgresql', rows: IndexRow[]) =>
  indexSql(engine, table, indexChangesOf(rows));

describe('the pending changes of the indexes', () => {
  it('has none as they were read', () => {
    expect(indexChangesOf(indexRowsOf([{ name: 'u', columns: ['a', 'b'], unique: true }]))).toEqual([]);
  });
  it('tells add, rename and drop; a changed definition is a drop and an add', () => {
    expect(indexChangesOf([edited({ name: 'n2' })])).toEqual([{ kind: 'rename', from: 'by_note', to: 'n2' }]);
    expect(indexChangesOf([{ ...original, removed: true }])).toEqual([{ kind: 'drop', name: 'by_note' }]);
    expect(indexChangesOf([edited({ unique: true })])).toEqual([
      { kind: 'drop', name: 'by_note' },
      { kind: 'add', index: { ...byNote, unique: true } },
    ]);
    expect(indexChangesOf([edited({ name: 'n2', columns: ['a', 'b'] })])).toEqual([
      { kind: 'drop', name: 'by_note' },
      { kind: 'add', index: { name: 'n2', columns: ['a', 'b'], unique: false } },
    ]);
  });
  it('leaves out an index that is added and removed, or not yet complete', () => {
    expect(indexChangesOf([{ draft: byNote, removed: true }])).toEqual([]);
    expect(indexChangesOf([{ draft: { name: '', columns: ['a'], unique: false } }])).toEqual([]);
    expect(indexChangesOf([{ draft: { name: 'x', columns: [], unique: false } }])).toEqual([]);
  });
});

describe.each(['mysql', 'mariadb'] as const)('the index SQL of %s', (engine) => {
  it('adds, unique and with many columns', () => {
    expect(sql(engine, [{ draft: { name: 'u', columns: ['a', 'b'], unique: true } }])).toEqual([
      'CREATE UNIQUE INDEX `u` ON `shop`.`orders` (`a`, `b`);',
    ]);
  });
  it('renames and drops', () => {
    expect(sql(engine, [edited({ name: 'n2' })])).toEqual(['ALTER TABLE `shop`.`orders` RENAME INDEX `by_note` TO `n2`;']);
    expect(sql(engine, [{ ...original, removed: true }])).toEqual(['DROP INDEX `by_note` ON `shop`.`orders`;']);
  });
});

describe('the index SQL of postgresql', () => {
  it('adds, renames and drops', () => {
    expect(sql('postgresql', [{ draft: { name: 'u', columns: ['a', 'b'], unique: true } }])).toEqual([
      'CREATE UNIQUE INDEX "u" ON "shop"."orders" ("a", "b");',
    ]);
    expect(sql('postgresql', [edited({ name: 'n2' })])).toEqual(['ALTER INDEX "shop"."by_note" RENAME TO "n2";']);
    expect(sql('postgresql', [{ ...original, removed: true }])).toEqual(['DROP INDEX "shop"."by_note";']);
  });
});

it('writes an expression as it is, not as a name', () => {
  expect(sql('postgresql', [{ draft: { name: 'lower_note', columns: ['lower(note)'], unique: false } }])).toEqual([
    'CREATE INDEX "lower_note" ON "shop"."orders" (lower(note));',
  ]);
});

it('has no SQL for SQLite yet', () => {
  expect(() => indexSql('sqlite', table, [{ kind: 'drop', name: 'x' }])).toThrow(/SQLite/);
});

describe('the statements of columns and indexes together', () => {
  it('drops indexes before columns go and adds them after columns come', () => {
    const columns: ColumnChange[] = [
      { kind: 'drop', name: 'note' },
      { kind: 'add', column: { name: 'qty', type: 'int', nullable: true } },
    ];
    const statements = schemaSql('mysql', table, columns, [
      { kind: 'drop', name: 'by_note' },
      { kind: 'add', index: { name: 'by_qty', columns: ['qty'], unique: false } },
    ]);
    expect(statements).toEqual([
      'DROP INDEX `by_note` ON `shop`.`orders`;',
      ...columnSql('mysql', table, columns),
      'CREATE INDEX `by_qty` ON `shop`.`orders` (`qty`);',
    ]);
  });
});
