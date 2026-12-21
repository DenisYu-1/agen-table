import { beforeAll, describe, expect, it } from 'vitest';
import type { ExportFormat, ExportSource } from '@agentable/shared';
import { exportRows } from '../src/export.ts';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: exporting rows', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const schema = () => (engine === 'sqlite' ? 'main' : engine === 'postgresql' ? 'public' : contract.databases.name);
    const q = mysqlLike ? '`' : '"';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    /** SQLite keeps 12.50 as the number it is. */
    const price = (text: string) => (engine === 'sqlite' ? String(Number(text)) : text);
    const backslash = mysqlLike ? '\\\\' : '\\';

    const exported = async (format: ExportFormat, source: ExportSource, raw = false) => {
      const chunks: string[] = [];
      const { rows } = await exportRows(engine, await contract.connect(), { format, source, raw }, (chunk) => {
        chunks.push(chunk);
      });
      return { text: chunks.join(''), rows, chunks };
    };
    const table = (where?: string): ExportSource => ({
      schema: schema(),
      table: 'Exp Rows',
      orderBy: 'id',
      ...(where && { where }),
    });

    beforeAll(async () => {
      const [json, blob] = {
        mysql: ['JSON', 'BLOB'],
        mariadb: ['JSON', 'BLOB'],
        postgresql: ['jsonb', 'bytea'],
        sqlite: ['TEXT', 'BLOB'],
      }[engine];
      await sql(
        `CREATE TABLE ${q}Exp Rows${q} (id INTEGER PRIMARY KEY, label VARCHAR(40), price DECIMAL(10,2), doc ${json}, bin ${blob})`,
      );
      const bytes = engine === 'postgresql' ? `decode('00ff', 'hex')` : `X'00ff'`;
      const lineBreak = { mysql: '\\n', mariadb: '\\n', postgresql: `' || chr(10) || '`, sqlite: `' || char(10) || '` }[engine];
      await sql(`INSERT INTO ${q}Exp Rows${q} VALUES (1, 'plain', 12.50, '{"a": 1}', ${bytes})`);
      await sql(`INSERT INTO ${q}Exp Rows${q} (id) VALUES (2)`);
      await sql(`INSERT INTO ${q}Exp Rows${q} (id, label, price) VALUES (3, 'a,"quoted"${lineBreak}line', 0.10)`);
      await sql(`INSERT INTO ${q}Exp Rows${q} (id, label, price) VALUES (4, '=SUM(A1)', -3.00)`);
      await sql(`INSERT INTO ${q}Exp Rows${q} (id, label, price) VALUES (5, 'it''s | ${backslash} pipe', 1)`);
    });

    it('writes CSV: NULL empty, quoting, hex bytes, and formulas neutralized', async () => {
      const { text, rows } = await exported('csv', table());
      expect(rows).toBe(5);
      expect(text).toBe(
        [
          'id,label,price,doc,bin',
          `1,plain,${price('12.50')},"{""a"": 1}",0x00ff`,
          '2,,,,',
          `3,"a,""quoted""\nline",${price('0.10')},,`,
          `4,'=SUM(A1),${price('-3.00')},,`,
          `5,it's | \\ pipe,${price('1.00')},,`,
        ].join('\r\n') + '\r\n',
      );
    });

    it('writes CSV raw, with formulas as they are', async () => {
      const { text } = await exported('csv', table('id = 4'), true);
      expect(text).toBe(`id,label,price,doc,bin\r\n4,=SUM(A1),${price('-3.00')},,\r\n`);
    });

    it('writes JSON with decimals as written, NULL, JSON text and bytes', async () => {
      const { text } = await exported('json', table());
      expect(text).toContain(`"price":${price('12.50')}`);
      const parsed = JSON.parse(text) as Record<string, unknown>[];
      expect(parsed).toHaveLength(5);
      expect(parsed[0]).toMatchObject({ id: 1, label: 'plain', doc: '{"a": 1}', bin: { hex: '00ff' } });
      expect(parsed[1]).toEqual({ id: 2, label: null, price: null, doc: null, bin: null });
      expect(parsed[2]!.label).toBe('a,"quoted"\nline');
      expect(parsed[4]!.label).toBe("it's | \\ pipe");
    });

    it('writes SQL INSERTs that load back what they came from', async () => {
      const { text } = await exported('sql', table());
      const names = ['id', 'label', 'price', 'doc', 'bin'].map((name) => q + name + q).join(', ');
      const into = `INSERT INTO ${q}${schema()}${q}.${q}Exp Rows${q} (${names}) VALUES`;
      const bytes = engine === 'postgresql' ? `'\\x00ff'` : `X'00ff'`;
      const lines = text.trimEnd().split(/;\n(?=INSERT)/).map((line) => line.replace(/;$/, ''));
      expect(lines).toHaveLength(5);
      expect(lines[0]).toBe(`${into} (1, 'plain', ${price('12.50')}, '{"a": 1}', ${bytes})`);
      expect(lines[1]).toBe(`${into} (2, NULL, NULL, NULL, NULL)`);
      expect(lines[2]).toBe(`${into} (3, 'a,"quoted"\nline', ${price('0.10')}, NULL, NULL)`);
      expect(lines[4]).toBe(`${into} (5, 'it''s | ${backslash} pipe', ${price('1.00')}, NULL, NULL)`);
      // Run into a copy of the table, they make the same rows.
      await sql(`CREATE TABLE ${q}Exp Copy${q} AS SELECT * FROM ${q}Exp Rows${q} WHERE 1 = 0`);
      for (const line of lines) await sql(line.replace(`${q}Exp Rows${q}`, `${q}Exp Copy${q}`));
      const copy = await exported('json', { ...table(), table: 'Exp Copy' });
      expect(JSON.parse(copy.text)).toEqual(JSON.parse((await exported('json', table())).text));
    });

    it('writes a Markdown table, escaping pipes and line breaks', async () => {
      const { text } = await exported('markdown', table());
      expect(text.split('\n')).toEqual([
        '| id | label | price | doc | bin |',
        '| --- | --- | --- | --- | --- |',
        `| 1 | plain | ${price('12.50')} | {"a": 1} | 0x00ff |`,
        '| 2 | NULL | NULL | NULL | NULL |',
        `| 3 | a,"quoted"<br>line | ${price('0.10')} | NULL | NULL |`,
        `| 4 | =SUM(A1) | ${price('-3.00')} | NULL | NULL |`,
        `| 5 | it's \\| \\ pipe | ${price('1.00')} | NULL | NULL |`,
        '',
      ]);
    });

    it('exports a filter of the table, and the result of a statement', async () => {
      const filtered = await exported('csv', table('id > 3'));
      expect(filtered.rows).toBe(2);
      const result = await exported('markdown', { sql: `SELECT id FROM ${q}Exp Rows${q} WHERE id < 3 ORDER BY id;` });
      expect(result.text).toBe('| id |\n| --- |\n| 1 |\n| 2 |\n');
      const asSql = await exported('sql', { sql: `SELECT id FROM ${q}Exp Rows${q} WHERE id = 1` });
      expect(asSql.text).toBe(`INSERT INTO ${q}result${q} (${q}id${q}) VALUES (1);\n`);
    });

    it('exports only the columns it is given, in that order', async () => {
      const some = await exported('csv', { ...table('id < 3'), columns: ['label', 'id'] });
      expect(some.text).toBe('label,id\r\nplain,1\r\n,2\r\n');
    });

    it('refuses a statement that writes, and says what the database refused', async () => {
      await expect(exported('csv', { sql: `DELETE FROM ${q}Exp Rows${q}` })).rejects.toThrow(/only reads/i);
      await expect(exported('csv', { sql: 'SELECT 1; SELECT 2' })).rejects.toThrow(/only reads/i);
      await expect(exported('csv', table('nope = 1'))).rejects.toThrow(/nope/);
    });

    it('streams a large result in small chunks, all of it', { timeout: 60_000 }, async () => {
      const s = `${q}Exp Seed${q}`;
      await sql(`CREATE TABLE ${s} (id INTEGER PRIMARY KEY)`);
      await sql(`INSERT INTO ${s} VALUES ${Array.from({ length: 40 }, (_, at) => `(${at + 1})`).join()}`);
      const { rows, chunks, text } = await exported('csv', {
        sql: `SELECT a.id, b.id AS b, c.id AS c FROM ${s} a, ${s} b, ${s} c`,
      });
      expect(rows).toBe(64_000);
      expect(text.split('\r\n')).toHaveLength(64_002);
      expect(chunks.length).toBeGreaterThan(5);
      expect(Math.max(...chunks.map((chunk) => chunk.length))).toBeLessThan(200_000);
    });
  });
});
