import { describe, expect, it } from 'vitest';
import { downOf, type SchemaChange } from '../src/schemaDown.ts';

const note = { name: 'note', type: 'text', nullable: true };
const base: SchemaChange = {
  engine: 'postgresql',
  schema: 'shop',
  table: 'orders',
  columns: [],
  indexes: [],
  before: { columns: [note, { name: 'qty', type: 'integer', nullable: false, default: '1' }], indexes: [] },
};

describe('the down step of a schema change', () => {
  it('undoes an added column and an added index, the index first', () => {
    const { statements, lossy } = downOf({
      ...base,
      columns: [{ kind: 'add', column: { name: 'tag', type: 'text', nullable: true } }],
      indexes: [{ kind: 'add', index: { name: 'by_tag', columns: ['tag'], unique: false } }],
    });
    expect(statements).toEqual(['DROP INDEX "shop"."by_tag";', 'ALTER TABLE "shop"."orders" DROP COLUMN "tag";']);
    expect(lossy).toEqual([]);
  });

  it('puts a dropped column back from how it was read, and says its data is not restored', () => {
    const { statements, lossy } = downOf({ ...base, columns: [{ kind: 'drop', name: 'qty' }] });
    expect(statements).toEqual(['ALTER TABLE "shop"."orders" ADD COLUMN "qty" integer NOT NULL DEFAULT 1;']);
    expect(lossy).toEqual(['Column "qty" is added again empty: its data is not restored']);
  });

  it('undoes a rename and a change in reverse order; a changed type is marked lossy', () => {
    const { statements, lossy } = downOf({
      ...base,
      columns: [
        { kind: 'rename', from: 'note', to: 'memo' },
        { kind: 'change', name: 'memo', from: note, to: { name: 'memo', type: 'varchar(10)', nullable: false } },
      ],
    });
    expect(statements).toEqual([
      'ALTER TABLE "shop"."orders" ALTER COLUMN "memo" TYPE text;',
      'ALTER TABLE "shop"."orders" ALTER COLUMN "memo" DROP NOT NULL;',
      'ALTER TABLE "shop"."orders" RENAME COLUMN "memo" TO "note";',
    ]);
    expect(lossy).toEqual(['Column "memo": the type is changed back, but values that were cut or converted stay so']);
  });

  it('creates a dropped index again, and renames an index back', () => {
    const index = { name: 'by_note', columns: ['note'], unique: true };
    const { statements, lossy } = downOf({
      ...base,
      engine: 'mysql',
      before: { ...base.before, indexes: [index] },
      indexes: [
        { kind: 'drop', name: 'by_note' },
        { kind: 'rename', from: 'a', to: 'b' },
      ],
    });
    expect(statements).toEqual([
      'ALTER TABLE `shop`.`orders` RENAME INDEX `b` TO `a`;',
      'CREATE UNIQUE INDEX `by_note` ON `shop`.`orders` (`note`);',
    ]);
    expect(lossy).toEqual([]);
  });

  it('says so when a dropped column or index was not read', () => {
    const { statements, lossy } = downOf({
      ...base,
      columns: [{ kind: 'drop', name: 'ghost' }],
      indexes: [{ kind: 'drop', name: 'ghost_ix' }],
    });
    expect(statements).toEqual([]);
    expect(lossy).toEqual([
      'Column "ghost" cannot be added again: its definition is not known',
      'Index "ghost_ix" cannot be created again: its definition is not known',
    ]);
  });
});
