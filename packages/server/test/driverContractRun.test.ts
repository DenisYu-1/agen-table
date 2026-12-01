import type { StatementResult } from '@agentable/shared';
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: running a statement', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const BINARY = { mysql: 'BLOB', mariadb: 'BLOB', postgresql: 'bytea', sqlite: 'BLOB' }[engine];
    const BYTES = engine === 'postgresql' ? "'\\x00ff10'" : "x'00ff10'";
    const rows = (result: StatementResult) => {
      if (!('rows' in result)) throw new Error('the statement answered no rows');
      return result;
    };

    beforeAll(async () => {
      await sql(`CREATE TABLE typed (missing INTEGER, big BIGINT, word VARCHAR(40), blank VARCHAR(40), bytes ${BINARY})`);
      await sql(`INSERT INTO typed VALUES (NULL, 9223372036854775807, 'it''s "é" 🙂', '', ${BYTES})`);
      await sql('CREATE TABLE written (id INTEGER)');
    });

    it('keeps NULL, big integers, text and bytes as the database has them', async () => {
      const session = await contract.connect();
      expect(rows(await session.run('SELECT missing, big, word, blank, bytes FROM typed')).rows).toEqual([
        [null, '9223372036854775807', 'it\'s "é" 🙂', '', { hex: '00ff10' }],
      ]);
    });

    it('says which columns hold numbers', async () => {
      const session = await contract.connect();
      expect(rows(await session.run('SELECT missing, big, word, blank, bytes FROM typed')).columns).toEqual([
        // SQLite has types by value, not by column: nothing is known of a column of NULLs.
        engine === 'sqlite' ? { name: 'missing' } : { name: 'missing', numeric: true },
        { name: 'big', numeric: true },
        { name: 'word' },
        { name: 'blank' },
        { name: 'bytes' },
      ]);
    });

    it('keeps the columns in their order, with the same name twice', async () => {
      const session = await contract.connect();
      const result = rows(await session.run('SELECT 2 AS b, 1 AS a, 3 AS a'));
      expect(result.columns.map(({ name }) => name)).toEqual(['b', 'a', 'a']);
      expect(result.rows).toEqual([['2', '1', '3']]);
    });

    it('keeps the columns of a result without rows', async () => {
      const session = await contract.connect();
      const result = rows(await session.run('SELECT id FROM written WHERE 1 = 0'));
      expect(result.columns.map(({ name }) => name)).toEqual(['id']);
      expect(result.rows).toEqual([]);
    });

    it('says how many rows a write affected', async () => {
      const session = await contract.connect();
      expect(await session.run('INSERT INTO written VALUES (1), (2), (3)')).toEqual({ affected: 3 });
      expect(await session.run('UPDATE written SET id = id + 1 WHERE id > 1')).toEqual({ affected: 2 });
      expect(await session.run('DELETE FROM written WHERE id = 99')).toEqual({ affected: 0 });
      expect(await session.run('DELETE FROM written')).toEqual({ affected: 3 });
      const made = await session.run('CREATE TABLE made (id INTEGER)');
      expect(made).not.toHaveProperty('columns');
      // Not the count of the write before it.
      expect((made as { affected?: number }).affected ?? 0).toBe(0);
    });

    it("fails with the database's message", async () => {
      const session = await contract.connect();
      await expect(session.run('SELECT * FROM nowhere')).rejects.toThrow(/nowhere/);
      expect(rows(await session.run('SELECT 1 AS one')).rows).toEqual([['1']]);
    });

    // SQLite does not say where.
    it.skipIf(engine === 'sqlite')('says where in the statement the database found fault', async () => {
      const session = await contract.connect();
      const statement = "SELECT '🙂é',\n  1 FROM FROM written";
      await expect(session.run(statement)).rejects.toMatchObject({ at: statement.lastIndexOf('FROM') });
      await expect(session.run('SELECT (')).rejects.toMatchObject({ at: 8 });
    });

    it('runs nothing of several statements', async () => {
      const session = await contract.connect();
      await expect(session.run('INSERT INTO written VALUES (7); INSERT INTO written VALUES (8)')).rejects.toThrow();
      expect(await sql('SELECT id FROM written WHERE id IN (7, 8)')).toEqual([]);
    });

    it('takes a statement with a semicolon and a comment after it', async () => {
      const session = await contract.connect();
      const result = await session.run("-- first\nSELECT ';' AS semi; -- done; really\n/* ; */ ;");
      expect(rows(result).rows).toEqual([[';']]);
    });

    it('keeps one session from statement to statement', async () => {
      const session = await contract.connect();
      await session.run('CREATE TEMPORARY TABLE mine (id INTEGER)');
      await session.run('INSERT INTO mine VALUES (5)');
      expect(rows(await session.run('SELECT id FROM mine')).rows).toEqual([['5']]);
      expect(session.lost()).toBe(false);
    });

    it('refuses to write on a Read-only connection', async () => {
      const session = await contract.connect({ readOnly: true });
      await expect(session.run('INSERT INTO written VALUES (9)')).rejects.toThrow(/read.only/i);
      expect(await sql('SELECT id FROM written WHERE id = 9')).toEqual([]);
      expect(rows(await session.run('SELECT word FROM typed')).rows).toHaveLength(1);
    });

    if (engine === 'sqlite') {
      it('writes reals so that they stay reals', async () => {
        const session = await contract.connect();
        const result = rows(await session.run('SELECT 1.0, 1.5, 1e300, -9e999, 2'));
        expect(result.rows).toEqual([['1.0', '1.5', '1e+300', '-Inf', '2']]);
      });

      it('answers the rows of a write that returns some', async () => {
        const session = await contract.connect();
        const result = rows(await session.run('INSERT INTO written VALUES (41) RETURNING id'));
        expect(result.rows).toEqual([['41']]);
      });
    } else {
      it('keeps decimals, dates and times with their precision and time zone', async () => {
        const session = await contract.connect();
        const zoned = engine === 'postgresql' ? 'timestamptz' : 'TIMESTAMP(6) NULL';
        const local = engine === 'postgresql' ? 'timestamp' : 'DATETIME(6)';
        await session.run(mysqlLike ? "SET time_zone = '+00:00'" : "SET TIME ZONE 'UTC'");
        await session.run(
          `CREATE TEMPORARY TABLE times (amount DECIMAL(40, 10), day DATE, seen ${local}, at ${zoned})`,
        );
        await session.run(
          `INSERT INTO times VALUES (123456789012345678901234567890.0000000100, '2026-01-02',
             '2026-01-02 03:04:05.123456', '2026-01-02 03:04:05.5')`,
        );
        await session.run(mysqlLike ? "SET time_zone = '+05:30'" : "SET TIME ZONE 'Asia/Kolkata'");
        expect(rows(await session.run('SELECT * FROM times')).rows).toEqual([
          [
            '123456789012345678901234567890.0000000100',
            '2026-01-02',
            '2026-01-02 03:04:05.123456',
            engine === 'postgresql' ? '2026-01-02 08:34:05.5+05:30' : '2026-01-02 08:34:05.500000',
          ],
        ]);
      });

      it('says that the session is lost once the server has ended it', async () => {
        const session = await contract.connect();
        const own = mysqlLike ? 'SELECT CONNECTION_ID()' : 'SELECT pg_backend_pid()';
        const id = rows(await session.run(own)).rows[0]![0] as string;
        await sql(mysqlLike ? `KILL ${id}` : `SELECT pg_terminate_backend(${id})`);
        await expect.poll(() => session.lost()).toBe(true);
        await expect(session.run('SELECT 1')).rejects.toThrow();
      });
    }

    if (mysqlLike) {
      it('keeps a JSON value as text, and binary text as bytes', async () => {
        const session = await contract.connect();
        const result = rows(await session.run(`SELECT JSON_ARRAY(1, 'é'), CAST('A' AS BINARY), b'101'`));
        expect(result.rows).toEqual([['[1, "é"]', { hex: '41' }, { hex: '05' }]]);
      });

      it('answers the first result of a procedure', async () => {
        onTestFinished(async () => void (await sql('DROP PROCEDURE IF EXISTS both_of')));
        await sql('CREATE PROCEDURE both_of() BEGIN SELECT 1 AS first; SELECT 2 AS second; END');
        const session = await contract.connect();
        expect(await session.run('CALL both_of()')).toEqual({
          columns: [{ name: 'first', numeric: true }],
          rows: [['1']],
        });
        expect(rows(await session.run('SELECT 3')).rows).toEqual([['3']]);
      });
    }

    if (engine === 'postgresql') {
      it('keeps arrays, booleans and JSON as the server writes them', async () => {
        const session = await contract.connect();
        const result = rows(await session.run(`SELECT ARRAY[1, 2], true, '{"a": 1.50}'::json`));
        expect(result.rows).toEqual([['{1,2}', 't', '{"a": 1.50}']]);
      });
    }
  });
});
