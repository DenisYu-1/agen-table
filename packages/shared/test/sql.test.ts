import { describe, expect, it } from 'vitest';
import { ENGINES, type Engine } from '../src/index.ts';
import { classify, delimiterAt, splitStatements, statementAt } from '../src/sql.ts';

const MYSQL = ['mysql', 'mariadb'] as const;

/** What is split off, by Engine. The expected statements are written out, not worked out. */
const SPLITS: { name: string; on: readonly Engine[]; sql: string; into: string[] }[] = [
  { name: 'nothing', on: ENGINES, sql: ' \n ;; ; ', into: [] },
  { name: 'only comments', on: ENGINES, sql: '-- a; b\n/* c; d */ ;', into: [] },
  { name: 'two statements', on: ENGINES, sql: 'SELECT 1; SELECT 2;', into: ['SELECT 1', 'SELECT 2'] },
  { name: 'no last semicolon', on: ENGINES, sql: 'SELECT 1;\nSELECT 2\n', into: ['SELECT 1', 'SELECT 2'] },
  { name: 'comments around', on: ENGINES, sql: '-- one;\nSELECT 1 -- ; no\n; /* ; */ SELECT 2', into: ['SELECT 1', 'SELECT 2'] },
  { name: 'comment within', on: ENGINES, sql: 'SELECT /* ; */ 1', into: ['SELECT /* ; */ 1'] },
  { name: 'string', on: ENGINES, sql: "SELECT 'a;b'; SELECT 2", into: ["SELECT 'a;b'", 'SELECT 2'] },
  { name: 'doubled quote', on: ENGINES, sql: "SELECT 'it''s;'; SELECT 2", into: ["SELECT 'it''s;'", 'SELECT 2'] },
  { name: 'quoted name', on: ENGINES, sql: 'SELECT "a;"";b"; SELECT 2', into: ['SELECT "a;"";b"', 'SELECT 2'] },
  { name: 'a comment inside a string', on: ENGINES, sql: "SELECT '/*'; SELECT '*/'", into: ["SELECT '/*'", "SELECT '*/'"] },
  { name: 'a quote inside a comment', on: ENGINES, sql: "/* ' */ SELECT 1; -- '\nSELECT 2", into: ['SELECT 1', 'SELECT 2'] },
  { name: 'unterminated string', on: ENGINES, sql: "SELECT 1; SELECT 'a; DELETE FROM t", into: ['SELECT 1', "SELECT 'a; DELETE FROM t"] },
  { name: 'backticks', on: ['mysql', 'mariadb', 'sqlite'], sql: 'SELECT `a;``b`; SELECT 2', into: ['SELECT `a;``b`', 'SELECT 2'] },
  { name: 'brackets', on: ['sqlite'], sql: 'SELECT [a;b]; SELECT 2', into: ['SELECT [a;b]', 'SELECT 2'] },
  { name: 'an array is not a name', on: ['postgresql'], sql: "SELECT ARRAY[']']; SELECT 2", into: ["SELECT ARRAY[']']", 'SELECT 2'] },

  { name: 'backslash escape', on: MYSQL, sql: "SELECT 'a\\';b', \"c\\\";d\"; SELECT 2", into: ["SELECT 'a\\';b', \"c\\\";d\"", 'SELECT 2'] },
  { name: 'backslash is a backslash', on: ['postgresql', 'sqlite'], sql: "SELECT 'a\\'; SELECT 2", into: ["SELECT 'a\\'", 'SELECT 2'] },
  { name: 'escape string', on: ['postgresql'], sql: "SELECT E'a\\';b'; SELECT e'\\\\'; SELECT 3", into: ["SELECT E'a\\';b'", "SELECT e'\\\\'", 'SELECT 3'] },
  { name: 'a word ending in e', on: ['postgresql'], sql: "SELECT case'a\\'; SELECT 2", into: ["SELECT case'a\\'", 'SELECT 2'] },
  { name: 'hash comment', on: MYSQL, sql: 'SELECT 1 # ;\n; SELECT 2', into: ['SELECT 1', 'SELECT 2'] },
  { name: 'hash is an operator', on: ['postgresql'], sql: 'SELECT 1 # 2; SELECT 3', into: ['SELECT 1 # 2', 'SELECT 3'] },
  { name: 'two dashes and no space are not a comment', on: MYSQL, sql: 'SELECT 1--1; SELECT 2', into: ['SELECT 1--1', 'SELECT 2'] },
  { name: 'executable comment', on: MYSQL, sql: '/*!40101 SET NAMES utf8 */; SELECT 1 /*! ; */', into: ['/*!40101 SET NAMES utf8 */', 'SELECT 1 /*! ; */'] },
  { name: 'nested comment', on: ['postgresql'], sql: '/* a /* ; */ ; */ SELECT 1; SELECT 2', into: ['SELECT 1', 'SELECT 2'] },
  { name: 'comments do not nest', on: ['mysql', 'mariadb', 'sqlite'], sql: '/* a /* b */ SELECT 1; SELECT 2', into: ['SELECT 1', 'SELECT 2'] },

  { name: 'dollar quotes', on: ['postgresql'], sql: "DO $$ BEGIN; END $$; SELECT $a_1$ $$ ; $a_1$", into: ['DO $$ BEGIN; END $$', 'SELECT $a_1$ $$ ; $a_1$'] },
  { name: 'unterminated dollar quote', on: ['postgresql'], sql: 'SELECT $q$ ; SELECT 2', into: ['SELECT $q$ ; SELECT 2'] },
  { name: 'a dollar in a name', on: ['postgresql'], sql: 'SELECT a$$; SELECT $1; SELECT 1$$;$$', into: ['SELECT a$$', 'SELECT $1', 'SELECT 1$$;$$'] },
  { name: 'dollars elsewhere', on: ['mysql', 'sqlite'], sql: 'SELECT $$; SELECT 2', into: ['SELECT $$', 'SELECT 2'] },
  { name: 'parentheses', on: ['postgresql'], sql: 'CREATE RULE r AS ON INSERT TO t DO (DELETE FROM u; DELETE FROM v); SELECT 2', into: ['CREATE RULE r AS ON INSERT TO t DO (DELETE FROM u; DELETE FROM v)', 'SELECT 2'] },
  {
    name: 'atomic function body',
    on: ['postgresql'],
    sql: 'CREATE OR REPLACE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT CASE WHEN true THEN 1 END; SELECT 2; END; SELECT 3',
    into: ['CREATE OR REPLACE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT CASE WHEN true THEN 1 END; SELECT 2; END', 'SELECT 3'],
  },
  {
    name: 'trigger body',
    on: ['sqlite'],
    sql: 'CREATE TEMP TRIGGER r AFTER INSERT ON t BEGIN UPDATE u SET a = CASE WHEN 1 THEN 2 END; DELETE FROM v; END; SELECT 1',
    into: ['CREATE TEMP TRIGGER r AFTER INSERT ON t BEGIN UPDATE u SET a = CASE WHEN 1 THEN 2 END; DELETE FROM v; END', 'SELECT 1'],
  },
  { name: 'begin is a statement', on: ENGINES, sql: 'BEGIN; SELECT 1; END;', into: ['BEGIN', 'SELECT 1', 'END'] },

  {
    name: 'DELIMITER',
    on: MYSQL,
    sql: 'DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END$$\n  delimiter ;\nCALL p(); SELECT 3',
    into: ['CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END', 'CALL p()', 'SELECT 3'],
  },
  { name: 'DELIMITER //', on: MYSQL, sql: '-- body\nDELIMITER //\nSELECT 1; SELECT 2 //\nSELECT 3//', into: ['SELECT 1; SELECT 2', 'SELECT 3'] },
  { name: 'a delimiter in a string or comment', on: MYSQL, sql: "DELIMITER |\nSELECT '|' /* | */ # |\n| SELECT 2", into: ["SELECT '|'", 'SELECT 2'] },
  { name: 'DELIMITER inside a statement', on: MYSQL, sql: 'SELECT\ndelimiter x; SELECT 2', into: ['SELECT\ndelimiter x', 'SELECT 2'] },
  { name: 'DELIMITER after another on its line', on: MYSQL, sql: 'SELECT 1; delimiter $$\nSELECT 2; 3$$', into: ['SELECT 1', 'SELECT 2; 3'] },
  { name: 'DELIMITER means nothing', on: ['postgresql', 'sqlite'], sql: 'DELIMITER $x\nSELECT 1; SELECT 2', into: ['DELIMITER $x\nSELECT 1', 'SELECT 2'] },
];

