import { DatabaseSync } from 'node:sqlite';
import type { DdlObject } from '@agentable/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: DDL', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const home = () => (mysqlLike ? contract.databases.name : engine === 'postgresql' ? 'public' : 'main');
    const quote = (name: string) =>
      mysqlLike ? `\`${name.replaceAll('`', '``')}\`` : `"${name.replaceAll('"', '""')}"`;
    /** DDL may be several statements; SQLite's way of asking one runs only the first. */
    const run = async (ddl: string) => {
      if (engine !== 'sqlite') return void (await sql(ddl));
      const database = new DatabaseSync(contract.databases.sqlite.file);
      try {
        database.exec(ddl);
      } finally {
        database.close();
      }
    };
    const ddl = async (object: DdlObject) => (await contract.connect({ readOnly: true })).ddl(home(), object);
    const table = (name: string): DdlObject => ({ kind: 'table', name });
    const odd = 'od`d "na\'me';

    beforeAll(async () => {
      await sql('CREATE TABLE customers (id INTEGER NOT NULL PRIMARY KEY)');
      await sql(`CREATE TABLE orders (
        id INTEGER NOT NULL PRIMARY KEY,
        customer_id INTEGER NOT NULL,
        code VARCHAR(20) DEFAULT 'new',
        total INTEGER,
        CONSTRAINT orders_code UNIQUE (code),
        CONSTRAINT orders_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE,
        CONSTRAINT orders_total CHECK (total >= 0)
      )`);
      await sql('CREATE INDEX orders_total_code ON orders (total, code)');
      await sql(`CREATE TABLE ${quote(odd)} (${quote(odd)} INTEGER)`);
      await sql('CREATE VIEW recent AS SELECT id FROM orders WHERE total > 5');
      if (engine === 'postgresql') {
        await sql(`CREATE FUNCTION keep() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'`);
        await sql('CREATE TRIGGER orders_audit AFTER UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION keep()');
      } else {
        const body = mysqlLike ? 'SET @seen = 1' : 'BEGIN SELECT 1; END';
        await sql(`CREATE TRIGGER orders_audit AFTER UPDATE ON orders FOR EACH ROW ${body}`);
      }
    });

    it("makes the table again, with its keys, checks and indexes, from the table's DDL", async () => {
      const before = await (await contract.connect()).table(home(), 'orders');
      const made = await ddl(table('orders'));
      await sql('DROP VIEW recent');
      await sql('DROP TABLE orders');
      await run(made);
      const after = await (await contract.connect()).table(home(), 'orders');
      expect(after).toEqual({ ...before, triggers: [] });
      expect(made).toContain("'new'");
      // What the other tests read.
      await sql('CREATE VIEW recent AS SELECT id FROM orders WHERE total > 5');
      if (engine === 'postgresql') {
        await sql('CREATE TRIGGER orders_audit AFTER UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION keep()');
      } else {
        const body = mysqlLike ? 'SET @seen = 1' : 'BEGIN SELECT 1; END';
        await sql(`CREATE TRIGGER orders_audit AFTER UPDATE ON orders FOR EACH ROW ${body}`);
      }
    });

    it('takes a name as a name, whatever it holds', async () => {
      const made = await ddl(table(odd));
      await sql(`DROP TABLE ${quote(odd)}`);
      await run(made);
      expect((await (await contract.connect()).table(home(), odd)).columns.map(({ name }) => name)).toEqual([odd]);
    });

    it("makes the view and the trigger again from their DDL", async () => {
      const view = await ddl({ kind: 'view', name: 'recent' });
      const trigger = await ddl({ kind: 'trigger', name: 'orders_audit', table: 'orders' });
      await sql('DROP VIEW recent');
      await sql(`DROP TRIGGER orders_audit${engine === 'postgresql' ? ' ON orders' : ''}`);
      await run(view);
      await run(trigger);
      const session = await contract.connect();
      expect(await session.views(home())).toEqual([{ name: 'recent' }]);
      expect((await session.table(home(), 'orders')).triggers).toEqual([
        { name: 'orders_audit', timing: 'AFTER UPDATE' },
      ]);
    });

    it('fails for what is not there', async () => {
      const session = await contract.connect();
      const nowhere: DdlObject[] = [
        table('nowhere'),
        table("x`; DROP TABLE orders; --"),
        table('recent'),
        { kind: 'view', name: 'orders' },
        { kind: 'trigger', name: 'nowhere', table: 'orders' },
      ];
      for (const object of nowhere) await expect(session.ddl(home(), object)).rejects.toThrow();
      await expect(session.ddl('nowhere', table('orders'))).rejects.toThrow();
      expect((await session.tables(home())).map(({ name }) => name)).toContain('orders');
    });

    if (mysqlLike) {
      it('makes a function, a procedure and an event again from their DDL', async () => {
        await sql('CREATE FUNCTION same(p INT) RETURNS INT DETERMINISTIC RETURN p');
        await sql('CREATE PROCEDURE same(IN p INT) SET @seen = p');
        await sql('CREATE EVENT tidy ON SCHEDULE EVERY 1 DAY DISABLE DO DELETE FROM orders');
        const made = [
          await ddl({ kind: 'function', name: 'same', args: '' }),
          await ddl({ kind: 'procedure', name: 'same', args: '' }),
          await ddl({ kind: 'event', name: 'tidy' }),
        ];
        await sql('DROP FUNCTION same');
        await sql('DROP PROCEDURE same');
        await sql('DROP EVENT tidy');
        for (const statement of made) await run(statement);
        const session = await contract.connect();
        expect((await session.routines!(home())).map(({ kind }) => kind).sort()).toEqual(['function', 'procedure']);
        expect(await session.events!(home())).toEqual([{ name: 'tidy', schedule: 'EVERY 1 DAY', status: 'DISABLED' }]);
      });
    }

    if (engine === 'postgresql') {
      it('says the DDL of one overload of a function', async () => {
        await sql(`CREATE FUNCTION pick(a integer) RETURNS integer LANGUAGE sql AS 'SELECT 11'`);
        await sql(`CREATE FUNCTION pick(a integer, b integer) RETURNS integer LANGUAGE sql AS 'SELECT 22'`);
        const made = await ddl({ kind: 'function', name: 'pick', args: 'a integer, b integer' });
        expect(made).toContain('SELECT 22');
        expect(made).not.toContain('SELECT 11');
      });

      it('says a materialized view, and what a table has beyond the plain', async () => {
        await sql('CREATE MATERIALIZED VIEW totals AS SELECT count(*) AS n FROM orders');
        expect(await ddl({ kind: 'view', name: 'totals' })).toMatch(/^CREATE MATERIALIZED VIEW public\.totals AS/);
        await sql(`CREATE UNLOGGED TABLE extra (
          id integer GENERATED ALWAYS AS IDENTITY,
          n integer,
          twice integer GENERATED ALWAYS AS (n * 2) STORED,
          name text COLLATE "C"
        ) PARTITION BY RANGE (n)`);
        await sql(`COMMENT ON TABLE extra IS 'it''s extra'`);
        await sql(`COMMENT ON COLUMN extra.n IS 'a number'`);
        const made = await ddl(table('extra'));
        await sql('DROP TABLE extra');
        await run(made);
        expect(await ddl(table('extra'))).toBe(made);
        for (const part of ['UNLOGGED', 'IDENTITY', 'STORED', 'COLLATE', 'PARTITION BY RANGE (n)', "it''s extra", 'a number']) {
          expect(made).toContain(part);
        }
      });
    }
  });
});
