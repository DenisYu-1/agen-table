import type { Engine, TableStructure, Value } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import {
  addToFilter,
  cellCondition,
  constraintsOf,
  followedQuery,
  followWhere,
  moveSelection,
  selectedRange,
  pasted,
  toTsv,
  uuidFilter,
  valueView,
  type Selection,
} from '../src/gridModel.ts';

const at = (row: number, col: number) => ({ row, col });
const one = (row: number, col: number): Selection => ({ anchor: at(row, col), cursor: at(row, col) });
const shape = { rows: 100, cols: 4, page: 10 };

describe('moving the cursor', () => {
  it('moves by arrow and stays inside the grid', () => {
    expect(moveSelection(one(5, 1), { key: 'ArrowDown' }, shape)).toEqual(one(6, 1));
    expect(moveSelection(one(5, 1), { key: 'ArrowUp' }, shape)).toEqual(one(4, 1));
    expect(moveSelection(one(5, 1), { key: 'ArrowRight' }, shape)).toEqual(one(5, 2));
    expect(moveSelection(one(5, 1), { key: 'ArrowLeft' }, shape)).toEqual(one(5, 0));
    expect(moveSelection(one(0, 0), { key: 'ArrowUp' }, shape)).toEqual(one(0, 0));
    expect(moveSelection(one(0, 0), { key: 'ArrowLeft' }, shape)).toEqual(one(0, 0));
    expect(moveSelection(one(99, 3), { key: 'ArrowDown' }, shape)).toEqual(one(99, 3));
    expect(moveSelection(one(99, 3), { key: 'ArrowRight' }, shape)).toEqual(one(99, 3));
  });
  it('Tab goes right and wraps to the next row, Shift+Tab goes back', () => {
    expect(moveSelection(one(5, 1), { key: 'Tab' }, shape)).toEqual(one(5, 2));
    expect(moveSelection(one(5, 3), { key: 'Tab' }, shape)).toEqual(one(6, 0));
    expect(moveSelection(one(5, 0), { key: 'Tab', shift: true }, shape)).toEqual(one(4, 3));
    expect(moveSelection(one(99, 3), { key: 'Tab' }, shape)).toBeUndefined();
    expect(moveSelection(one(0, 0), { key: 'Tab', shift: true }, shape)).toBeUndefined();
  });
  it('Home and End go to the ends of the row, with Ctrl of the grid', () => {
    expect(moveSelection(one(5, 2), { key: 'Home' }, shape)).toEqual(one(5, 0));
    expect(moveSelection(one(5, 2), { key: 'End' }, shape)).toEqual(one(5, 3));
    expect(moveSelection(one(5, 2), { key: 'Home', ctrl: true }, shape)).toEqual(one(0, 0));
    expect(moveSelection(one(5, 2), { key: 'End', ctrl: true }, shape)).toEqual(one(99, 3));
  });
  it('page keys move by a page', () => {
    expect(moveSelection(one(50, 1), { key: 'PageDown' }, shape)).toEqual(one(60, 1));
    expect(moveSelection(one(50, 1), { key: 'PageUp' }, shape)).toEqual(one(40, 1));
    expect(moveSelection(one(95, 1), { key: 'PageDown' }, shape)).toEqual(one(99, 1));
    expect(moveSelection(one(3, 1), { key: 'PageUp' }, shape)).toEqual(one(0, 1));
  });
  it('Shift extends the range from the anchor', () => {
    const first = moveSelection(one(5, 1), { key: 'ArrowDown', shift: true }, shape)!;
    expect(first).toEqual({ anchor: at(5, 1), cursor: at(6, 1) });
    const second = moveSelection(first, { key: 'ArrowRight', shift: true }, shape)!;
    expect(second).toEqual({ anchor: at(5, 1), cursor: at(6, 2) });
    expect(selectedRange(second)).toEqual({ fromRow: 5, toRow: 6, fromCol: 1, toCol: 2 });
    // Without Shift the range collapses to the cursor.
    expect(moveSelection(second, { key: 'ArrowDown' }, shape)).toEqual(one(7, 2));
  });
  it('ignores other keys, and an empty grid', () => {
    expect(moveSelection(one(0, 0), { key: 'a' }, shape)).toBeUndefined();
    expect(moveSelection(one(0, 0), { key: 'ArrowDown' }, { rows: 0, cols: 4, page: 10 })).toBeUndefined();
  });
});