describe('splitting into statements', () => {
  const cases = SPLITS.flatMap(({ on, ...split }) => on.map((engine) => ({ engine, ...split })));

  it.each(cases)('$engine: $name', ({ engine, sql, into }) => {
    expect(splitStatements(engine, sql).map(({ text }) => text)).toEqual(into);
  });

  it.each(cases)('$engine: $name: says where each is, and splits one again into itself', ({ engine, sql }) => {
    for (const { from, to, end, text, delimiter } of splitStatements(engine, sql)) {
      expect(sql.slice(from, to)).toBe(text);
      expect(end).toBeGreaterThanOrEqual(to);
      expect(splitStatements(engine, text, delimiter).map((again) => again.text)).toEqual([text]);
    }
  });
});

describe('the statement under the cursor', () => {
  /** `|` is the cursor. */
  const under: [string, string, string | undefined][] = [
    ['within it', 'SELECT 1;\nSEL|ECT 2;\nSELECT 3;', 'SELECT 2'],
    ['at its start', 'SELECT 1;\n|SELECT 2;', 'SELECT 2'],
    ['after its semicolon', 'SELECT 1;|\nSELECT 2;', 'SELECT 1'],
    ['after it on its line', 'SELECT 1; -- one |\nSELECT 2;', 'SELECT 1'],
    ['between two on one line', 'SELECT 1; |SELECT 2;', 'SELECT 2'],
    ['on a blank line before one', 'SELECT 1;\n|\nSELECT 2;', 'SELECT 2'],
    ['on a comment before one', 'SELECT 1;\n-- tw|o\nSELECT 2;', 'SELECT 2'],
    ['after the last', 'SELECT 1;\nSELECT 2;\n\n|', 'SELECT 2'],
    ['inside a string of several lines', "SELECT 'a;\n|b';\nSELECT 2", "SELECT 'a;\nb'"],
    ['where there is none', '-- no|thing', undefined],
  ];
  it.each(under)('%s', (_, marked, found) => {
    const sql = marked.replace('|', '');
    expect(statementAt('sqlite', sql, marked.indexOf('|'))?.text).toBe(found);
  });

  it('knows the delimiter in effect there', () => {
    const sql = 'SELECT 1;\nDELIMITER $$\nSELECT 2; SELECT 3$$\nDELIMITER ;\nSELECT 4;';
    expect(statementAt('mysql', sql, sql.indexOf('3'))).toMatchObject({ text: 'SELECT 2; SELECT 3', delimiter: '$$' });
    expect(delimiterAt('mysql', sql.slice(0, sql.indexOf('3')))).toBe('$$');
    expect(delimiterAt('mysql', sql)).toBe(';');
  });
});

