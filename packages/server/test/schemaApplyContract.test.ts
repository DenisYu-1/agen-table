import { beforeAll, describe, expect, it } from 'vitest';
import { changesOf, columnSql, rowsOf, type ColumnRow } from '@agentable/shared/schemaChanges';
import { editableIndexes, indexChangesOf, indexRowsOf, schemaSql, type IndexRow } from '@agentable/shared/indexChanges';
import { applySchema } from '../src/schemaApply.ts';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: applying schema changes', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const home = () => (engine === 'postgresql' ? 'public' : engine === 'sqlite' ? 'main' : contract.databases.name);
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
    const structureOf = async (table: string) => (await (await contract.connect()).table(home(), table));
    const statementsFor = async (table: string, edit: (rows: ColumnRow[]) => ColumnRow[]) => {
      const structure = await structureOf(table);
      return columnSql(engine, { schema: home(), table }, changesOf(edit(rowsOf(structure.columns))), structure);
    };
    const apply = async (table: string, statements: string[], readOnly = false) =>
      applySchema(engine, await contract.connect(), { schema: home(), table, statements, confirmedLoss: true }, readOnly);

    it('applies an added column, a rename, a change and a removal to a real table', async () => {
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

    it('changes nullability and default on a real table', async () => {
      const statements = await statementsFor('sa_other', (rows) => [
        { ...rows[0]!, draft: { ...rows[0]!.draft, nullable: true, default: '9' } },
        { ...rows[1]!, draft: { ...rows[1]!.draft, nullable: false, default: "'x'" } },
      ]);
      expect(await apply('sa_other', statements)).toEqual({ applied: true });
      const [id, note] = await columnsOf('sa_other');
      expect(id).toMatchObject({ nullable: true, default: '9' });
      expect(note).toMatchObject({ nullable: false });
    });

    it('says what the database refused, and keeps earlier statements only where the Engine cannot undo them', async () => {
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
      const structure = await session.table(home(), table);
      // MySQL and MariaDB list a unique index as a key.
      return editableIndexes(engine, structure);
    };
    const indexStatements = async (table: string, edit: (rows: IndexRow[]) => IndexRow[]) =>
      schemaSql(engine, { schema: home(), table }, [], indexChangesOf(edit(indexRowsOf(await indexesOf(table)))), await structureOf(table));

    it('adds a unique multi-column index, renames it, and drops it on a real table', async () => {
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

    // SQLite does the changes it cannot ALTER by rebuilding the table, in one transaction.
    (engine === 'sqlite' ? describe : describe.skip)('a table rebuild', () => {
      const make = async (table: string) => {
        await sql(`CREATE TABLE ${table}_parent (id integer PRIMARY KEY)`);
        await sql(`INSERT INTO ${table}_parent VALUES (1)`);
        await sql(
          `CREATE TABLE ${table} (id integer PRIMARY KEY, code text NOT NULL UNIQUE, parent integer REFERENCES ${table}_parent (id), qty integer NOT NULL DEFAULT 1 CHECK (qty >= 0), note text)`,
        );
        await sql(`CREATE INDEX ${table}_by_qty ON ${table} (qty)`);
        await sql(`INSERT INTO ${table} VALUES (1, 'a', 1, 5, 'x'), (2, 'b', NULL, 7, NULL)`);
      };
      const edit = async (table: string, columns: (rows: ColumnRow[]) => ColumnRow[], indexes = (rows: ReturnType<typeof indexRowsOf>) => rows) => {
        const structure = await structureOf(table);
        return schemaSql(
          engine,
          { schema: home(), table },
          changesOf(columns(rowsOf(structure.columns))),
          indexChangesOf(indexes(indexRowsOf(structure.indexes))),
          structure,
        );
      };

      it('changes a column type, keeping rows, keys, checks and indexes', async () => {
        await make('rb_one');
        const statements = await edit('rb_one', (rows) =>
          rows.map((row) => (row.draft.name === 'note' ? { ...row, draft: { ...row.draft, type: 'varchar(9)', default: "'n'" } } : row)),
        );
        expect(statements[0]).toBe('PRAGMA foreign_keys = OFF;');
        expect(await apply('rb_one', statements)).toEqual({ applied: true });
        expect(await sql('SELECT id, code, parent, qty, note FROM rb_one ORDER BY id')).toEqual([
          { id: 1, code: 'a', parent: 1, qty: 5, note: 'x' },
          { id: 2, code: 'b', parent: null, qty: 7, note: null },
        ]);
        const after = await structureOf('rb_one');
        expect(after.columns.find(({ name }) => name === 'note')).toMatchObject({ type: 'varchar(9)', nullable: true, default: "'n'" });
        expect(after.keys.map(({ columns }) => columns)).toEqual([['id'], ['code']]);
        expect(after.foreignKeys.map(({ columns }) => columns)).toEqual([['parent']]);
        expect(after.checks).toHaveLength(1);
        expect(after.indexes).toEqual([{ name: 'rb_one_by_qty', columns: ['qty'] }]);
        await expect(sql('INSERT INTO rb_one (id, code, qty) VALUES (3, \'c\', -1)')).rejects.toThrow();
      });

      it('renames a column and drops one that an index uses', async () => {
        await make('rb_two');
        const statements = await edit('rb_two', (rows) =>
          rows.flatMap((row) =>
            row.draft.name === 'qty' ? [{ ...row, removed: true as const }] : row.draft.name === 'note' ? [{ ...row, draft: { ...row.draft, name: 'memo' } }] : [row],
          ),
        );
        expect(await apply('rb_two', statements)).toEqual({ applied: true });
        const after = await structureOf('rb_two');
        expect(after.columns.map(({ name }) => name)).toEqual(['id', 'code', 'parent', 'memo']);
        expect(after.indexes).toEqual([]);
        expect(await sql('SELECT memo FROM rb_two ORDER BY id')).toEqual([{ memo: 'x' }, { memo: null }]);
      });

      it('adds, renames and drops an index', async () => {
        await make('rb_three');
        const statements = await edit(
          'rb_three',
          (rows) => rows,
          (rows) => [
            { ...rows[0]!, draft: { ...rows[0]!.draft, name: 'qty_idx' } },
            { draft: { name: 'by_code', columns: ['code', 'note'], unique: true } },
          ],
        );
        expect(await apply('rb_three', statements)).toEqual({ applied: true });
        expect((await structureOf('rb_three')).indexes.map(({ name, unique }) => [name, unique ?? false])).toEqual(
          expect.arrayContaining([['qty_idx', false], ['by_code', true]]),
        );
        const dropped = await edit('rb_three', (rows) => rows, (rows) => rows.map((row) => ({ ...row, removed: true as const })));
        expect(await apply('rb_three', dropped)).toEqual({ applied: true });
        expect((await structureOf('rb_three')).indexes).toEqual([]);
      });

      it('fails and rolls back a rebuild that leaves a row breaking a foreign key', async () => {
        await make('rb_five');
        // A row that refers to nothing, made while the keys are not checked.
        const session = await contract.connect();
        await session.run('PRAGMA foreign_keys = OFF');
        await session.run("INSERT INTO rb_five (id, code, parent, qty) VALUES (9, 'z', 99, 1)");
        await session.run('PRAGMA foreign_keys = ON');
        const statements = await edit('rb_five', (rows) =>
          rows.map((row) => (row.draft.name === 'note' ? { ...row, draft: { ...row.draft, type: 'varchar(9)', default: "'n'" } } : row)),
        );
        const result = await applySchema(engine, session, { schema: home(), table: 'rb_five', statements }, false);
        expect(result.applied).toBeUndefined();
        expect(result.failure?.message).toMatch(/foreign key/i);
        expect((await structureOf('rb_five')).columns.find(({ name }) => name === 'note')).toMatchObject({ type: expect.not.stringContaining('varchar(9)') });
        expect(await sql('SELECT count(*) AS n FROM rb_five')).toEqual([{ n: 3 }]);
        expect(await sql(`SELECT name FROM sqlite_schema WHERE name LIKE 'agentable_rebuild%'`)).toEqual([]);
      });

      it('leaves the table as it was when a step fails', async () => {
        await make('rb_four');
        // 'a' and 'b' cannot both become the same text of one character under a unique key.
        await sql(`INSERT INTO rb_four (id, code, qty) VALUES (3, 'ab', 1), (4, 'ac', 1)`);
        const statements = await edit('rb_four', (rows) =>
          rows.map((row) => (row.draft.name === 'code' ? { ...row, draft: { ...row.draft, type: 'text', nullable: true } } : row)),
        );
        // Fails in the copy, after the new table is made.
        const broken = statements.map((statement) => (statement.startsWith('INSERT') ? statement.replace('FROM "main"."rb_four"', 'FROM "main"."nothing_here"') : statement));
        const result = await apply('rb_four', broken);
        expect(result.failure?.statement).toBe(2);
        expect(await sql('SELECT count(*) AS n FROM rb_four')).toEqual([{ n: 4 }]);
        expect((await structureOf('rb_four')).columns.find(({ name }) => name === 'code')).toMatchObject({ nullable: false });
        expect(await sql(`SELECT name FROM sqlite_schema WHERE name LIKE 'agentable_rebuild%'`)).toEqual([]);
      });
    });
  });
});