describe('copying', () => {
  const rows: Value[][] = [
    ['1', 'a', null],
    ['2', 'tab\there', { hex: 'ff00' }],
    ['3', 'say "hi"', 'line\nbreak'],
  ];
  const rowAt = (index: number) => rows[index];
  it('writes a range as tab-separated lines', () => {
    expect(toTsv(rowAt, { anchor: at(0, 0), cursor: at(0, 1) })).toBe('1\ta');
    expect(toTsv(rowAt, { anchor: at(1, 1), cursor: at(0, 0) })).toBe('1\ta\n2\t"tab\there"');
  });
  it('writes NULL as nothing and binary as hex', () => {
    expect(toTsv(rowAt, { anchor: at(0, 2), cursor: at(1, 2) })).toBe('\n0xff00');
  });
  it('quotes what would break the lines', () => {
    expect(toTsv(rowAt, { anchor: at(2, 1), cursor: at(2, 2) })).toBe('"say ""hi"""\t"line\nbreak"');
  });
  it('writes rows not read yet as empty', () => {
    expect(toTsv(() => undefined, { anchor: at(0, 0), cursor: at(1, 1) })).toBe('\t\n\t');
  });
  it('takes the quotes a copied cell was given off again, and leaves other text alone', () => {
    expect(pasted('"{""a"": 1}"')).toBe('{"a": 1}');
    expect(pasted('"line\nbreak"')).toBe('line\nbreak');
    for (const text of ['', '"', '""', '"quoted"', 'say "hi"', '{"a": 1}', '1\t2', '"a""b"\t"c""d"']) expect(pasted(text)).toBe(text);
  });
});

describe('the value panel', () => {
  it('shows text as it is', () => {
    expect(valueView('hello')).toEqual({ kind: 'text', text: 'hello' });
  });
  it('formats JSON', () => {
    expect(valueView('{"a":[1,2],"b":null}')).toEqual({
      kind: 'json',
      text: '{\n  "a": [\n    1,\n    2\n  ],\n  "b": null\n}',
    });
  });
  it('does not take a bare number or a broken document for JSON', () => {
    expect(valueView('42').kind).toBe('text');
    expect(valueView('{"a":').kind).toBe('text');
  });
  it('shows binary as hex bytes', () => {
    expect(valueView({ hex: '00ff10' })).toEqual({ kind: 'binary', text: '00 ff 10', bytes: 3 });
  });
  it('shows NULL', () => {
    expect(valueView(null)).toEqual({ kind: 'null', text: 'NULL' });
  });
});

const structure: TableStructure = {
  columns: [
    { name: 'id', type: 'integer', nullable: false },
    { name: 'parent_id', type: 'integer', nullable: true },
    { name: 'email', type: 'text', nullable: false },
  ],
  keys: [
    { name: 'PRIMARY', primary: true, columns: ['id'] },
    { name: 'email_key', columns: ['email'] },
  ],
  foreignKeys: [
    {
      name: 'fk',
      columns: ['parent_id'],
      references: { schema: 'main', table: 'parents', columns: ['id'] },
      onDelete: 'NO ACTION',
      onUpdate: 'NO ACTION',
    },
  ],
  indexes: [],
  checks: [],
  triggers: [],
};

describe('constraints of a column', () => {
  it('lists type, nullability, keys and references', () => {
    expect(constraintsOf(structure, 'id')).toEqual(['integer', 'NOT NULL', 'Primary key']);
    expect(constraintsOf(structure, 'parent_id')).toEqual([
      'integer',
      'NULL allowed',
      'Foreign key to main.parents (id)',
    ]);
    expect(constraintsOf(structure, 'email')).toEqual(['text', 'NOT NULL', 'Unique (email_key)']);
    expect(constraintsOf(undefined, 'id')).toEqual([]);
  });
});

