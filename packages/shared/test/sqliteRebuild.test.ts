import { describe, expect, it } from 'vitest';
import type { TableStructure } from '../src/index.ts';
import { indexSql } from '../src/indexChanges.ts';
import { columnSql, type ColumnChange } from '../src/schemaChanges.ts';
import { rebuilds, sqliteSql } from '../src/sqliteRebuild.ts';

const table = { schema: 'main', table: 'orders' };
const structure: TableStructure = {
  columns: [
    { name: 'id', type: 'INTEGER', nullable: false },
    { name: 'note', type: 'TEXT', nullable: true },
    { name: 'qty', type: 'INTEGER', nullable: false, default: '1' },
    { name: 'parent', type: 'INTEGER', nullable: true },
  ],
  keys: [
    { name: 'PRIMARY', primary: true, columns: ['id'] },
    { name: 'sqlite_autoindex_orders_1', columns: ['note'] },
  ],
  foreignKeys: [
    {
      name: 'parent',
      columns: ['parent'],
      references: { schema: 'main', table: 'orders', columns: ['id'] },
      onDelete: 'CASCADE',
      onUpdate: 'NO ACTION',
    },
  ],
  indexes: [{ name: 'by_qty', columns: ['qty'] }],
  checks: [{ name: 'check 1', expression: 'qty >= 0' }],
  triggers: [],
};
const text = { name: 'note', type: 'TEXT', nullable: true };

describe('SQLite changes that ALTER can make', () => {
  it('adds and renames a column without a rebuild', () => {
    const changes: ColumnChange[] = [
      { kind: 'rename', from: 'note', to: 'memo' },
      { kind: 'add', column: { name: 'extra', type: 'TEXT', nullable: true } },
      { kind: 'add', column: { name: 'flag', type: 'INTEGER', nullable: false, default: '0' } },
    ];
    expect(rebuilds('sqlite', changes, structure)).toBe(false);
    expect(columnSql('sqlite', table, changes, structure)).toEqual([
      'ALTER TABLE "main"."orders" RENAME COLUMN "note" TO "memo";',
      'ALTER TABLE "main"."orders" ADD COLUMN "extra" TEXT;',
      'ALTER TABLE "main"."orders" ADD COLUMN "flag" INTEGER NOT NULL DEFAULT 0;',
    ]);
  });

  it('drops a column that nothing uses without a rebuild', () => {
    expect(columnSql('sqlite', table, [{ kind: 'drop', name: 'missing' }], structure)).toEqual([
      'ALTER TABLE "main"."orders" DROP COLUMN "missing";',
    ]);
  });

  it('adds, drops and renames an index; a renamed one is made again under its new name', () => {
    expect(
      indexSql(
        'sqlite',
        table,
        [
          { kind: 'drop', name: 'old' },
          { kind: 'rename', from: 'by_qty', to: 'qty_idx' },
          { kind: 'add', index: { name: 'u', columns: ['note', 'qty'], unique: true } },
        ],
        structure,
      ),
    ).toEqual([
      'DROP INDEX "main"."old";',
      'DROP INDEX "main"."by_qty";',
      'CREATE INDEX "main"."qty_idx" ON "orders" ("qty");',
      'CREATE UNIQUE INDEX "main"."u" ON "orders" ("note", "qty");',
    ]);
  });
});

describe('SQLite changes that rebuild the table', () => {
  const change: ColumnChange = {
    kind: 'change',
    name: 'note',
    from: text,
    to: { name: 'note', type: 'VARCHAR(5)', nullable: false, default: "'x'" },
  };

  it('says which changes are rebuilds', () => {
    expect(rebuilds('sqlite', [change], structure)).toBe(true);
    expect(rebuilds('sqlite', [{ kind: 'drop', name: 'qty' }], structure)).toBe(true);
    expect(rebuilds('sqlite', [{ kind: 'add', column: { name: 'z', type: 'INTEGER', nullable: false } }], structure)).toBe(true);
    expect(rebuilds('mysql', [change], structure)).toBe(false);
  });

  it('copies the rows into a new table with the keys, checks and indexes, then swaps it in', () => {
    expect(columnSql('sqlite', table, [{ kind: 'rename', from: 'qty', to: 'amount' }, change], structure)).toEqual([
      'PRAGMA foreign_keys = OFF;',
      `CREATE TABLE "main"."agentable_rebuild_orders" (
  "id" INTEGER NOT NULL,
  "note" VARCHAR(5) NOT NULL DEFAULT 'x',
  "amount" INTEGER NOT NULL DEFAULT 1,
  "parent" INTEGER,
  PRIMARY KEY ("id"),
  UNIQUE ("note"),
  FOREIGN KEY ("parent") REFERENCES "orders" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CHECK (amount >= 0)
);`,
      'INSERT INTO "main"."agentable_rebuild_orders" ("id", "note", "amount", "parent") SELECT "id", "note", "qty", "parent" FROM "main"."orders";',
      'DROP TABLE "main"."orders";',
      'ALTER TABLE "main"."agentable_rebuild_orders" RENAME TO "orders";',
      'CREATE INDEX "main"."by_qty" ON "orders" ("amount");',
    ]);
  });

  it('leaves out a dropped column and what is keyed on it; adds new columns and indexes', () => {
    const sql = sqliteSql(
      table,
      [
        { kind: 'drop', name: 'qty' },
        { kind: 'add', column: { name: 'z', type: 'INTEGER', nullable: true } },
      ],
      [{ kind: 'add', index: { name: 'by_z', columns: ['z'], unique: false } }],
      structure,
    );
    expect(sql[1]).not.toContain('"qty" ');
    expect(sql[1]).toContain('"z" INTEGER');
    expect(sql[2]).toContain('("id", "note", "parent") SELECT "id", "note", "parent"');
    expect(sql.at(-2)).toBe('ALTER TABLE "main"."agentable_rebuild_orders" RENAME TO "orders";');
    expect(sql.at(-1)).toBe('CREATE INDEX "main"."by_z" ON "orders" ("z");');
    expect(sql.join('\n')).not.toContain('by_qty');
  });

  it('asks for the structure', () => {
    expect(() => columnSql('sqlite', table, [change])).toThrow(/structure/);
  });
});
