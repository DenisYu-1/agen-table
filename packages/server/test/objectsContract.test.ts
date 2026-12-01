import { beforeAll, describe, expect, it } from 'vitest';
import { DRIVERS } from '../src/drivers/index.ts';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: views, routines and events', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const home = () => (mysqlLike ? contract.databases.name : engine === 'postgresql' ? 'public' : 'main');

    beforeAll(async () => {
      await sql('CREATE TABLE orders (id INTEGER)');
      await sql('CREATE VIEW recent AS SELECT id FROM orders');
      await sql('CREATE VIEW all_orders AS SELECT id FROM orders');
      if (engine === 'postgresql') {
        await sql('CREATE MATERIALIZED VIEW totals AS SELECT count(*) AS n FROM orders');
        await sql(`CREATE FUNCTION order_total(p_order bigint) RETURNS integer LANGUAGE sql AS 'SELECT 1'`);
        await sql(
          `CREATE FUNCTION order_total(p_order bigint, p_tax integer) RETURNS integer LANGUAGE sql AS 'SELECT 1'`,
        );
        await sql(`CREATE PROCEDURE close_stale(p_days integer) LANGUAGE sql AS 'DELETE FROM orders'`);
      }
      if (mysqlLike) {
        await sql('CREATE FUNCTION order_total(p_order BIGINT, p_tax INT) RETURNS INT DETERMINISTIC RETURN 1');
        await sql('CREATE PROCEDURE close_stale(IN p_days INT, OUT p_closed INT) SET p_closed = 0');
        await sql('CREATE EVENT tidy_daily ON SCHEDULE EVERY 1 DAY DISABLE DO DELETE FROM orders');
        await sql(`CREATE EVENT one_off ON SCHEDULE AT '2037-01-02 03:04:05' DISABLE DO DELETE FROM orders`);
      }
    });

    it('lists the views of a schema by name', async () => {
      const session = await contract.connect();
      const views = ['all_orders', 'recent', ...(engine === 'postgresql' ? ['totals'] : [])];
      expect(await session.views(home())).toEqual(views.map((name) => ({ name })));
      expect(await session.views('nowhere')).toEqual([]);
    });

    it('has the listings its Driver says the Engine has, and no others', async () => {
      const session = await contract.connect();
      const { routines, events, grants } = DRIVERS[engine].capabilities;
      expect([!!session.routines, !!session.events, !!session.users]).toEqual([routines, events, grants]);
    });

    if (mysqlLike) {
      it('lists functions and procedures with their parameters, as the Engine types them', async () => {
        const session = await contract.connect({ readOnly: true });
        const int = engine === 'mysql' ? 'int' : 'int(11)';
        const bigint = engine === 'mysql' ? 'bigint' : 'bigint(20)';
        expect(await session.routines!(home())).toEqual([
          { name: 'close_stale', kind: 'procedure', args: `p_days ${int}, OUT p_closed ${int}` },
          { name: 'order_total', kind: 'function', args: `p_order ${bigint}, p_tax ${int}`, returns: int },
        ]);
        expect(await session.routines!('nowhere')).toEqual([]);
      });

      it('lists the events with their schedules', async () => {
        const session = await contract.connect({ readOnly: true });
        expect(await session.events!(home())).toEqual([
          { name: 'one_off', schedule: 'AT 2037-01-02 03:04:05', status: 'DISABLED' },
          { name: 'tidy_daily', schedule: 'EVERY 1 DAY', status: 'DISABLED' },
        ]);
        expect(await session.events!('nowhere')).toEqual([]);
      });
    }

    if (engine === 'postgresql') {
      it('lists functions and procedures, each overload on its own', async () => {
        const session = await contract.connect({ readOnly: true });
        expect(await session.routines!(home())).toEqual([
          { name: 'close_stale', kind: 'procedure', args: 'IN p_days integer' },
          { name: 'order_total', kind: 'function', args: 'p_order bigint', returns: 'integer' },
          { name: 'order_total', kind: 'function', args: 'p_order bigint, p_tax integer', returns: 'integer' },
        ]);
        expect(await session.routines!('nowhere')).toEqual([]);
      });
    }
  });
});