describe('following a foreign key', () => {
  const names = ['id', 'parent_id', 'email'];
  const fk = structure.foreignKeys[0]!;
  it('filters the referenced table to the row', () => {
    expect(followWhere('postgresql', fk, names, ['7', '3', 'x'])).toBe(`"id" = '3'`);
    expect(followWhere('mysql', fk, names, ['7', "o'neil\\", 'x'])).toBe("`id` = 'o''neil\\\\'");
  });
  it('matches every column of a composite key', () => {
    const composite = { ...fk, columns: ['id', 'email'], references: { schema: 's', table: 't', columns: ['a', 'b'] } };
    expect(followWhere('sqlite', composite, names, ['7', '3', 'x'])).toBe(`"a" = '7' AND "b" = 'x'`);
  });
  it('cannot follow a NULL or a column that is not shown', () => {
    expect(followWhere('sqlite', fk, names, ['7', null, 'x'])).toBeUndefined();
    expect(followWhere('sqlite', fk, ['id'], ['7'])).toBeUndefined();
  });
  it('writes binary as the Engine reads it', () => {
    const blob = { ...fk, columns: ['id'], references: { schema: 's', table: 't', columns: ['k'] } };
    expect(followWhere('sqlite', blob, names, [{ hex: 'ab' }, null, 'x'])).toBe(`"k" = X'ab'`);
    expect(followWhere('postgresql', blob, names, [{ hex: 'ab' }, null, 'x'])).toBe(`"k" = '\\xab'::bytea`);
  });
});

