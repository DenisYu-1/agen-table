import type { Engine } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import { maskedUse, maskOf } from '../src/mcp/masking.ts';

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
