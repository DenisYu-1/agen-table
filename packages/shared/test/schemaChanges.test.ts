import { describe, expect, it } from 'vitest';
import type { Engine } from '../src/index.ts';
import { changesOf, columnSql, rowsOf, type ColumnDraft, type ColumnRow } from '../src/schemaChanges.ts';

const table = { schema: 'shop', table: 'orders' };
const id: ColumnDraft = { name: 'id', type: 'int', nullable: false, default: '0' };
const note: ColumnDraft = { name: 'note', type: 'varchar(20)', nullable: true };

describe('the pending changes of a table form', () => {
  it('has none for rows as they were read', () => {
    expect(changesOf(rowsOf([id, note]))).toEqual([]);
  });

  it('tells added, renamed, changed and removed columns', () => {
    const [a, b] = rowsOf([id, note]) as [ColumnRow, ColumnRow];
    const added: ColumnRow = { draft: { name: 'qty', type: 'int', nullable: true } };
    expect(
      changesOf([
        { ...a, draft: { ...a.draft, name: 'order_id', type: 'bigint' } },
        { ...b, removed: true },
        added,
      ]),
    ).toEqual([
      { kind: 'rename', from: 'id', to: 'order_id' },
      { kind: 'change', name: 'order_id', from: id, to: { ...id, name: 'order_id', type: 'bigint' } },
      { kind: 'drop', name: 'note' },
      { kind: 'add', column: added.draft },
    ]);
  });

  it('has nothing for a column that was added and removed', () => {
    expect(changesOf([{ draft: note, removed: true }])).toEqual([]);
  });

  it('takes a blank default for none', () => {
    const [row] = rowsOf([note]) as [ColumnRow];
    expect(changesOf([{ ...row, draft: { ...note, default: ' ' } }])).toEqual([]);
  });
});

const sql = (engine: Engine, rows: ColumnRow[]) => columnSql(engine, table, changesOf(rows));
const [original] = rowsOf([id]) as [ColumnRow];
const edited = (draft: Partial<ColumnDraft>): ColumnRow => ({ ...original, draft: { ...original.draft, ...draft } });

describe.each(['mysql', 'mariadb'] as const)('the SQL of %s', (engine) => {
  it('adds, with null and default', () => {
    expect(sql(engine, [{ draft: { name: 'qty', type: 'int', nullable: false, default: '1' } }])).toEqual([
      'ALTER TABLE `shop`.`orders` ADD COLUMN `qty` int NOT NULL DEFAULT 1;',
    ]);
    expect(sql(engine, [{ draft: note }])).toEqual(['ALTER TABLE `shop`.`orders` ADD COLUMN `note` varchar(20) NULL;']);
  });
  it('renames', () => {
    expect(sql(engine, [edited({ name: 'oid' })])).toEqual(['ALTER TABLE `shop`.`orders` RENAME COLUMN `id` TO `oid`;']);
  });
  it('changes type, null and default by restating the column', () => {
    const modify = 'ALTER TABLE `shop`.`orders` MODIFY COLUMN `id`';
    expect(sql(engine, [edited({ type: 'bigint' })])).toEqual([`${modify} bigint NOT NULL DEFAULT 0;`]);
    expect(sql(engine, [edited({ nullable: true })])).toEqual([`${modify} int NULL DEFAULT 0;`]);
    expect(sql(engine, [edited({ default: undefined })])).toEqual([`${modify} int NOT NULL;`]);
  });
  it('changes a column that is renamed under its new name', () => {
    expect(sql(engine, [edited({ name: 'oid', type: 'bigint' })])).toEqual([
      'ALTER TABLE `shop`.`orders` RENAME COLUMN `id` TO `oid`;',
      'ALTER TABLE `shop`.`orders` MODIFY COLUMN `oid` bigint NOT NULL DEFAULT 0;',
    ]);
  });
  it('removes', () => {
    expect(sql(engine, [{ ...original, removed: true }])).toEqual(['ALTER TABLE `shop`.`orders` DROP COLUMN `id`;']);
  });
});

describe('the SQL of postgresql', () => {
  const alter = 'ALTER TABLE "shop"."orders"';
  it('adds', () => {
    expect(sql('postgresql', [{ draft: { name: 'qty', type: 'integer', nullable: false, default: '1' } }])).toEqual([
      `${alter} ADD COLUMN "qty" integer NOT NULL DEFAULT 1;`,
    ]);
  });
  it('renames', () => {
    expect(sql('postgresql', [edited({ name: 'oid' })])).toEqual([`${alter} RENAME COLUMN "id" TO "oid";`]);
  });
  it('changes each of type, null and default on its own', () => {
    expect(sql('postgresql', [edited({ type: 'bigint' })])).toEqual([`${alter} ALTER COLUMN "id" TYPE bigint;`]);
    expect(sql('postgresql', [edited({ nullable: true })])).toEqual([`${alter} ALTER COLUMN "id" DROP NOT NULL;`]);
    expect(sql('postgresql', [edited({ default: '5' })])).toEqual([`${alter} ALTER COLUMN "id" SET DEFAULT 5;`]);
    expect(sql('postgresql', [edited({ default: undefined })])).toEqual([`${alter} ALTER COLUMN "id" DROP DEFAULT;`]);
    const [optional] = rowsOf([note]) as [ColumnRow];
    expect(sql('postgresql', [{ ...optional, draft: { ...note, nullable: false } }])).toEqual([
      `${alter} ALTER COLUMN "note" SET NOT NULL;`,
    ]);
  });
  it('changes a renamed column under its new name', () => {
    expect(sql('postgresql', [edited({ name: 'oid', type: 'bigint' })])).toEqual([
      `${alter} RENAME COLUMN "id" TO "oid";`,
      `${alter} ALTER COLUMN "oid" TYPE bigint;`,
    ]);
  });
  it('removes', () => {
    expect(sql('postgresql', [{ ...original, removed: true }])).toEqual([`${alter} DROP COLUMN "id";`]);
  });
});

it('quotes names that hold quotes', () => {
  expect(columnSql('mysql', { schema: 'a`b', table: 't' }, [{ kind: 'drop', name: 'c`d' }])).toEqual([
    'ALTER TABLE `a``b`.`t` DROP COLUMN `c``d`;',
  ]);
});

it('has no SQL for SQLite yet', () => {
  expect(() => columnSql('sqlite', table, [{ kind: 'drop', name: 'id' }])).toThrow(/SQLite/);
});
