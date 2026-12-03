import { describe, expect, it } from 'vitest';
import { dropsData, impactOf, losesData } from '../src/schemaImpact.ts';
import type { ColumnChange, ColumnDraft } from '../src/schemaChanges.ts';

const col = (type: string, nullable = true, fallback?: string): ColumnDraft => ({
  name: 'c',
  type,
  nullable,
  ...(fallback !== undefined && { default: fallback }),
});
const change = (from: ColumnDraft, to: ColumnDraft): ColumnChange => ({ kind: 'change', name: 'c', from, to });
const kinds = (engine: Parameters<typeof impactOf>[0], columns: ColumnChange[], indexes: Parameters<typeof impactOf>[2] = []) =>
  impactOf(engine, columns, indexes).map(({ kind }) => kind);

describe('the impact of schema changes', () => {
  it('has none for a rename, a default, or no change', () => {
    for (const engine of ['mysql', 'mariadb', 'postgresql'] as const) {
      expect(impactOf(engine, [], [])).toEqual([]);
      expect(impactOf(engine, [{ kind: 'rename', from: 'a', to: 'b' }], [])).toEqual([]);
      expect(impactOf(engine, [change(col('integer'), col('integer', true, '3'))], [])).toEqual([]);
    }
  });

  it('flags a dropped column as data loss, and a rebuild on MySQL and MariaDB only', () => {
    const drop: ColumnChange[] = [{ kind: 'drop', name: 'note' }];
    expect(kinds('mysql', drop)).toEqual(['rebuild', 'data-loss']);
    expect(kinds('mariadb', drop)).toEqual(['rebuild', 'data-loss']);
    expect(kinds('postgresql', drop)).toEqual(['data-loss']);
    expect(impactOf('postgresql', drop, [])[0]!.subject).toBe('note');
  });

  it('flags narrowing a type as data loss, and widening as none', () => {
    expect(losesData(impactOf('mysql', [change(col('varchar(60)'), col('varchar(30)'))], []))).toBe(true);
    expect(losesData(impactOf('postgresql', [change(col('bigint'), col('integer'))], []))).toBe(true);
    expect(losesData(impactOf('postgresql', [change(col('numeric(10,2)'), col('numeric(10,0)'))], []))).toBe(true);
    expect(losesData(impactOf('mysql', [change(col('text'), col('varchar(20)'))], []))).toBe(true);
    expect(losesData(impactOf('mysql', [change(col('varchar(30)'), col('varchar(60)'))], []))).toBe(false);
    expect(losesData(impactOf('mysql', [change(col('int'), col('bigint'))], []))).toBe(false);
    expect(losesData(impactOf('mysql', [change(col('varchar(30)'), col('text'))], []))).toBe(false);
  });

  it('flags NOT NULL on a nullable column as data loss, and NULL as none', () => {
    expect(losesData(impactOf('postgresql', [change(col('integer'), col('integer', false))], []))).toBe(true);
    expect(losesData(impactOf('postgresql', [change(col('integer', false), col('integer'))], []))).toBe(false);
  });

  it('flags a type change as a rebuild with a lock on MySQL, MariaDB and PostgreSQL', () => {
    const edit = [change(col('integer'), col('bigint'))];
    expect(kinds('mysql', edit)).toEqual(['rebuild', 'lock']);
    expect(kinds('mariadb', edit)).toEqual(['rebuild', 'lock']);
    expect(kinds('postgresql', edit)).toEqual(['rebuild', 'lock']);
  });

  it('flags a nullability change: a rebuild on MySQL, a lock on PostgreSQL', () => {
    const edit = [change(col('integer'), col('integer', false))];
    expect(kinds('mysql', edit)).toEqual(['rebuild', 'data-loss']);
    expect(kinds('postgresql', edit)).toEqual(['lock', 'data-loss']);
  });

  it('flags a new index as a lock on PostgreSQL only, and nothing for a drop or rename', () => {
    const add = [{ kind: 'add' as const, index: { name: 'i', columns: ['a'], unique: false } }];
    expect(kinds('postgresql', [], add)).toEqual(['lock']);
    expect(kinds('mysql', [], add)).toEqual([]);
    expect(kinds('postgresql', [], [{ kind: 'drop', name: 'i' }, { kind: 'rename', from: 'a', to: 'b' }])).toEqual([]);
  });

  it('says an SQLite change other than a rename or an added column is a rebuild', () => {
    expect(kinds('sqlite', [{ kind: 'drop', name: 'x' }])).toEqual(['rebuild', 'data-loss']);
    expect(kinds('sqlite', [change(col('integer'), col('text'))])).toEqual(['rebuild']);
    expect(kinds('sqlite', [{ kind: 'rename', from: 'a', to: 'b' }])).toEqual([]);
    expect(kinds('sqlite', [{ kind: 'add', column: col('integer') }])).toEqual([]);
  });

  it('with the structure, says an SQLite rebuild only for what ALTER TABLE cannot do', () => {
    const structure = { columns: [], keys: [], foreignKeys: [], indexes: [], checks: [], triggers: [] };
    const used = { ...structure, indexes: [{ name: 'i', columns: ['x'] }] } as unknown as Parameters<typeof impactOf>[3];
    const drop: ColumnChange[] = [{ kind: 'drop', name: 'x' }];
    expect(impactOf('sqlite', drop, [], structure).map(({ kind }) => kind)).toEqual(['data-loss']);
    expect(impactOf('sqlite', drop, [], used).map(({ kind }) => kind)).toEqual(['rebuild', 'data-loss']);
    expect(impactOf('sqlite', [{ kind: 'add', column: col('integer', false) }], [], structure).map(({ kind }) => kind)).toEqual(['rebuild']);
  });
});

describe('the statements that delete data', () => {
  it('are a dropped column or table, but not the drop of the old table in a rebuild', () => {
    expect(dropsData(['ALTER TABLE "main"."t" DROP COLUMN "a";'])).toBe(true);
    expect(dropsData(['alter table t drop  column a'])).toBe(true);
    expect(dropsData(['DROP TABLE "main"."t";'])).toBe(true);
    expect(dropsData(['ALTER TABLE "t" ADD COLUMN "a" TEXT;', 'DROP INDEX "i";'])).toBe(false);
    expect(
      dropsData(['PRAGMA foreign_keys = OFF;', 'CREATE TABLE "main"."agentable_rebuild_t" (id int);', 'DROP TABLE "main"."t";', 'ALTER TABLE "main"."agentable_rebuild_t" RENAME TO "t";']),
    ).toBe(false);
  });
});
