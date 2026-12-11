import type { TableStructure, Value } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import {
  constraintsOf,
  followedQuery,
  followWhere,
  moveSelection,
  selectedRange,
  toTsv,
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