describe('the condition of a cell', () => {
  const of = (engine: Engine, type: string, value: Value, more = {}) => cellCondition(engine, { name: 'c', type, ...more }, value);
  const number = { numeric: true };
  it('writes numbers bare, and what is not a plain number quoted', () => {
    expect(of('mysql', 'decimal(40,20)', '-12345678901234567890.10', number)).toBe('`c` = -12345678901234567890.10');
    expect(of('postgresql', 'double precision', '1e+20', number)).toBe('"c" = 1e+20');
    expect(of('postgresql', 'numeric', 'NaN', number)).toBe(`"c" = 'NaN'`);
    expect(of('postgresql', 'money', '$1.00', number)).toBe(`"c" = '$1.00'`);
    // A number kept as text is text.
    expect(of('sqlite', 'TEXT', '007')).toBe(`"c" = '007'`);
  });
  it('finds a number of SQLite whether it is kept as a number or as text, where the column does not turn one into the other', () => {
    expect(of('sqlite', '', '5', number)).toBe(`"c" IN (5, '5')`);
    expect(of('sqlite', '', '5')).toBe(`"c" IN (5, '5')`);
    expect(of('sqlite', 'BLOB', '-2.5')).toBe(`"c" IN (-2.5, '-2.5')`);
    expect(of('sqlite', '', 'z')).toBe(`"c" = 'z'`);
    expect(of('sqlite', 'INTEGER', '5', number)).toBe('"c" = 5');
    expect(of('sqlite', 'INTEGER', '5')).toBe(`"c" = '5'`);
    expect(of('sqlite', 'REAL', 'Inf', number)).toBe(`"c" IN (9e999, 'Inf')`);
    expect(of('sqlite', 'REAL', '-Inf', number)).toBe(`"c" IN (-9e999, '-Inf')`);
    expect(of('sqlite', 'TEXT', 'Inf')).toBe(`"c" = 'Inf'`);
  });
  it('writes text, dates and times quoted, as read', () => {
    expect(of('sqlite', 'TEXT', "o'neil\\")).toBe(`"c" = 'o''neil\\'`);
    expect(of('postgresql', 'text', "o'neil\\")).toBe(`"c" = 'o''neil\\'`);
    expect(of('mariadb', 'text', "o'neil\\")).toBe("`c` = 'o''neil\\\\'");
    expect(of('mysql', 'datetime(6)', '2024-01-02 03:04:05.000006')).toBe("`c` = '2024-01-02 03:04:05.000006'");
  });
  it('compares a zero date of MySQL as text, which refuses it as a date', () => {
    expect(of('mysql', 'datetime', '0000-00-00 00:00:00')).toBe("CAST(`c` AS CHAR) = '0000-00-00 00:00:00'");
    expect(of('mysql', 'date', '2024-05-00')).toBe("CAST(`c` AS CHAR) = '2024-05-00'");
    expect(of('mysql', 'varchar(20)', '0000-00-00')).toBe("`c` = '0000-00-00'");
    expect(of('mariadb', 'date', '0000-00-00')).toBe("`c` = '0000-00-00'");
  });
  it('writes line breaks so that they fit the one line of the field', () => {
    expect(of('mysql', 'text', 'a\r\nb')).toBe("`c` = 'a\\r\\nb'");
    expect(of('postgresql', 'text', "it's\\a\nb")).toBe(`"c" = E'it''s\\\\a\\nb'`);
    expect(of('sqlite', 'TEXT', 'a\nb')).toBe(`"c" = ('a' || char(10) || 'b')`);
  });
  it('asks for NULL with IS NULL, whatever the type', () => {
    expect(of('mysql', 'json', null)).toBe('`c` IS NULL');
    expect(of('sqlite', 'TEXT', null)).toBe('"c" IS NULL');
  });
  it('writes binary as the hex literal of the Engine, and a UUID column as a dashed UUID', () => {
    const hex = '123e4567e89b12d3a456426614174000';
    expect(of('mysql', 'varbinary(16)', { hex })).toBe(`\`c\` = X'${hex}'`);
    expect(of('sqlite', 'BLOB', { hex: 'ab' })).toBe(`"c" = X'ab'`);
    expect(of('postgresql', 'bytea', { hex: 'ab' })).toBe(`"c" = '\\xab'::bytea`);
    // MariaDB takes X'01' for text where it is compared with a number.
    expect(of('mariadb', 'bit(1)', { hex: '01' })).toBe('`c` = 0x01');
    const uuid = of('mariadb', 'binary(16)', { hex }, { uuid: true });
    expect(uuid).toBe("`c` = '123e4567-e89b-12d3-a456-426614174000'");
    expect(uuidFilter(uuid, ['c'])).toBe(`\`c\` = X'${hex}'`);
  });
  it('compares JSON and XML as text', () => {
    expect(of('postgresql', 'jsonb', '{"a": 1}')).toBe(`"c"::text = '{"a": 1}'`);
    expect(of('postgresql', 'xml', '<a/>')).toBe(`"c"::text = '<a/>'`);
    expect(of('postgresql', 'point', '(1,2)')).toBe(`"c"::text = '(1,2)'`);
    for (const type of ['line', 'lseg', 'box', 'path', 'polygon', 'circle', 'circle[]']) {
      expect(of('postgresql', type, 'x')).toBe(`"c"::text = 'x'`);
    }
    expect(of('postgresql', 'json[]', '{}')).toBe(`"c"::text = '{}'`);
    expect(of('mysql', 'json', '{"a": "\\n"}')).toBe('CAST(`c` AS CHAR) = \'{"a": "\\\\n"}\'');
    expect(of('sqlite', 'JSON', '{"a":1}')).toBe(`"c" = '{"a":1}'`);
  });
});

