import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: transactions', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const kept = async () =>
      (await sql('SELECT id FROM kept ORDER BY id')).map((row) => String((row as { id: unknown }).id));

    beforeAll(() => sql('CREATE TABLE kept (id INTEGER PRIMARY KEY)'));
    beforeEach(() => sql('DELETE FROM kept'));

    it('says that a transaction is open from BEGIN until it is committed or rolled back', async () => {
      const session = await contract.connect();
      expect(session.transaction()).toBeUndefined();
      await session.run('INSERT INTO kept VALUES (1)');
      expect(session.transaction()).toBeUndefined();

      await session.run('BEGIN');
      expect(session.transaction()).toBe('open');
      await session.run('INSERT INTO kept VALUES (2)');
      await session.run('SELECT id FROM kept');
      expect(session.transaction()).toBe('open');
      await session.run('ROLLBACK');
      expect(session.transaction()).toBeUndefined();
      expect(await kept()).toEqual(['1']);

      await session.run('BEGIN');
      await session.run('INSERT INTO kept VALUES (3)');
      await session.run('COMMIT');
      expect(session.transaction()).toBeUndefined();
      expect(await kept()).toEqual(['1', '3']);
    });

    it('keeps the transaction while a result is read in pages, and after it was left unread', async () => {
      await sql('INSERT INTO kept VALUES (1), (2), (3)');
      const session = await contract.connect();
      await session.run('SELECT id FROM kept', 1);
      expect(session.transaction()).toBeUndefined();
      await session.run('BEGIN');
      await session.run('SELECT id FROM kept', 1);
      expect(session.transaction()).toBe('open');
      await session.more(1);
      await session.release();
      expect(session.transaction()).toBe('open');
      await session.run('ROLLBACK');
      expect(session.transaction()).toBeUndefined();
    });

    it('says what became of the transaction after a statement that fails', async () => {
      const session = await contract.connect();
      await session.run('BEGIN');
      await expect(session.run('SELECT * FROM nowhere')).rejects.toThrow();
      // PostgreSQL then takes nothing but a rollback.
      expect(session.transaction()).toBe(engine === 'postgresql' ? 'failed' : 'open');
      await session.run('ROLLBACK');
      expect(session.transaction()).toBeUndefined();
      await expect(session.run('SELECT * FROM nowhere')).rejects.toThrow();
      expect(session.transaction()).toBeUndefined();
      await session.run('BEGIN');
      await expect(session.run('SELECT * FROM nowhere', 10)).rejects.toThrow();
      expect(session.transaction()).toBe(engine === 'postgresql' ? 'failed' : 'open');
    });

    it('says nothing of a transaction on a Read-only connection', async () => {
      await sql('INSERT INTO kept VALUES (1), (2)');
      const session = await contract.connect({ readOnly: true });
      await session.run('SELECT id FROM kept', 1);
      expect(session.transaction()).toBeUndefined();
      await session.run('SELECT id FROM kept');
      expect(session.transaction()).toBeUndefined();
    });

    if (mysqlLike) {
      it('says that the transaction is gone once the Engine committed by itself', async () => {
        const session = await contract.connect();
        await session.run('START TRANSACTION');
        await session.run('INSERT INTO kept VALUES (1)');
        await session.run('CREATE TABLE committing (id INTEGER)');
        expect(session.transaction()).toBeUndefined();
        expect(await kept()).toEqual(['1']);
        await session.run('START TRANSACTION');
        // It commits before it fails.
        await expect(session.run('CREATE TABLE committing (id INTEGER)')).rejects.toThrow();
        expect(session.transaction()).toBeUndefined();
      });

      it('sees the transaction that a statement opens with autocommit off', async () => {
        await sql('INSERT INTO kept VALUES (1), (2)');
        const session = await contract.connect();
        await session.run('SET autocommit = 0');
        expect(session.transaction()).toBeUndefined();
        await session.run('SELECT id FROM kept');
        expect(session.transaction()).toBe('open');
        await session.run('COMMIT');
        expect(session.transaction()).toBeUndefined();
        await session.run('SELECT id FROM kept', 1);
        expect(session.transaction()).toBe('open');
        await session.release();
        expect(session.transaction()).toBe('open');
        await session.run('ROLLBACK');
        await session.run('INSERT INTO kept VALUES (3)');
        expect(session.transaction()).toBe('open');
        await session.run('ROLLBACK');
        expect(await kept()).toEqual(['1', '2']);
      });

      it('keeps what the statement before left to be asked about', async () => {
        const session = await contract.connect();
        await session.run('START TRANSACTION');
        await session.run('INSERT INTO kept VALUES (1), (2)');
        expect(await session.run('SELECT ROW_COUNT() AS n')).toMatchObject({ rows: [['2']] });
      });

      it('sees what a procedure left open', async () => {
        await sql('CREATE PROCEDURE opening() BEGIN START TRANSACTION; SELECT 1; END');
        const session = await contract.connect();
        await session.run('CALL opening()');
        expect(session.transaction()).toBe('open');
      });
    }

    if (engine === 'sqlite') {
      it('says that the transaction is gone once a conflict rolled it back', async () => {
        const session = await contract.connect();
        await session.run('BEGIN');
        await session.run('INSERT INTO kept VALUES (1)');
        await expect(session.run('INSERT OR ROLLBACK INTO kept VALUES (1)')).rejects.toThrow();
        expect(session.transaction()).toBeUndefined();
      });
    }
  });
});
