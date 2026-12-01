import type { StatementResult, Value } from '@agentable/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Session } from '../src/drivers/driver.ts';
import { describeEveryEngine } from './contract.ts';

const rowsOf = (result: StatementResult) => {
  if (!('rows' in result)) throw new Error('the statement answered no rows');
  return result;
};
const numbers = (rows: Value[][]) => rows.map(([value]) => Number(value));
const upTo = (count: number) => Array.from({ length: count }, (_, at) => at + 1);

describe('the Driver contract: paging and cancel', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const IN_ORDER = 'SELECT n FROM numbered ORDER BY n';
    /** A great many rows, without a table that holds them: 2000³. */
    const HUGE = 'SELECT a.n FROM numbered a, numbered b, numbered c';
    /** Much work before the one row of the answer: 2000⁴ rows to look at. */
    const SLOW = 'SELECT count(*) FROM numbered a, numbered b, numbered c, numbered d WHERE a.n + b.n + c.n + d.n = 0';

    beforeAll(async () => {
      await sql('CREATE TABLE numbered (n INTEGER PRIMARY KEY)');
      await sql(`INSERT INTO numbered VALUES ${upTo(2000).map((n) => `(${n})`).join()}`);
      await sql('CREATE TABLE touched (n INTEGER)');
    });

    /** The statement is running by now: nothing says when it started. */
    const underWay = () => new Promise((resolve) => setTimeout(resolve, 500));
    const usable = async (session: Session) =>
      expect(rowsOf(await session.run('SELECT 1 AS one')).rows).toEqual([['1']]);

    it('answers a page of the rows, says that more are unread, and reads on', async () => {
      const session = await contract.connect();
      const first = rowsOf(await session.run(IN_ORDER, 800));
      expect(first.columns).toEqual([{ name: 'n', numeric: true }]);
      expect(numbers(first.rows)).toEqual(upTo(800));
      expect(first.more).toBe(true);

      const second = await session.more(800);
      expect(second.more).toBe(true);
      const last = await session.more(800);
      expect(last.more).toBeUndefined();
      expect(numbers([...first.rows, ...second.rows, ...last.rows])).toEqual(upTo(2000));
      await expect(session.more(800)).rejects.toThrow(/no longer being read/);
      await usable(session);
    });

    it('says nothing of more when the page holds the whole result', async () => {
      const session = await contract.connect();
      expect(rowsOf(await session.run(IN_ORDER, 2000)).more).toBeUndefined();
      expect(rowsOf(await session.run('SELECT n FROM numbered WHERE n = 0', 10))).toEqual({
        columns: [engine === 'sqlite' ? { name: 'n' } : { name: 'n', numeric: true }],
        rows: [],
      });
    });

    it('does not read the whole of a huge result to answer a page of it', async () => {
      const session = await contract.connect();
      const first = rowsOf(await session.run(HUGE, 100));
      expect(first.rows).toHaveLength(100);
      expect(first.more).toBe(true);
      expect((await session.more(100)).rows).toHaveLength(100);
    });

    it('stops reading when the next statement is run, or when told to', async () => {
      const session = await contract.connect();
      await session.run(HUGE, 10);
      await usable(session);
      await expect(session.more(10)).rejects.toThrow(/no longer being read/);

      await session.run(HUGE, 10);
      await session.release();
      await expect(session.more(10)).rejects.toThrow(/no longer being read/);
      // What the result held is free: another session may change it.
      await sql('INSERT INTO touched VALUES (1)');
      await sql('ALTER TABLE numbered ADD COLUMN later INTEGER');
      await sql('ALTER TABLE numbered DROP COLUMN later');
      await usable(session);

      // A result that was all but read, stopped and followed at once.
      await session.run(IN_ORDER, 1999);
      await usable(session);
      expect(rowsOf(await session.run(IN_ORDER)).rows).toHaveLength(2000);
    });

    it('pages on a Read-only connection', async () => {
      const session = await contract.connect({ readOnly: true });
      expect(rowsOf(await session.run(IN_ORDER, 5)).more).toBe(true);
      expect(numbers((await session.more(2)).rows)).toEqual([6, 7]);
      await expect(session.run('DELETE FROM touched', 5)).rejects.toThrow(/read.only/i);
      await usable(session);
    });

    it('explains while a result is unread, ending the reading', async () => {
      const session = await contract.connect();
      await session.run(HUGE, 10);
      expect(await session.explain(IN_ORDER)).not.toEqual([]);
      await expect(session.more(10)).rejects.toThrow(/no longer being read/);
      await usable(session);
    });

    it('closes while a result is unread', async () => {
      const session = await contract.connect();
      await session.run(HUGE, 10);
      await session.close();
      await expect(session.more(10)).rejects.toThrow();
    });

    it('cancels the statement that runs, and stays usable', { timeout: 20_000 }, async () => {
      const session = await contract.connect();
      const running = expect(session.run(SLOW, 10)).rejects.toThrow();
      await underWay();
      await session.cancel();
      await running;
      // SQLite can only stop such a step by ending the session.
      if (engine === 'sqlite') expect(session.lost()).toBe(true);
      else {
        expect(session.lost()).toBe(false);
        await usable(session);
      }
    });

    it('stops the statement in the database, leaving nothing of a write', { timeout: 20_000 }, async () => {
      const session = await contract.connect();
      const slowWrite = 'INSERT INTO touched SELECT a.n FROM numbered a, numbered b, numbered c';
      await sql('DELETE FROM touched');
      const running = expect(session.run(slowWrite)).rejects.toThrow();
      await underWay();
      await session.cancel();
      await running;
      // The lock it held is gone, and so is all it wrote.
      await sql('INSERT INTO touched VALUES (0)');
      expect(await sql('SELECT count(*) AS held FROM touched')).toEqual([{ held: expect.anything() }]);
      expect(Number(((await sql('SELECT count(*) AS held FROM touched'))[0] as { held: unknown }).held)).toBe(1);
    });

    it('does nothing when cancelled with nothing running', async () => {
      const session = await contract.connect();
      await session.cancel();
      await usable(session);
      await session.run(IN_ORDER, 5);
      await session.cancel();
      expect((await session.more(5)).rows).toHaveLength(5);
    });

    it('cancels a statement that was asked for but has not started', async () => {
      const session = await contract.connect();
      const running = expect(session.run('INSERT INTO touched VALUES (77)')).rejects.toThrow(/cancel/i);
      await session.cancel();
      await running;
      expect(await sql('SELECT n FROM touched WHERE n = 77')).toEqual([]);
    });

    it('stops what runs when the session is closed', { timeout: 20_000 }, async () => {
      const session = await contract.connect();
      await sql('DELETE FROM touched');
      const running = expect(
        session.run('INSERT INTO touched SELECT a.n FROM numbered a, numbered b, numbered c'),
      ).rejects.toThrow();
      await underWay();
      await session.close();
      await running;
      // Were it still running, it would hold its lock.
      await expect.poll(() => sql('INSERT INTO touched VALUES (0)').then(() => 'free', (e) => String(e))).toBe('free');
      if (mysqlLike) {
        const left = await sql("SELECT id FROM information_schema.processlist WHERE info LIKE 'INSERT INTO touched SELECT%'");
        expect(left).toEqual([]);
      } else if (engine === 'postgresql') {
        await expect
          .poll(() =>
            sql(
              `SELECT pid FROM pg_stat_activity
                WHERE state = 'active' AND datname = current_database() AND query LIKE 'INSERT INTO touched SELECT%'`,
            ),
          )
          .toEqual([]);
      }
    });

    if (engine === 'postgresql') {
      it('writes nothing of a function that is read from, when only a page of it is read', async () => {
        await sql('CREATE TABLE written (n INTEGER)');
        await sql('CREATE FUNCTION write_one(x INTEGER) RETURNS INTEGER LANGUAGE sql AS $$ INSERT INTO written VALUES (x) RETURNING x $$');
        const session = await contract.connect();
        // The Engine refuses the write, which stops what paging would have kept in part.
        await expect(session.run('SELECT write_one(n) FROM numbered', 10)).rejects.toThrow(/read-only/i);
        expect(session.transaction()).toBeUndefined();
        await usable(session);
        expect(await sql('SELECT n FROM written')).toEqual([]);
        // The reading itself leaves no transaction behind, whether it is read to its end or not.
        expect(rowsOf(await session.run(IN_ORDER, 5)).more).toBe(true);
        expect(session.transaction()).toBeUndefined();
        await session.release();
        expect(session.transaction()).toBeUndefined();
        // In a transaction of the user's own the write is theirs, and can be rolled back.
        await session.run('BEGIN');
        await session.run('SELECT write_one(n) FROM numbered', 10);
        await session.run('ROLLBACK');
        expect(await sql('SELECT n FROM written')).toEqual([]);
      });
    }

    if (engine === 'sqlite') {
      it('keeps the session when the statement can be stopped between its rows', { timeout: 20_000 }, async () => {
        const session = await contract.connect();
        await session.run('CREATE TEMP TABLE mine (id INTEGER)');
        const running = expect(session.run(HUGE, 1_000_000_000)).rejects.toThrow(/cancel/i);
        await underWay();
        await session.cancel();
        await running;
        expect(session.lost()).toBe(false);
        expect(rowsOf(await session.run('SELECT id FROM mine')).rows).toEqual([]);
      });
    }
  });
});
