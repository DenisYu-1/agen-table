import { describe, expect, it } from 'vitest';
import { ENGINES, type ConfirmWrites, type Engine } from '../src/index.ts';
import { beginsInManual, lacksWhere, toConfirm } from '../src/sql.ts';

const MYSQL = ['mysql', 'mariadb'] as const;
const on = (list: { on: readonly Engine[]; sql: string }[]) =>
  list.flatMap(({ on, sql }) => on.map((engine) => ({ engine, sql })));

const WITHOUT_WHERE: { on: readonly Engine[]; sql: string }[] = [
  { on: ENGINES, sql: 'DELETE FROM t' },
  { on: ENGINES, sql: 'delete from t -- where id = 1' },
  { on: ENGINES, sql: 'UPDATE t SET a = 1' },
  { on: ENGINES, sql: "UPDATE t SET a = 'where'" },
  { on: ENGINES, sql: 'UPDATE t SET "where" = 1' },
  { on: ENGINES, sql: 'UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)' },
  { on: ENGINES, sql: 'DELETE FROM t ORDER BY id LIMIT 1' },
  { on: ENGINES, sql: 'WITH x AS (SELECT 1 WHERE true) DELETE FROM t' },
  { on: ENGINES, sql: 'WITH x AS (SELECT 1) UPDATE t SET a = 1' },
  { on: ['postgresql'], sql: 'WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone WHERE true' },
  { on: ['postgresql'], sql: 'EXPLAIN ANALYZE DELETE FROM t' },
  { on: ['postgresql'], sql: 'EXPLAIN (ANALYZE, COSTS OFF) UPDATE t SET a = 1' },
  { on: ['mariadb'], sql: 'ANALYZE FORMAT=JSON DELETE FROM t' },
  { on: ['mariadb'], sql: 'BEGIN NOT ATOMIC DELETE FROM t' },
  { on: ['mariadb'], sql: 'SET STATEMENT max_statement_time = 1 FOR DELETE FROM t' },
  { on: MYSQL, sql: '/*! DELETE FROM t */' },
  { on: MYSQL, sql: '/*!50000 UPDATE t SET a = 1 */' },
  // Whether the server runs what the comment holds depends on its version.
  { on: MYSQL, sql: 'DELETE FROM t /*! WHERE id = 1 */' },
  { on: MYSQL, sql: 'DELETE t FROM t JOIN u ON u.id = t.id' },
  { on: MYSQL, sql: 'UPDATE t SET a = @where' },
  // What is run from text, or from a body that is not read through.
  { on: ['postgresql'], sql: 'DO $$ BEGIN DELETE FROM t; END $$' },
  { on: ['postgresql'], sql: 'DO $$ BEGIN UPDATE t SET a = 1; END $$' },
  { on: ['postgresql'], sql: 'DO $x$ BEGIN IF true THEN DELETE FROM t; END IF; END $x$' },
  { on: ['postgresql'], sql: "DO $$ BEGIN EXECUTE 'delete from t'; END $$" },
  { on: ['postgresql'], sql: "DO 'begin delete from t; end'" },
  { on: ['postgresql'], sql: 'DO LANGUAGE plpgsql $$ BEGIN DELETE FROM t WHERE true; DELETE FROM u; END $$' },
  { on: ['postgresql'], sql: 'PREPARE p AS DELETE FROM t' },
  { on: MYSQL, sql: 'PREPARE s FROM "delete from t"' },
  { on: MYSQL, sql: "PREPARE s FROM 'update t set a = 1'" },
  { on: ['mariadb'], sql: 'lbl: BEGIN NOT ATOMIC DELETE FROM t; END' },
  { on: ['mariadb'], sql: 'lbl:BEGIN NOT ATOMIC UPDATE t SET a = 1; END' },
];

const NOT_WITHOUT_WHERE: { on: readonly Engine[]; sql: string }[] = [
  { on: ENGINES, sql: 'DELETE FROM t WHERE id = 1' },
  { on: ENGINES, sql: 'update t set a = 1 where id = 1' },
  { on: ENGINES, sql: 'UPDATE t SET a = (SELECT 1) WHERE id IN (SELECT id FROM u)' },
  { on: ENGINES, sql: 'WITH x AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT * FROM x)' },
  { on: ENGINES, sql: 'SELECT * FROM t FOR UPDATE' },
  { on: ENGINES, sql: "SELECT 'DELETE FROM t'" },
  { on: ENGINES, sql: 'INSERT INTO t VALUES (1)' },
  { on: MYSQL, sql: 'INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE a = 1' },
  { on: ['postgresql', 'sqlite'], sql: 'INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1' },
  { on: ENGINES, sql: 'CREATE TABLE u (a int REFERENCES t (id) ON DELETE CASCADE ON UPDATE CASCADE)' },
  { on: ENGINES, sql: 'CREATE TRIGGER r AFTER UPDATE ON t BEGIN DELETE FROM u; END' },
  { on: ['postgresql'], sql: 'GRANT UPDATE, DELETE ON t TO someone' },
  { on: ['postgresql'], sql: 'MERGE INTO t USING u ON t.id = u.id WHEN MATCHED THEN DELETE' },
  { on: ['postgresql'], sql: 'EXPLAIN DELETE FROM t' },
  { on: ENGINES, sql: 'TRUNCATE TABLE t' },
  { on: ['postgresql'], sql: 'DO $$ BEGIN DELETE FROM t WHERE id = 1; END $$' },
  { on: ['postgresql'], sql: 'DO $$ BEGIN PERFORM 1 FROM t FOR UPDATE; END $$' },
  { on: ['postgresql'], sql: 'DO $$ BEGIN INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1; END $$' },
  { on: ['postgresql'], sql: 'PREPARE p AS DELETE FROM t WHERE id = $1' },
  { on: ['postgresql'], sql: 'CREATE RULE r AS ON DELETE TO t DO INSTEAD NOTHING' },
  { on: MYSQL, sql: 'PREPARE s FROM "delete from t where id = 1"' },
  { on: MYSQL, sql: "PREPARE s FROM 'select 1'" },
  { on: ['mariadb'], sql: 'lbl: BEGIN NOT ATOMIC DELETE FROM t WHERE id = 1; END' },
];

