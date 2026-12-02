import { beforeAll, describe, expect, it } from 'vitest';
import { changesOf, columnSql, rowsOf, type ColumnRow } from '@agentable/shared/schemaChanges';
import { indexChangesOf, indexRowsOf, schemaSql, type IndexRow } from '@agentable/shared/indexChanges';
import { applySchema } from '../src/schemaApply.ts';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: applying schema changes', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    // SQLite changes are made by table rebuild: a later ticket.
    const supported = engine === 'sqlite' ? it.skip : it;
    const home = () => (engine === 'postgresql' ? 'public' : contract.databases.name);
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const int = 'integer';
    const text = 'varchar(30)';

    beforeAll(async () => {
      await sql(`CREATE TABLE sa_shop (id ${int} NOT NULL, note ${text} NULL, qty ${int} NOT NULL DEFAULT 1)`);
      await sql(`CREATE TABLE sa_other (id ${int} NOT NULL, note ${text} NULL)`);
    });

    const columnsOf = async (table: string) => {
      const session = await contract.connect();
      return (await session.table(home(), table)).columns;
    };
    const statementsFor = async (table: string, edit: (rows: ColumnRow[]) => ColumnRow[]) =>
      columnSql(engine, { schema: home(), table }, changesOf(edit(rowsOf(await columnsOf(table)))));
    const apply = async (table: string, statements: string[], readOnly = false) =>
      applySchema(engine, await contract.connect(), { schema: home(), table, statements }, readOnly);

    supported('applies an added column, a rename, a change and a removal to a real table', async () => {
      const statements = await statementsFor('sa_shop', (rows) => [
        rows[0]!,
        { ...rows[1]!, draft: { ...rows[1]!.draft, name: 'memo', type: 'varchar(60)' } },
        { ...rows[2]!, removed: true },
        { draft: { name: 'price', type: int, nullable: false, default: '5' } },
      ]);
      expect(statements.length).toBeGreaterThan(3);
      expect(await apply('sa_shop', statements)).toEqual({ applied: true });
      const after = await columnsOf('sa_shop');
      expect(after.map(({ name }) => name)).toEqual(['id', 'memo', 'price']);
      expect(after[1]!.type).toMatch(/varchar\(60\)|character varying\(60\)/i);
      expect(after[2]!.nullable).toBe(false);
    });

    supported('changes nullability and default on a real table', async () => {
      const statements = await statementsFor('sa_other', (rows) => [
        { ...rows[0]!, draft: { ...rows[0]!.draft, nullable: true, default: '9' } },
        { ...rows[1]!, draft: { ...rows[1]!.draft, nullable: false, default: "'x'" } },
      ]);
      expect(await apply('sa_other', statements)).toEqual({ applied: true });
      const [id, note] = await columnsOf('sa_other');
      expect(id).toMatchObject({ nullable: true, default: '9' });
      expect(note).toMatchObject({ nullable: false });
    });

    supported('says what the database refused, and keeps earlier statements only where the Engine cannot undo them', async () => {
      const bad = 'ALTER TABLE nothing_here ADD COLUMN x integer;';
      const first = await apply('sa_shop', [bad]);
      expect(first.applied).toBeUndefined();
      expect(first.failure?.message).toBeTruthy();
      expect(first.failure?.statement).toBe(0);
      const quote = mysqlLike ? '`' : '"';
      const good = `ALTER TABLE ${quote}${home()}${quote}.${quote}sa_shop${quote} ADD COLUMN ${quote}extra${quote} integer NULL;`;
      const second = await apply('sa_shop', [good, bad]);
      expect(second.failure?.statement).toBe(1);
      const has = (await columnsOf('sa_shop')).some(({ name }) => name === 'extra');
      // MySQL and MariaDB commit each ALTER as it runs.
      expect(has).toBe(mysqlLike);
      if (mysqlLike) expect(second.failure?.message).toMatch(/earlier statements were applied/i);
    });

    const indexesOf = async (table: string) => {
      const session = await contract.connect();
      const { indexes, keys } = await session.table(home(), table);
      // MySQL and MariaDB list a unique index as a key.
      return [...indexes, ...(mysqlLike ? keys.filter(({ primary }) => !primary).map((key) => ({ ...key, unique: true as const })) : [])];
    };
    const indexStatements = async (table: string, edit: (rows: IndexRow[]) => IndexRow[]) =>
      schemaSql(engine, { schema: home(), table }, [], indexChangesOf(edit(indexRowsOf(await indexesOf(table)))));

    supported('adds a unique multi-column index, renames it, and drops it on a real table', async () => {
      await sql(`CREATE TABLE sa_idx (id ${int} NOT NULL, note ${text} NULL, qty ${int} NOT NULL)`);
      const added = await indexStatements('sa_idx', (rows) => [
        ...rows,
        { draft: { name: 'sa_idx_nq', columns: ['note', 'qty'], unique: true } },
      ]);
      expect(await apply('sa_idx', added)).toEqual({ applied: true });
      expect((await indexesOf('sa_idx')).find(({ name }) => name === 'sa_idx_nq')).toMatchObject({
        columns: ['note', 'qty'],
        unique: true,
      });

      const renamed = await indexStatements('sa_idx', (rows) =>
        rows.map((row) => (row.original?.name === 'sa_idx_nq' ? { ...row, draft: { ...row.draft, name: 'sa_idx_renamed' } } : row)),
      );
      expect(await apply('sa_idx', renamed)).toEqual({ applied: true });
      const names = (await indexesOf('sa_idx')).map(({ name }) => name);
      expect(names).toContain('sa_idx_renamed');
      expect(names).not.toContain('sa_idx_nq');

      const dropped = await indexStatements('sa_idx', (rows) =>
        rows.map((row) => (row.original?.name === 'sa_idx_renamed' ? { ...row, removed: true as const } : row)),
      );
      expect(await apply('sa_idx', dropped)).toEqual({ applied: true });
      expect((await indexesOf('sa_idx')).map(({ name }) => name)).not.toContain('sa_idx_renamed');
    });

    it('refuses on a Read-only connection', async () => {
      const result = await apply('sa_shop', ['ALTER TABLE sa_shop ADD COLUMN ro integer NULL;'], true);
      expect(result.failure?.message).toMatch(/read.only/i);
    });

    it('refuses to run nothing', async () => {
      expect((await apply('sa_shop', [])).failure?.message).toMatch(/no changes/i);
    });
  });
});
