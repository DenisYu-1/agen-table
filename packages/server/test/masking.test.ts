import type { Engine } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import { maskedUse, maskedWrite, maskOf } from '../src/mcp/masking.ts';

const masked = maskOf(['*password*', '*token*']);
const use = (sql: string, engine: Engine = 'postgresql') => maskedUse(engine, sql, masked);

describe('mask patterns', () => {
  it('match whole column names, ignoring case, with * and ?', () => {
    expect(masked('password')).toBe(true);
    expect(masked('Password_Hash')).toBe(true);
    expect(masked('api_token')).toBe(true);
    expect(masked('email')).toBe(false);
    const exact = maskOf(['ssn', 'pin?']);
    expect(exact('SSN')).toBe(true);
    expect(exact('ssn_last4')).toBe(false);
    expect(exact('pin1')).toBe(true);
    expect(exact('pin')).toBe(false);
    expect(maskOf([])('password')).toBe(false);
  });
});

describe('a masked column used in a read', () => {
  it('is let through as a bare output column, and its output is masked', () => {
    for (const sql of [
      'SELECT id, password_hash FROM users',
      'SELECT u.password_hash FROM users u',
      'SELECT public.users.password_hash FROM public.users',
      'SELECT DISTINCT password_hash FROM users',
      'SELECT id, email FROM users UNION SELECT id, api_token FROM tokens',
      'SELECT * FROM users WHERE id = 3 ORDER BY id',
      'SELECT u.* FROM users u JOIN orders o ON o.user_id = u.id',
    ]) {
      const found = use(sql);
      expect(found.misused, sql).toBeUndefined();
    }
    const { outputs } = use('SELECT id, password_hash FROM users');
    expect(outputs('password_hash')).toBe(true);
    expect(outputs('id')).toBe(false);
  });

  it('masks the output a bare masked column is renamed to', () => {
    for (const sql of ['SELECT password_hash AS p FROM users', 'SELECT u.password_hash p FROM users u']) {
      const found = use(sql);
      expect(found.misused, sql).toBeUndefined();
      expect(found.outputs('p'), sql).toBe(true);
    }
  });

  it('is refused anywhere else: expressions, functions, WHERE, JOIN, ORDER BY, GROUP BY, subqueries', () => {
    for (const sql of [
      'SELECT substr(password_hash, 1) FROM users',
      'SELECT password_hash || email FROM users',
      'SELECT length(password_hash) AS n FROM users',
      "SELECT id FROM users WHERE password_hash = 'x'",
      "SELECT id FROM users WHERE password_hash LIKE 'a%'",
      'SELECT u.id FROM users u JOIN tokens t ON t.api_token = u.email',
      'SELECT id FROM users ORDER BY password_hash',
      'SELECT count(*) FROM users GROUP BY api_token',
      'SELECT id FROM users HAVING max(password_hash) > 0',
      'SELECT (SELECT password_hash FROM users LIMIT 1)',
      'SELECT x FROM (SELECT password_hash AS x FROM users) t',
      'WITH t AS (SELECT password_hash FROM users) SELECT * FROM t',
      'SELECT CASE WHEN password_hash IS NULL THEN 1 END FROM users',
      'SELECT id FROM users ORDER BY "Password_Hash"',
      'SELECT EXTRACT(YEAR FROM password_hash) FROM users',
      'SELECT id FROM users WHERE id IN (SELECT user_id FROM tokens WHERE api_token IS NOT NULL)',
    ]) {
      expect(use(sql).misused, sql).toMatch(/password_hash|api_token/i);
    }
  });

  it('is refused when its new name is used elsewhere', () => {
    expect(use('SELECT password_hash AS p FROM users ORDER BY p').misused).toBe('password_hash');
  });

  it('is told apart from tables, qualifiers, functions, quoted text and other names', () => {
    for (const sql of [
      'SELECT id FROM password_resets',
      'SELECT r.id FROM users u JOIN password_resets r ON r.user_id = u.id',
      'SELECT id FROM users, password_resets',
      'SELECT password_resets.id FROM password_resets',
      "SELECT id FROM users WHERE email = 'password_hash'",
      'SELECT count(*) AS password_count FROM users',
      'SELECT id FROM users -- ORDER BY password_hash',
    ]) {
      expect(use(sql).misused, sql).toBeUndefined();
    }
    expect(use("SELECT PASSWORD('x')", 'mysql').misused).toBeUndefined();
  });

  it('reads each engine’s quoted names', () => {
    expect(use('SELECT `password_hash` FROM users', 'mysql').misused).toBeUndefined();
    expect(use('SELECT id FROM users WHERE `password_hash` = 1', 'mariadb').misused).toBe('password_hash');
    expect(use('SELECT id FROM users WHERE [password_hash] = 1', 'sqlite').misused).toBe('password_hash');
    expect(use('SELECT id FROM users WHERE "password_hash" = 1', 'sqlite').misused).toBe('password_hash');
    // A string to MySQL.
    expect(use('SELECT id FROM users WHERE email = "password_hash"', 'mysql').misused).toBeUndefined();
  });

  it('masks outputs by their name whatever the query, as SELECT * and SHOW give them', () => {
    const { outputs } = use('SELECT * FROM users');
    expect(outputs('api_token')).toBe(true);
    expect(outputs('email')).toBe(false);
  });
});

