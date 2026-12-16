import { beforeAll, describe, expect, it } from 'vitest';
import type { RowChange } from '@agentable/shared';
import { changeTable, editableOf } from '../src/gridChanges.ts';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: changing rows from the grid', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const schema = () => (engine === 'sqlite' ? 'main' : engine === 'postgresql' ? 'public' : contract.databases.name);
    const q = engine === 'mysql' || engine === 'mariadb' ? '`' : '"';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const json = engine === 'postgresql' ? 'jsonb' : engine === 'sqlite' ? 'TEXT' : 'JSON';
    const bytes = engine === 'postgresql' ? 'bytea' : 'BLOB';
    const exact = engine !== 'sqlite';

    const rows = async (select: string) => {
      const session = await contract.connect();
      const result = await session.run(select);
      return 'rows' in result ? result.rows : [];
    };
    const edit = async (table: string, changes: RowChange[], apply = true) =>
      changeTable(engine, await contract.connect(), { schema: schema(), table, changes, apply }, false);

    beforeAll(async () => {
      await sql(
        `CREATE TABLE ${q}Items${q} (id INTEGER PRIMARY KEY, name VARCHAR(20), amount DECIMAL(20,6), doc ${json}, bin ${bytes}, tag VARCHAR(20) DEFAULT 'none')`,
      );
      await sql(`INSERT INTO ${q}Items${q} (id, name) VALUES (1, 'one'), (2, 'two'), (3, 'three')`);
      await sql(`CREATE TABLE pairs (a INTEGER, b VARCHAR(10), v VARCHAR(10), PRIMARY KEY (a, b))`);
      await sql(`INSERT INTO pairs VALUES (1, 'x', 'p'), (1, 'y', 'q'), (2, 'x', 'r')`);
      await sql(`CREATE TABLE coded (code VARCHAR(10) NOT NULL UNIQUE, v VARCHAR(10))`);
      await sql(`CREATE TABLE loose (code VARCHAR(10) UNIQUE, v VARCHAR(10))`);
      await sql(`CREATE TABLE bare (v VARCHAR(10))`);
    });

    it('identifies rows by the primary key, else a unique key that cannot be NULL', async () => {
      const of = async (table: string, readOnly = false) =>
        editableOf(await contract.connect(), { schema: schema(), table }, readOnly);
      expect(await of('Items')).toEqual({ editable: true, key: ['id'] });
      expect(await of('pairs')).toEqual({ editable: true, key: ['a', 'b'] });
      expect(await of('coded')).toEqual({ editable: true, key: ['code'] });
      for (const table of ['loose', 'bare']) {
        const found = await of(table);
        expect(found).toMatchObject({ editable: false });
        expect(found.editable === false && found.reason).toMatch(/primary key|unique key/i);
      }
      const readOnly = await of('Items', true);
      expect(readOnly).toMatchObject({ editable: false });
      expect(readOnly.editable === false && readOnly.reason).toMatch(/read.only/i);
    });

    it('updates, inserts and deletes in one transaction, and reads the rows back', async () => {
      const result = await edit('Items', [
        { kind: 'update', key: { id: '1' }, original: { name: 'one' }, set: { name: 'o\'ne \\ "x"' } },
        { kind: 'insert', values: { id: '4', name: 'four' } },
        { kind: 'delete', key: { id: '3' } },
      ]);
      expect(result.failure).toBeUndefined();
      expect(result.applied).toBe(true);
      expect(result.statements).toHaveLength(3);
      expect(result.statements[0]).toMatch(/UPDATE .*Items.* SET .*name.* = 'o''ne/);
      expect(await rows(`SELECT id, name FROM ${q}Items${q} ORDER BY id`)).toEqual([
        ['1', 'o\'ne \\ "x"'],
        ['2', 'two'],
        ['4', 'four'],
      ]);
    });

    it('only builds the SQL without apply, and changes nothing', async () => {
      const result = await edit('Items', [{ kind: 'delete', key: { id: '2' } }], false);
      expect(result.applied).toBeUndefined();
      expect(result.statements[0]).toMatch(/^DELETE FROM .*Items.* WHERE .*id.* = '2'/);
      expect(await rows(`SELECT count(*) FROM ${q}Items${q} WHERE id = 2`)).toEqual([['1']]);
    });

    it('sets NULL and DEFAULT, and matches the original NULL', async () => {
      const result = await edit('Items', [
        { kind: 'update', key: { id: '2' }, original: { name: 'two' }, set: { name: null } },
        { kind: 'update', key: { id: '2' }, original: { name: null, amount: null }, set: { amount: '1.5' } },
        { kind: 'insert', values: { id: '5', name: null, tag: { default: true } } },
        { kind: 'insert', values: { id: '6', tag: { default: true } } },
      ]);
      expect(result.failure).toBeUndefined();
      expect(await rows(`SELECT id, name, tag FROM ${q}Items${q} WHERE id IN (2, 5, 6) ORDER BY id`)).toEqual([
        ['2', null, 'none'],
        ['5', null, 'none'],
        ['6', null, 'none'],
      ]);
    });

    it('sets a column to DEFAULT in an update, where the Engine can', async () => {
      await sql(`UPDATE ${q}Items${q} SET tag = 'other' WHERE id = 4`);
      const result = await edit('Items', [
        { kind: 'update', key: { id: '4' }, original: { tag: 'other' }, set: { tag: { default: true } } },
      ]);
      if (engine === 'sqlite') {
        expect(result.failure?.kind).toBe('invalid');
        return;
      }
      expect(result.failure).toBeUndefined();
      expect(await rows(`SELECT tag FROM ${q}Items${q} WHERE id = 4`)).toEqual([['none']]);
    });

    it('writes decimals as given, and matches them as originals', async () => {
      const big = exact ? '12345678901234.123456' : '12.5';
      const again = exact ? '12345678901234.123457' : '13.5';
      const set = (original: string | null, to: string): RowChange[] => [
        { kind: 'update', key: { id: '4' }, original: { amount: original }, set: { amount: to } },
      ];
      expect((await edit('Items', set(null, big))).failure).toBeUndefined();
      expect((await edit('Items', set(big, again))).failure).toBeUndefined();
      const read = (await rows(`SELECT amount FROM ${q}Items${q} WHERE id = 4`))[0]![0];
      expect(Number(read)).toBeCloseTo(Number(again), 3);
      if (exact) {
        expect(read).toBe(again);
        // A decimal that is only close to the original is not the original.
        expect((await edit('Items', set(big, '1'))).failure?.kind).toBe('changed');
      }
    });

    it('writes JSON and matches it as an original', async () => {
      const set = (original: unknown, to: string) =>
        [{ kind: 'update', key: { id: '4' }, original: { doc: original }, set: { doc: to } }] as RowChange[];
      expect((await edit('Items', set(null, '{"a": [1, 2]}'))).failure).toBeUndefined();
      const written = (await rows(`SELECT doc FROM ${q}Items${q} WHERE id = 4`))[0]![0];
      expect(JSON.parse(written as string)).toEqual({ a: [1, 2] });
      expect((await edit('Items', set(written, '[]'))).failure).toBeUndefined();
    });

    it('writes binary and matches it as an original', async () => {
      const bin = { hex: '00ff10c3a9' };
      const next = { hex: 'abcd' };
      const set = (original: unknown, to: unknown) =>
        [{ kind: 'update', key: { id: '4' }, original: { bin: original }, set: { bin: to } }] as RowChange[];
      expect((await edit('Items', set(null, bin))).failure).toBeUndefined();
      expect(await rows(`SELECT bin FROM ${q}Items${q} WHERE id = 4`)).toEqual([[bin]]);
      expect((await edit('Items', set(bin, next))).failure).toBeUndefined();
      expect(await rows(`SELECT bin FROM ${q}Items${q} WHERE id = 4`)).toEqual([[next]]);
    });

    it('finds rows by a composite key', async () => {
      const result = await edit('pairs', [
        { kind: 'update', key: { a: '1', b: 'y' }, original: { v: 'q' }, set: { v: 'Q' } },
        { kind: 'delete', key: { a: '2', b: 'x' } },
      ]);
      expect(result.failure).toBeUndefined();
      expect(await rows('SELECT a, b, v FROM pairs ORDER BY a, b')).toEqual([
        ['1', 'x', 'p'],
        ['1', 'y', 'Q'],
      ]);
    });

    it('says a row changed, and applies nothing, when an original no longer matches', async () => {
      await sql(`UPDATE pairs SET v = 'theirs' WHERE a = 1 AND b = 'x'`);
      const result = await edit('pairs', [
        { kind: 'update', key: { a: '1', b: 'y' }, original: { v: 'Q' }, set: { v: 'mine' } },
        { kind: 'update', key: { a: '1', b: 'x' }, original: { v: 'p' }, set: { v: 'mine' } },
      ]);
      expect(result.applied).toBeUndefined();
      expect(result.failure).toMatchObject({ kind: 'changed', change: 1 });
      expect(await rows('SELECT v FROM pairs ORDER BY a, b')).toEqual([['theirs'], ['Q']]);
    });

    it('does not delete a row that someone else changed, and says so', async () => {
      await sql(`INSERT INTO pairs VALUES (7, 'd', 'old')`);
      await sql(`UPDATE pairs SET v = 'theirs' WHERE a = 7`);
      const result = await edit('pairs', [{ kind: 'delete', key: { a: '7', b: 'd' }, original: { v: 'old' } }]);
      expect(result.applied).toBeUndefined();
      expect(result.failure).toMatchObject({ kind: 'changed', change: 0 });
      expect(await rows('SELECT v FROM pairs WHERE a = 7')).toEqual([['theirs']]);
      expect((await edit('pairs', [{ kind: 'delete', key: { a: '7', b: 'd' }, original: { v: 'theirs' } }])).applied).toBe(true);
    });

    it('matches NULL, decimals, JSON and binary as the original of a delete', async () => {
      const big = exact ? '12345678901234.123456' : '12.5';
      const bin = { hex: '00ff10' };
      await edit('Items', [{ kind: 'insert', values: { id: '40', amount: big, doc: '{"a": 1}', bin } }]);
      const [[doc]] = (await rows(`SELECT doc FROM ${q}Items${q} WHERE id = 40`)) as [[string]];
      const original = { name: null, amount: big, doc, bin, tag: 'none' };
      expect((await edit('Items', [{ kind: 'delete', key: { id: '40' }, original: { ...original, bin: { hex: 'aa' } } }])).failure?.kind).toBe('changed');
      expect((await edit('Items', [{ kind: 'delete', key: { id: '40' }, original: { ...original, name: 'x' } }])).failure?.kind).toBe('changed');
      expect((await edit('Items', [{ kind: 'delete', key: { id: '40' }, original }])).applied).toBe(true);
    });

    const asText: [type: string, value: string][] =
      engine === 'postgresql'
        ? [['json', '{"a" :1}'], ['xml', '<a/>'], ['point', '(1,2)'], ['box', '(1,1),(0,0)'], ['circle', '<(0,0),1>'], ['path', '((0,0),(1,1))'], ['point[]', '{"(1,2)"}']]
        : engine === 'mysql'
          ? [['JSON', '{"a": 1}'], ['DATE', '0000-00-00'], ['DATETIME', '0000-00-00 00:00:00']]
          : [];
    it.each(asText)('matches an original %s, which has no equality that tells it from others', async (type, value) => {
      await sql('DROP TABLE IF EXISTS odd');
      await sql(`CREATE TABLE odd (id INTEGER PRIMARY KEY, v ${type})`);
      // MySQL stores a zero date only where it is told to let faults pass.
      await sql(`INSERT ${engine === 'mysql' ? 'IGNORE ' : ''}INTO odd VALUES (1, '${value}')`);
      const result = await edit('odd', [{ kind: 'update', key: { id: '1' }, original: { v: value }, set: { v: null } }]);
      expect(result.failure).toBeUndefined();
      expect(await rows('SELECT v FROM odd')).toEqual([[null]]);
    });

    it('says a row vanished, and applies nothing', async () => {
      const result = await edit('pairs', [
        { kind: 'insert', values: { a: '9', b: 'z', v: 'new' } },
        { kind: 'delete', key: { a: '5', b: 'nope' } },
      ]);
      expect(result.failure).toMatchObject({ kind: 'vanished', change: 1 });
      expect(await rows('SELECT count(*) FROM pairs WHERE a = 9')).toEqual([['0']]);
    });

    it('returns the database error, and applies nothing', async () => {
      const result = await edit('pairs', [
        { kind: 'update', key: { a: '1', b: 'y' }, original: { v: 'Q' }, set: { v: 'again' } },
        { kind: 'insert', values: { a: '1', b: 'x', v: 'dup' } },
      ]);
      expect(result.failure?.kind).toBe('error');
      expect(result.failure?.change).toBe(1);
      expect(result.failure?.message).toMatch(/duplicate|unique|constraint/i);
      expect(await rows(`SELECT v FROM pairs WHERE b = 'y'`)).toEqual([['Q']]);
      // The session is usable afterwards.
      expect((await edit('pairs', [{ kind: 'delete', key: { a: '1', b: 'y' } }])).applied).toBe(true);
    });

    it('refuses what cannot be a change, without touching the database', async () => {
      for (const change of [
        { kind: 'update', key: { id: '1' }, original: {}, set: { name: 'x' } },
        { kind: 'update', key: { id: '1' }, original: { nope: 'a' }, set: { nope: 'x' } },
        { kind: 'delete', key: {} },
        { kind: 'update', key: { id: '1' }, original: {}, set: {} },
      ] as RowChange[]) {
        expect((await edit('Items', [change])).failure?.kind).toBe('invalid');
      }
      expect((await edit('bare', [{ kind: 'delete', key: { v: 'a' } }])).failure?.kind).toBe('notEditable');
    });

    it('does not take names or values for SQL', async () => {
      const before = await rows('SELECT count(*) FROM pairs');
      const result = await edit('Items', [{ kind: 'insert', values: { id: '7', name: "'); DROP TABLE a;--" } }]);
      expect(result.failure).toBeUndefined();
      expect(await rows('SELECT count(*) FROM pairs')).toEqual(before);
      expect(await rows(`SELECT name FROM ${q}Items${q} WHERE id = 7`)).toEqual([["'); DROP TABLE a;--"]]);
      expect((await edit('Items', [{ kind: 'insert', values: { 'id" = 1; --': '8' } }])).failure?.kind).toBe('invalid');
    });

    it('does not write on a Read-only connection', async () => {
      const session = await contract.connect({ readOnly: true });
      const request = { schema: schema(), table: 'Items', changes: [{ kind: 'delete', key: { id: '7' } }] as RowChange[], apply: true };
      expect((await changeTable(engine, session, request, true)).failure?.kind).toBe('notEditable');
      // Even asked of the session itself.
      expect((await session.apply([{ sql: `DELETE FROM ${q}Items${q}`, params: [] }])).done).toBe(false);
      expect(await rows(`SELECT count(*) FROM ${q}Items${q} WHERE id = 7`)).toEqual([['1']]);
    });
  });
});