describe('UPDATE or DELETE without WHERE', () => {
  it.each(on(WITHOUT_WHERE))('$engine finds it: $sql', ({ engine, sql }) => {
    expect(lacksWhere(engine, sql)).toBe(true);
  });
  it.each(on(NOT_WITHOUT_WHERE))('$engine finds none: $sql', ({ engine, sql }) => {
    expect(lacksWhere(engine, sql)).toBe(false);
  });
});

describe('manual mode begins no transaction before', () => {
  it.each([
    'VACUUM',
    'CREATE DATABASE d',
    'drop database d',
    'CREATE TABLESPACE s LOCATION \'/x\'',
    'DROP TABLESPACE s',
    'CREATE INDEX CONCURRENTLY i ON t (a)',
    'CREATE UNIQUE INDEX CONCURRENTLY i ON t (a)',
    'DROP INDEX CONCURRENTLY i',
    'REINDEX TABLE CONCURRENTLY t',
    'REINDEX DATABASE d',
    'ALTER SYSTEM SET work_mem = 1',
    'ALTER TABLE t DETACH PARTITION p CONCURRENTLY',
    'CREATE SUBSCRIPTION s CONNECTION \'x\' PUBLICATION p',
  ])('%s', (sql) => {
    expect(beginsInManual(sql)).toBe(false);
  });
  it.each(['INSERT INTO t VALUES (1)', 'CREATE INDEX i ON t (a)', 'CREATE TABLE t (a int)', 'DROP INDEX i'])(
    '%s begins one',
    (sql) => {
      expect(beginsInManual(sql)).toBe(true);
    },
  );
});

describe('which statements ask', () => {
  interface State {
    manual?: boolean;
    inTransaction?: boolean;
  }
  /** The statements asked about, as their places in the list; `!` after one that lacks WHERE. */
  const asked = (engine: Engine, statements: string[], confirmWrites: ConfirmWrites, state: State) =>
    toConfirm(engine, statements, { confirmWrites, manual: false, inTransaction: false, ...state })
      .map(({ index, noWhere }) => `${index}${noWhere ? '!' : ''}`)
      .join(' ');

  const WRITE = 'INSERT INTO t VALUES (1)';
  const ALL = 'DELETE FROM t';

  /** What asks with Confirm writes never, outside transactions and always. */
  const TABLE: [Engine, string[], State, string, string, string][] = [
    ['sqlite', ['SELECT 1'], {}, '', '', ''],
    ['sqlite', [WRITE], {}, '', '0', '0'],
    ['sqlite', ['SELECT 1', WRITE], {}, '', '1', '1'],
    // Cannot be told apart: a write.
    ['sqlite', ['FROBNICATE'], {}, '', '0', '0'],
    ['mysql', ['/*! SELECT 1 */'], {}, '', '0', '0'],
    // Without WHERE, whatever the setting says.
    ['sqlite', [ALL], {}, '0!', '0!', '0!'],
    ['sqlite', [ALL], { inTransaction: true }, '0!', '0!', '0!'],
    ['postgresql', [ALL], { manual: true }, '0!', '0!', '0!'],
    ['sqlite', [WRITE], { inTransaction: true }, '', '', '0'],
    ['sqlite', [WRITE], { manual: true }, '', '', '0'],
    // The statements before it decide whether a statement is inside one.
    ['sqlite', ['BEGIN', WRITE, 'COMMIT', WRITE], {}, '', '3', '1 3'],
    ['sqlite', ['SAVEPOINT a', WRITE], {}, '', '', '1'],
    ['postgresql', ['START TRANSACTION', WRITE, 'ROLLBACK TO SAVEPOINT a', WRITE], {}, '', '', '1 3'],
    ['postgresql', [WRITE, 'COMMIT', WRITE], { manual: true }, '', '', '0 2'],
    // Manual mode begins none before it.
    ['postgresql', ['COMMIT', 'VACUUM'], { manual: true }, '', '1', '1'],
    ['postgresql', ['DROP TABLE t'], { inTransaction: true }, '', '', '0'],
    // MySQL and MariaDB commit by themselves before it, and it stays done.
    ['mysql', ['DROP TABLE t'], { inTransaction: true }, '', '0', '0'],
    ['mariadb', ['BEGIN', 'TRUNCATE t', WRITE], {}, '', '1 2', '1 2'],
    ['mariadb', ['BEGIN', WRITE, 'UPDATE t SET a = 1 WHERE b'], {}, '', '', '1 2'],
    // About the transaction only: nothing is written that was not asked about.
    ['postgresql', ['BEGIN ISOLATION LEVEL SERIALIZABLE', 'SAVEPOINT a', 'RELEASE a', 'ROLLBACK', 'END'], {}, '', '', ''],
    ['mysql', ['START TRANSACTION READ ONLY', 'COMMIT WORK', 'USE shop'], {}, '', '', ''],
    ['mariadb', ['BEGIN NOT ATOMIC DROP TABLE t'], {}, '', '0', '0'],
  ];

  it.each(TABLE)('%s %j %j', (engine, statements, state, never, outside, always) => {
    expect(asked(engine, statements, 'never', state)).toBe(never);
    expect(asked(engine, statements, 'outside-transactions', state)).toBe(outside);
    expect(asked(engine, statements, 'always', state)).toBe(always);
  });
});
