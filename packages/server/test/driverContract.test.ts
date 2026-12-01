import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: listing', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const quote = (name: string) => (mysqlLike ? `\`${name}\`` : `"${name}"`);
    /** The schema a table lands in when none is named. */
    const home = () => (mysqlLike ? contract.databases.name : engine === 'postgresql' ? 'public' : 'main');
    const names = (found: { name: string }[]) => found.map(({ name }) => name);

    // Names that must come back as they are, whatever they would mean inside SQL.
    const TABLES = ['Customers', "it's here", 'orders', 'sqlite4'];

    beforeAll(async () => {
      for (const name of [...TABLES].reverse()) await sql(`CREATE TABLE ${quote(name)} (id INTEGER)`);
      await sql('CREATE VIEW recent AS SELECT id FROM orders');
    });

    it('lists the tables of a schema by name, without its views', async () => {
      const session = await contract.connect();
      expect(names(await session.tables(home()))).toEqual(TABLES);
    });

    it('lists no tables for a schema that is not there, whatever its name holds', async () => {
      const session = await contract.connect();
      for (const schema of ['nowhere', "x' OR '1'='1", 'x\\']) expect(await session.tables(schema)).toEqual([]);
    });

    it('lists the same on a Read-only connection', async () => {
      const session = await contract.connect({ readOnly: true });
      expect(names(await session.tables(home()))).toEqual(TABLES);
      expect(await session.schemas()).toContainEqual({ name: home(), isDefault: true });
    });

    it('answers listings asked for at once, with a query between them', async () => {
      const session = await contract.connect({ readOnly: true });
      const [schemas, rows, tables] = await Promise.all([
        session.schemas(),
        session.query('SELECT 1 AS one'),
        session.tables(home()),
      ]);
      expect(schemas.length).toBeGreaterThan(0);
      expect(rows).toHaveLength(1);
      expect(tables).toHaveLength(TABLES.length);
    });

    if (engine === 'sqlite') {
      it('has one schema, main', async () => {
        const session = await contract.connect();
        expect(await session.schemas()).toEqual([{ name: 'main', isDefault: true }]);
      });
    }

    if (mysqlLike) {
      it('lists the databases as schemas, the connection one marked, the server own ones left out', async () => {
        const other = `${contract.databases.name}_other`;
        onTestFinished(async () => void (await sql(`DROP DATABASE IF EXISTS ${other}`)));
        await sql(`CREATE DATABASE ${other}`);
        const session = await contract.connect();
        const schemas = await session.schemas();
        expect(schemas).toContainEqual({ name: contract.databases.name, isDefault: true });
        expect(schemas).toContainEqual({ name: other });
        for (const own of ['information_schema', 'mysql', 'performance_schema', 'sys']) {
          expect(names(schemas)).not.toContain(own);
        }
      });

      it('marks no database for a connection that names none', async () => {
        const session = await contract.connect({ database: undefined });
        expect((await session.schemas()).filter(({ isDefault }) => isDefault)).toEqual([]);
      });

      it('lists a database of the server own if the connection names it', async () => {
        const session = await contract.connect({ database: 'mysql' });
        expect(await session.schemas()).toContainEqual({ name: 'mysql', isDefault: true });
        expect(names(await session.tables('mysql'))).toContain('db');
      });
    }

    if (engine === 'postgresql') {
      beforeAll(async () => {
        await sql('CREATE SCHEMA sales');
        await sql('CREATE TABLE sales.invoices (day date) PARTITION BY RANGE (day)');
        await sql(`CREATE TABLE sales.invoices_2026 PARTITION OF sales.invoices
                     FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')`);
      });

      it('lists the schemas of the database, the current one marked, the server own ones left out', async () => {
        const session = await contract.connect();
        expect(await session.schemas()).toEqual([{ name: 'public', isDefault: true }, { name: 'sales' }]);
      });

      it('lists a partitioned table once, without its partitions', async () => {
        const session = await contract.connect();
        expect(await session.tables('sales')).toEqual([{ name: 'invoices' }]);
      });
    }
  });
});
