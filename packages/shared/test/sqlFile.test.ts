import { describe, expect, it } from 'vitest';
import { fileNameOf, nextSequence, safeFolder, slugOf } from '../src/sqlFile.ts';

const now = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
const name = 'alter_orders';

describe('the filename of a plain SQL file', () => {
  it.each([
    ['dbmate', '{timestamp}_{name}.sql', '20260102030405_alter_orders.sql'],
    ['Flyway', 'V{timestamp}__{name}.sql', 'V20260102030405__alter_orders.sql'],
    ['golang-migrate', '{sequence:6}_{name}.up.sql', '000007_alter_orders.up.sql'],
    ['a plain sequence', '{sequence}-{name}.sql', '7-alter_orders.sql'],
    ['a date', '{date}_{name}.sql', '2026-01-02_alter_orders.sql'],
  ])('fills the tokens for %s', (_, pattern, expected) => {
    expect(fileNameOf(pattern, { now, sequence: 7, name })).toEqual({ name: expected });
  });

  it.each([
    ['an unknown token', '{nope}.sql', /\{nope\}/],
    ['nothing', '', /pattern/i],
    ['a folder in it', '../{name}.sql', /folder/i],
    ['a backslash', 'a\\b.sql', /folder/i],
    ['a hidden file', '.{name}', /hidden/i],
    ['a name Windows refuses', 'CON.sql', /CON/],
    ['a character Windows refuses', '{name}?.sql', /\?/],
    ['an unclosed token', '{name.sql', /\{/],
  ])('refuses %s', (_, pattern, problem) => {
    expect(fileNameOf(pattern, { now, sequence: 1, name })).toEqual({ problem: expect.stringMatching(problem) });
  });

  it('cannot be led out of its folder by the name', () => {
    expect(fileNameOf('{name}.sql', { now, sequence: 1, name: slugOf('../../etc/passwd') })).toEqual({
      name: 'etc_passwd.sql',
    });
  });
});

describe('the sequence number', () => {
  it('is one more than the largest in the folder, or 1 when there is none', () => {
    const pattern = '{sequence:6}_{name}.up.sql';
    expect(nextSequence(pattern, [])).toBe(1);
    expect(nextSequence(pattern, ['000001_a.up.sql', '000009_b.up.sql', '000010_c.down.sql', 'readme.md'])).toBe(10);
    expect(nextSequence('V{sequence}__{name}.sql', ['V2__a.sql', 'V11__b.sql', '12_x.sql'])).toBe(12);
  });
});

describe('the folder of a plain SQL file', () => {
  it.each([
    ['db/migrations', 'db/migrations'],
    ['./db//migrations/', 'db/migrations'],
    ['', ''],
    ['.', ''],
  ])('keeps %j as %j', (typed, kept) => {
    expect(safeFolder(typed)).toEqual({ folder: kept });
  });

  it.each(['/etc', '../outside', 'a/../../b', 'C:\\x', 'a\\b', '~/x', 'a\0b'])('refuses %j', (typed) => {
    expect(safeFolder(typed)).toEqual({ problem: expect.any(String) });
  });
});