const READS: { on: readonly Engine[]; sql: string }[] = [
  { on: ENGINES, sql: 'SELECT id FROM t' },
  { on: ENGINES, sql: "  -- a comment; with a semicolon\n select id from t where 'a;b delete into' <> ''; " },
  { on: ENGINES, sql: '/* DELETE */ (SELECT 1) UNION (SELECT 2);;' },
  { on: ENGINES, sql: 'WITH x AS (SELECT 1) SELECT * FROM x' },
  { on: ENGINES, sql: 'EXPLAIN SELECT 1' },
  { on: ENGINES, sql: 'SELECT "delete", \'update\' FROM t' },
  { on: MYSQL, sql: 'SHOW TABLES' },
  { on: MYSQL, sql: 'SELECT `into` FROM t # ; DELETE FROM t' },
  { on: ['postgresql'], sql: 'SELECT $q$; DELETE FROM t$q$' },
  { on: ['postgresql'], sql: 'TABLE t' },
  { on: ['sqlite'], sql: 'SELECT [insert] FROM t /* never closed' },
];

/** Each is a write, or cannot be told from one. */
const NOT_READS: { on: readonly Engine[]; sql: string }[] = [
  { on: ENGINES, sql: '' },
  { on: ENGINES, sql: '-- SELECT' },
  { on: ENGINES, sql: 'DELETE FROM t' },
  { on: ENGINES, sql: 'SELECT 1; DELETE FROM t' },
  { on: ENGINES, sql: 'SELECT 1; SELECT 2' },
  { on: ENGINES, sql: '/* SELECT */ DELETE FROM t' },
  { on: ENGINES, sql: "SELECT 'never closed" },
  { on: ENGINES, sql: 'SELECT "never closed' },
  { on: ENGINES, sql: 'COMMIT' },
  { on: ENGINES, sql: 'FROBNICATE' },
  { on: ENGINES, sql: '"SELECT" 1' },
  { on: ENGINES, sql: 'SELECT 1 INTO copy' },
  { on: ENGINES, sql: 'WITH x AS (SELECT 1) DELETE FROM t' },
  { on: ENGINES, sql: 'EXPLAIN ANALYZE CREATE TABLE u AS SELECT 1' },
  { on: ENGINES, sql: 'EXPLAIN ANALYZE EXECUTE prepared' },
  { on: ENGINES, sql: 'EXPLAIN ANALYZE REFRESH MATERIALIZED VIEW v' },
  // The server ends the number before the keyword.
  { on: MYSQL, sql: "SELECT 1.0into OUTFILE '/tmp/x'" },
  { on: MYSQL, sql: '/*! DELETE FROM t */' },
  { on: MYSQL, sql: 'SELECT 1 /*!; DELETE FROM t */' },
  { on: MYSQL, sql: "SELECT '/*M!' " },
  { on: MYSQL, sql: 'SELECT 1 /* never closed' },
  { on: MYSQL, sql: 'DELIMITER $$\nSELECT 1$$' },
  { on: MYSQL, sql: "SELECT 'it\\'s'; DELETE FROM t" },
  { on: ['postgresql'], sql: 'SELECT (1; DELETE FROM t' },
  { on: ['postgresql'], sql: 'SELECT $q$ never closed' },
  { on: ['postgresql'], sql: 'SELECT 1 /* /* */' },
  { on: ['sqlite'], sql: 'PRAGMA query_only = off' },
  { on: ['sqlite'], sql: 'CREATE TRIGGER r AFTER INSERT ON t BEGIN DELETE FROM t; END' },
];

const classified = (list: { on: readonly Engine[]; sql: string }[]) =>
  list.flatMap(({ on, sql }) => on.map((engine) => ({ engine, sql })));

describe('classifying', () => {
  it.each(classified(READS))('$engine reads: $sql', ({ engine, sql }) => {
    expect(classify(engine, sql)).toBe('read');
  });

  it.each(classified(NOT_READS))('$engine may write: $sql', ({ engine, sql }) => {
    expect(classify(engine, sql)).toBe('write');
  });

  // The Read-only check goes by `classify`: it and the splitter must agree on what one statement is.
  it.each(classified([...READS, ...NOT_READS, ...SPLITS]))(
    '$engine takes only what splits into one statement for a read: $sql',
    ({ engine, sql }) => {
      if (classify(engine, sql) === 'read') expect(splitStatements(engine, sql)).toHaveLength(1);
    },
  );
});
