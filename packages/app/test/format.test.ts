import type { Engine } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import { formatChanges } from '../src/format.ts';

const ENGINES: Engine[] = ['mysql', 'mariadb', 'postgresql', 'sqlite'];

/** The text after formatting it, or what of it the range touches. */
function format(engine: Engine, text: string, from = 0, to = from) {
  return formatChanges(engine, text, from, to).reduceRight(
    (result, change) => result.slice(0, change.from) + change.insert + result.slice(change.to),
    text,
  );
}

describe('formatting SQL', () => {
  it.each(ENGINES)('lays out a query on %s, its words as they were written', (engine) => {
    expect(format(engine, "SELECT id,note from Orders where a=-1 and note='x  y'")).toBe(
      "SELECT\n  id,\n  note\nfrom\n  Orders\nwhere\n  a = -1\n  and note = 'x  y'",
    );
  });

  it.each([
    ['mysql', 'select `a b`, "c  d", a->>\'$.x\', @v:=1, _utf8mb4\'x\' from t # why\nwhere x<=>1 and y=@v'],
    ['mariadb', 'select /*+ NO_ICP(t) */ `a b` from t where x=?'],
    ['postgresql', 'select a::text, j->\'a\'->>\'b\', $1, E\'a\\n\', $q$ a;  b $q$, "My"."T", x<@y, 1.5e+10, @ -5'],
    ['sqlite', 'select [a b], ?1, :name, $v, @x from t where a!=2'],
  ] as [Engine, string][])('formats what is particular to %s', (engine, sql) => {
    const formatted = format(engine, sql);
    expect(formatted).not.toBe(sql);
    expect(formatted.split('\n').length).toBeGreaterThan(3);
  });

  it('formats each statement, and keeps what is between them', () => {
    expect(format('sqlite', '-- first\nselect 1;\n\n/* second */\nselect 2 ; -- end')).toBe(
      '-- first\nselect\n  1;\n\n/* second */\nselect\n  2 ; -- end',
    );
  });

  it('formats only the statements a selection touches', () => {
    expect(format('sqlite', 'select 1;\nselect 2;\nselect 3', 12, 15)).toBe('select 1;\nselect\n  2;\nselect 3');
  });

  it.each([
    ['mysql', 'select ((( from'],
    ['sqlite', "select 'not closed"],
    // Joined onto one line, PostgreSQL would no longer read these as one string.
    ['postgresql', "select 'a'\n'b'"],
    // `N '…'` and `b '…'` are something else.
    ['postgresql', "select N'x'"],
    ['sqlite', "select b'01'"],
    // A body with statements of its own.
    ['mysql', 'create procedure p() begin select 1; select 2; end'],
  ] as [Engine, string][])('leaves what it cannot format on %s as it is: %s', (engine, sql) => {
    const text = engine === 'mysql' && sql.startsWith('create') ? `DELIMITER $$\n${sql}$$` : sql;
    expect(format(engine, text)).toBe(text);
  });

  it('formats the rest around a statement it cannot', () => {
    expect(format('postgresql', "select N'x';\nselect 2")).toBe("select N'x';\nselect\n  2");
  });

  it('keeps a MySQL function name against its parenthesis', () => {
    // With a space, MySQL looks for a stored function of that name.
    for (const call of ['now()', 'sum(a)', 'substr(a, 1)', 'count(*)', 'trim(a)']) {
      expect(format('mysql', `select ${call} from t`)).toContain(call);
    }
  });

  it('keeps DELIMITER lines', () => {
    expect(format('mysql', 'DELIMITER //\nselect 1//\nDELIMITER ;\nselect 2')).toBe(
      'DELIMITER //\nselect\n  1//\nDELIMITER ;\nselect\n  2',
    );
  });
});
