import { beforeAll, describe, expect, it } from 'vitest';
import { readTable } from '../src/grid.ts';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: reading a table for the grid', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const schemaOf = () => (engine === 'sqlite' ? 'main' : engine === 'postgresql' ? 'public' : contract.databases.name);
    const q = engine === 'mysql' || engine === 'mariadb' ? '`' : '"';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const read = async (request: Partial<Parameters<typeof readTable>[2]> = {}, change?: { readOnly: true }) =>
      readTable(engine, await contract.connect(change), { schema: schemaOf(), table: 'Grid Rows', offset: 0, limit: 10, ...request });
    const firsts = (page: Awaited<ReturnType<typeof read>>) => page.rows?.map(([id]) => id);

    beforeAll(async () => {
      await sql(`CREATE TABLE ${q}Grid Rows${q} (id INTEGER PRIMARY KEY, name VARCHAR(20), note VARCHAR(20))`);
      const rows = Array.from(
        { length: 25 },
        (_, at) => `(${at + 1}, 'n${String(25 - at).padStart(2, '0')}', ${at % 5 === 0 ? 'NULL' : `'x'`})`,
      );
      await sql(`INSERT INTO ${q}Grid Rows${q} VALUES ${rows.join()}`);
    });

    it('answers a page of the rows and the columns, with the total counted', async () => {
      const page = await read({ count: true });
      expect(page.error).toBeUndefined();
      expect(page.columns?.map(({ name }) => name)).toEqual(['id', 'name', 'note']);
      expect(firsts(page)).toEqual(Array.from({ length: 10 }, (_, at) => String(at + 1)));
      expect(page.total).toEqual({ count: 25, kind: 'exact' });
      expect(page.sql).toMatch(/^SELECT \* FROM .*Grid Rows/);
    });

    it('reads the page at an offset, and the short last page', async () => {
      expect(firsts(await read({ offset: 20 }))).toEqual(['21', '22', '23', '24', '25']);
      expect((await read({ offset: 30 })).rows).toEqual([]);
    });

    it('filters with WHERE as written, and counts what is left', async () => {
      const page = await read({ where: 'note IS NULL AND id > 5 -- a comment', count: true });
      expect(page.error).toBeUndefined();
      expect(firsts(page)).toEqual(['6', '11', '16', '21']);
      expect(page.total).toEqual({ count: 4, kind: 'exact' });
    });

    it('sorts with ORDER BY as written', async () => {
      expect(firsts(await read({ orderBy: 'name DESC, id' }))?.slice(0, 3)).toEqual(['1', '2', '3']);
      expect(firsts(await read({ orderBy: 'name' }))?.[0]).toBe('25');
    });

    it('answers the database error and no rows for a query it refuses', async () => {
      const page = await read({ where: 'no_such_column = 1' });
      expect(page.error).toMatch(/no_such_column/);
      expect(page.rows).toBeUndefined();
      expect(page.sql).toContain('no_such_column');
    });

    it('reads on a Read-only connection, whose session cannot write', async () => {
      const session = await contract.connect({ readOnly: true });
      const page = await readTable(engine, session, { schema: schemaOf(), table: 'Grid Rows', offset: 0, limit: 3 });
      expect(firsts(page)).toEqual(['1', '2', '3']);
      await expect(session.run(`DELETE FROM ${q}Grid Rows${q}`)).rejects.toThrow(/read.only/i);
    });

    it('does not take the table name for SQL', async () => {
      const page = await read({ table: 'Grid Rows" ; DROP TABLE x; --' });
      expect(page.error).toBeDefined();
      expect(page.rows).toBeUndefined();
    });

    it('does not count past its limit, and says so', { timeout: 60_000 }, async () => {
      await sql(`CREATE TABLE ${q}Many${q} (n INTEGER PRIMARY KEY)`);
      const g = `${q}Grid Rows${q}`;
      await sql(
        `INSERT INTO ${q}Many${q} SELECT ((a.id * 26 + b.id) * 26 + c.id) * 26 + d.id FROM ${g} a, ${g} b, ${g} c, ${g} d`,
      );
      const total = (await read({ table: 'Many', count: true })).total;
      expect(total?.count).toBeGreaterThanOrEqual(100_000);
      expect(['estimate', 'atLeast']).toContain(total?.kind);
      const filtered = await read({ table: 'Many', where: 'n <= 50000', count: true });
      expect(filtered.total?.kind).toBe('exact');
      expect(filtered.total?.count).toBeGreaterThan(0);
    });
  });
});