describe('a whole row used in a read', () => {
  const rows = (sql: string, engine: Engine = 'postgresql') => maskedUse(engine, sql, masked).rows;

  it('is told with the table or alias it is of, wherever it is', () => {
    for (const sql of [
      'SELECT row_to_json(u) FROM users u',
      'SELECT to_jsonb(u) FROM users AS u',
      'SELECT json_agg(u.*) FROM users u',
      'SELECT u FROM users u',
      'SELECT u::text FROM users u WHERE u.id = 1',
      'SELECT (u).id FROM users u',
      'SELECT o.id FROM orders o JOIN users u ON u.id = o.user_id WHERE row_to_json(u) IS NOT NULL',
    ]) {
      expect(rows(sql), sql).toEqual([{ alias: 'u', table: ['users'] }]);
    }
    expect(rows('SELECT users FROM users')).toEqual([{ alias: 'users', table: ['users'] }]);
    expect(rows('SELECT row_to_json(u) FROM public.users u')).toEqual([{ alias: 'u', table: ['public', 'users'] }]);
  });

  it('of a subquery or a WITH query is told without a table', () => {
    expect(rows('SELECT row_to_json(t) FROM (SELECT * FROM users) t')).toEqual([{ alias: 't' }]);
    expect(rows('SELECT row_to_json(t) FROM (SELECT * FROM users) AS t')).toEqual([{ alias: 't' }]);
    expect(rows('WITH t AS (SELECT * FROM users) SELECT row_to_json(t) FROM t')).toEqual([{ alias: 't' }]);
  });

  it('is not told for columns, for t.* and * of the select list, or for count(*)', () => {
    for (const sql of [
      'SELECT * FROM users',
      'SELECT u.* FROM users u',
      'SELECT u.*, o.id FROM users u JOIN orders o ON o.user_id = u.id',
      'SELECT u.id FROM users u WHERE u.email IS NOT NULL',
      'SELECT count(*) FROM users',
      'SELECT id FROM users, orders WHERE users.id = orders.user_id',
      'SELECT EXTRACT(YEAR FROM created) AS year, created FROM users',
      'SELECT x FROM (SELECT * FROM users) t',
    ]) {
      expect(rows(sql), sql).toEqual([]);
    }
    expect(rows('SELECT u.* FROM users u', 'mysql')).toEqual([]);
    expect(rows('SELECT `u`.* FROM `users` `u`', 'mariadb')).toEqual([]);
  });
});

describe('a masked column used in a write', () => {
  const write = (sql: string, engine: Engine = 'postgresql') => maskedWrite(engine, sql, masked);

  it('is let through only as what is assigned to', () => {
    for (const [sql, engine] of [
      ["UPDATE users SET password_hash = 'x' WHERE id = 1", 'postgresql'],
      ["UPDATE users u SET u.password_hash = 'x', email = 'a' WHERE u.id = 1", 'mysql'],
      ["UPDATE users SET (password_hash, email) = ('x', 'a') WHERE id = 1", 'postgresql'],
      ["INSERT INTO users (id, password_hash) VALUES (1, 'x')", 'postgresql'],
      ["INSERT INTO users (id, `password_hash`) VALUES (1, 'x') ON DUPLICATE KEY UPDATE password_hash = 'y'", 'mysql'],
      ["INSERT INTO users SET id = 1, password_hash = 'x'", 'mariadb'],
      ["INSERT INTO password_resets (id) VALUES (1)", 'postgresql'],
      ['DELETE FROM users WHERE id = 1 RETURNING id', 'postgresql'],
      ['UPDATE users SET email = lower(email)', 'sqlite'],
    ] as const) {
      expect(write(sql, engine), sql).toEqual({ rows: [] });
    }
  });

  it('is refused anywhere else: a value, WHERE, RETURNING, a SELECT that is inserted', () => {
    for (const sql of [
      'UPDATE users SET email = password_hash',
      "UPDATE users SET email = 'x' WHERE password_hash = 'h'",
      "UPDATE users SET email = 'x' RETURNING password_hash || ''",
      "UPDATE users SET email = 'x' RETURNING password_hash",
      'INSERT INTO copies (id, secret) SELECT id, password_hash FROM users',
      "DELETE FROM users WHERE api_token LIKE 'a%'",
      "INSERT INTO users (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET email = users.password_hash",
    ]) {
      expect(write(sql).misused, sql).toMatch(/password_hash|api_token/);
    }
  });

  it('tells whole rows, and every * that is copied or answered', () => {
    expect(write('INSERT INTO copies SELECT * FROM users').rows).toEqual([{ alias: 'users', table: ['users'] }]);
    expect(write('INSERT INTO copies SELECT u.* FROM users u').rows).toEqual([{ alias: 'u', table: ['users'] }]);
    expect(write("UPDATE users SET email = 'x' RETURNING *").rows).toEqual([{ alias: 'users', table: ['users'] }]);
    expect(write('UPDATE users SET bio = users::text').rows).toEqual([{ alias: 'users', table: ['users'] }]);
    expect(write('UPDATE users SET n = n * 2').rows).toEqual([]);
    expect(write('INSERT INTO c (n) SELECT count(*) FROM users').rows).toEqual([]);
  });
});
