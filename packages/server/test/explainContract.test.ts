import type { PlanNode } from '@agentable/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { describeEveryEngine } from './contract.ts';

/** Every node of a plan, and how deep it is. */
const all = (nodes: PlanNode[], depth = 0): (PlanNode & { depth: number })[] =>
  nodes.flatMap((node) => [{ ...node, depth }, ...all(node.children, depth + 1)]);

const objects = (plan: PlanNode[]) => all(plan).map(({ object }) => object ?? '');

describe('the Driver contract: explaining a statement', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const orders = async () => (await sql('SELECT id FROM orders ORDER BY id')).map(({ id }) => Number(id));
    const logged = async () => Number((await sql('SELECT COUNT(*) AS n FROM sneaked'))[0]!.n);
    const JOIN = 'SELECT c.name, o.id FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id > 0';

    beforeAll(async () => {
      await sql('CREATE TABLE customers (id INTEGER PRIMARY KEY, name VARCHAR(40))');
      await sql('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER)');
      await sql("INSERT INTO customers VALUES (1, 'Ada')");
      await sql('INSERT INTO orders VALUES (1, 1), (2, 1)');
      await sql('CREATE TABLE sneaked (n INTEGER)');
      // A function that writes: nothing about the statement that calls it says so.
      if (mysqlLike) {
        await sql(
          'CREATE FUNCTION sneak() RETURNS INT DETERMINISTIC BEGIN INSERT INTO sneaked VALUES (1); RETURN 1; END',
        );
      }
      if (engine === 'postgresql') {
        // Said to be immutable, so that planning runs it.
        await sql(
          `CREATE FUNCTION write_one() RETURNS int LANGUAGE sql VOLATILE AS 'INSERT INTO sneaked VALUES (1); SELECT 1'`,
        );
        await sql(
          `CREATE FUNCTION sneak() RETURNS int LANGUAGE plpgsql IMMUTABLE AS 'BEGIN RETURN write_one(); END'`,
        );
      }
    });

    it('answers the plan as a tree that names the tables', async () => {
      const session = await contract.connect();
      const plan = await session.explain(JOIN);
      const named = objects(plan).join(' ');
      // SQLite and MariaDB name a table by its alias.
      expect(named).toMatch(/\bo(rders)?\b/);
      expect(named).toMatch(/\bc(ustomers)?\b/);
      expect(all(plan).every(({ type }) => type.length > 0)).toBe(true);
    });

    it('nests what a part of the statement does under it', async () => {
      const session = await contract.connect();
      const plan = await session.explain(
        'SELECT customer_id, COUNT(*) FROM orders GROUP BY customer_id UNION ALL SELECT id, 0 FROM customers',
      );
      expect(plan).toHaveLength(1);
      expect(Math.max(...all(plan).map(({ depth }) => depth))).toBeGreaterThan(0);
    });

    it('explains a write without doing it', async () => {
      const session = await contract.connect();
      for (const statement of [
        'DELETE FROM orders WHERE id = 1',
        'UPDATE orders SET customer_id = 2 WHERE id = 2',
        'INSERT INTO orders SELECT id + 10, customer_id FROM orders',
      ]) {
        expect(objects(await session.explain(statement)).join(' ')).toMatch(/\borders\b/);
      }
      expect(await orders()).toEqual([1, 2]);
      expect(await sql('SELECT customer_id FROM orders WHERE id = 2')).toEqual([{ customer_id: 1 }]);
    });

    it.skipIf(engine === 'sqlite')('keeps nothing a function wrote while the statement was planned', async () => {
      const session = await contract.connect();
      for (const statement of ['SELECT * FROM orders WHERE id = sneak()', 'DELETE FROM orders WHERE id = sneak()']) {
        // An Engine may refuse to plan it: what counts is that nothing is written.
        await session.explain(statement).catch(() => {});
        expect(await logged()).toBe(0);
      }
      expect(await orders()).toEqual([1, 2]);
    });

    it('takes one statement, and only one that explaining does not run', async () => {
      const session = await contract.connect();
      for (const statement of [
        'SELECT 1; DELETE FROM orders',
        'ANALYZE DELETE FROM orders',
        'analyze verbose delete from orders',
        '(ANALYZE) DELETE FROM orders',
        // A comment that MySQL and MariaDB run.
        ...(mysqlLike ? ['/*! ANALYZE */ DELETE FROM orders'] : []),
        'EXPLAIN ANALYZE DELETE FROM orders',
        'FORMAT=JSON DELETE FROM orders',
        'COMMIT',
        '-- nothing',
      ]) {
        await expect(session.explain(statement), statement).rejects.toThrow(/explain/i);
      }
      expect(await orders()).toEqual([1, 2]);
    });

    it('takes a statement with comments and its delimiter, and one in parentheses', async () => {
      const session = await contract.connect();
      expect(await session.explain('-- first\nSELECT * FROM orders; -- done')).not.toEqual([]);
      if (engine !== 'sqlite') expect(await session.explain('(SELECT * FROM orders)')).not.toEqual([]);
    });

    it("fails with the database's message, and the session stays usable", async () => {
      const session = await contract.connect();
      await expect(session.explain('SELECT * FROM nowhere')).rejects.toThrow(/nowhere/);
      expect(await session.explain('SELECT * FROM orders')).not.toEqual([]);
    });

    it.skipIf(engine === 'sqlite')('says where in the statement the database found fault', async () => {
      const session = await contract.connect();
      const statement = 'SELECT 1\n  FROM FROM orders';
      await expect(session.explain(statement)).rejects.toMatchObject({ at: statement.lastIndexOf('FROM') });
    });

    it("sees what the session has, and leaves the session's open transaction as it was", async () => {
      const session = await contract.connect();
      await session.run('CREATE TEMPORARY TABLE mine (id INTEGER)');
      await session.run('BEGIN');
      await session.run('INSERT INTO orders VALUES (3, 1)');
      expect(objects(await session.explain('SELECT * FROM mine')).join(' ')).toMatch(/\bmine\b/);
      await session.explain('DELETE FROM orders');
      await session.explain('SELECT * FROM nowhere').catch(() => {});
      // PostgreSQL gives up a transaction on any error; explaining must not be one that does.
      expect(await session.run('SELECT id FROM orders ORDER BY id')).toMatchObject({ rows: [['1'], ['2'], ['3']] });
      expect(await orders()).toEqual([1, 2]);
      await session.run('ROLLBACK');
      expect(await orders()).toEqual([1, 2]);
    });

    it('explains reads, and nothing else, on a Read-only connection', async () => {
      const session = await contract.connect({ readOnly: true });
      expect(await session.explain(JOIN)).not.toEqual([]);
      await expect(session.explain('DELETE FROM orders')).rejects.toThrow(/read.only/i);
      if (engine !== 'sqlite') await session.explain('SELECT * FROM orders WHERE id = sneak()').catch(() => {});
      expect(await logged()).toBe(0);
      expect(await orders()).toEqual([1, 2]);
    });

    if (mysqlLike) {
      it('explains a read that locks what it reads', async () => {
        const session = await contract.connect();
        expect(await session.explain('SELECT * FROM orders WHERE id = 1 FOR UPDATE')).not.toEqual([]);
      });
    }
  });
});