describe('adding a condition to a filter', () => {
  it('stands alone in an empty field, and else is joined with AND', () => {
    expect(addToFilter('mysql', ' ', 'b = 2')).toBe('b = 2');
    expect(addToFilter('mysql', ' a = 1 ', 'b = 2')).toBe('a = 1 AND b = 2');
    expect(addToFilter('mysql', 'b = 1', 'b = 2')).toBe('b = 1 AND b = 2');
  });
  it('puts what is there in brackets if it contains OR, XOR or ||', () => {
    expect(addToFilter('mysql', 'a = 1 or a = 3', 'b = 2')).toBe('(a = 1 or a = 3) AND b = 2');
    expect(addToFilter('mysql', 'a = 1 XOR a = 3', 'b = 2')).toBe('(a = 1 XOR a = 3) AND b = 2');
    expect(addToFilter('mysql', 'a||c', 'b = 2')).toBe('(a||c) AND b = 2');
    expect(addToFilter('mysql', "a = 'this or that'", 'b = 2')).toBe("(a = 'this or that') AND b = 2");
    expect(addToFilter('mysql', 'color = 1', 'b = 2')).toBe('color = 1 AND b = 2');
  });
  it('does not add a condition that is there already', () => {
    for (const where of ['b = 2', 'a = 1 AND b = 2', 'b = 2 and a = 1', '((a = 1 OR c = 3) AND b = 2) AND d = 4']) {
      expect(addToFilter('mysql', where, 'b = 2')).toBe(where);
    }
    const text = "b = 'x AND y or z'";
    expect(addToFilter('mysql', `a = 1 AND ${text}`, text)).toBe(`a = 1 AND ${text}`);
  });
  it('adds one that is only a part of what is there', () => {
    expect(addToFilter('mysql', 'b = 20', 'b = 2')).toBe('b = 20 AND b = 2');
    expect(addToFilter('mysql', 'NOT b = 2', 'b = 2')).toBe('NOT b = 2 AND b = 2');
    expect(addToFilter('mysql', 'a = 1 AND b = 2 OR c = 3', 'b = 2')).toBe('(a = 1 AND b = 2 OR c = 3) AND b = 2');
    expect(addToFilter('mysql', "a = ' AND b = 2'", 'b = 2')).toBe("a = ' AND b = 2' AND b = 2");
    expect(addToFilter('mysql', '(b = 2) = (a)', 'b = 2')).toBe('(b = 2) = (a) AND b = 2');
    for (const where of [
      'CASE WHEN a = 1 AND b = 2 AND c = 3 THEN 0 ELSE 1 END',
      '(CASE WHEN a = 1 AND b = 2 AND c = 3 THEN 0 ELSE 1 END)',
      'CASE WHEN t.end = 1 AND b = 2 AND c = 3 THEN 0 ELSE 1 END',
      'a BETWEEN 1 AND b = 2',
      'a NOT BETWEEN c BETWEEN 1 AND 2 AND b = 2',
      'a = 1 AND b = 2 AND c = 3 /*! IS NULL XOR 1 */',
    ]) {
      const there = /XOR/.test(where) ? `(${where})` : where;
      expect(addToFilter('mysql', where, 'b = 2')).toBe(`${there} AND b = 2`);
    }
    expect(addToFilter('postgresql', 'ARRAY[a AND b = 2 AND c] = d', 'b = 2')).toBe('ARRAY[a AND b = 2 AND c] = d AND b = 2');
    expect(addToFilter('mysql', 'a = 1) OR (a = 3 AND b = 2', 'b = 2')).toBe('(a = 1) OR (a = 3 AND b = 2) AND b = 2');
  });
  it('knows a condition after a BETWEEN', () => {
    expect(addToFilter('mysql', 'a BETWEEN 1 AND 5 AND b = 2', 'b = 2')).toBe('a BETWEEN 1 AND 5 AND b = 2');
  });
});

describe('following a foreign key into an open table', () => {
  const current = { where: "id = '1'", orderBy: '`name`' };
  it('narrows by the new where and keeps the order', () => {
    expect(followedQuery(current, "id = '1'", "id = '2'")).toEqual({ where: "id = '2'", orderBy: '`name`' });
  });
  it('does nothing while the where is the same, or none is given', () => {
    expect(followedQuery(current, "id = '2'", "id = '2'")).toBeUndefined();
    expect(followedQuery(current, "id = '2'", undefined)).toBeUndefined();
  });
});
