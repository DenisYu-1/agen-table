import { describe, expect, it } from 'vitest';
import { hexText, isBinaryType, parseHex, addRow, cellOf, changesOf, newRow, NO_CHANGES, pendingCount, revertAll, revertCell, revertRow, setCell, toggleDelete } from '../src/gridEdits.ts';

const columns = ['id', 'name', 'note'];
const key = ['id'];
const row = ['1', 'a', null];

describe('pending changes of a grid', () => {
  it('sets a cell, counts it and turns it into an update by key and original value', () => {
    const edited = setCell(NO_CHANGES, 0, 1, 'b', row);
    expect(pendingCount(edited)).toBe(1);
    expect(cellOf(edited, 0, 1, row)).toEqual({ value: 'b', changed: true });
    expect(cellOf(edited, 0, 0, row)).toEqual({ value: '1', changed: false });
    expect(changesOf(edited, columns, key)).toEqual([
      { kind: 'update', key: { id: '1' }, original: { name: 'a' }, set: { name: 'b' } },
    ]);
  });

  it('sets NULL and DEFAULT', () => {
    const edited = setCell(setCell(NO_CHANGES, 0, 1, null, row), 0, 2, { default: true }, row);
    expect(changesOf(edited, columns, key)).toEqual([
      { kind: 'update', key: { id: '1' }, original: { name: 'a', note: null }, set: { name: null, note: { default: true } } },
    ]);
  });

  it('is not a change to set a cell to what it was', () => {
    const edited = setCell(setCell(NO_CHANGES, 0, 1, 'b', row), 0, 1, 'a', row);
    expect(pendingCount(edited)).toBe(0);
    expect(changesOf(edited, columns, key)).toEqual([]);
  });

  it('reverts a cell, a row, and everything', () => {
    const two = setCell(setCell(setCell(NO_CHANGES, 0, 1, 'b', row), 0, 2, 'n', row), 4, 1, 'z', ['5', 'y', null]);
    expect(pendingCount(two)).toBe(3);
    expect(pendingCount(revertCell(two, 0, 1))).toBe(2);
    expect(pendingCount(revertRow(two, 0))).toBe(1);
    expect(pendingCount(revertAll())).toBe(0);
  });

  it('marks a row for deletion, once, and unmarks it', () => {
    const marked = toggleDelete(NO_CHANGES, 2, row);
    expect(changesOf(marked, columns, key)).toEqual([
      { kind: 'delete', key: { id: '1' }, original: { name: 'a', note: null } },
    ]);
    expect(pendingCount(toggleDelete(marked, 2, row))).toBe(0);
  });

  it('drops the edits of a row that is deleted', () => {
    const both = toggleDelete(setCell(NO_CHANGES, 0, 1, 'b', row), 0, row);
    expect(changesOf(both, columns, key).map(({ kind }) => kind)).toEqual(['delete']);
  });

  it('adds rows that insert only what was set', () => {
    const added = setCell(addRow(NO_CHANGES), newRow(0), 1, 'x');
    expect(pendingCount(added)).toBe(1);
    expect(cellOf(added, newRow(0), 0)).toEqual({ value: undefined, changed: false });
    expect(changesOf(added, columns, key)).toEqual([{ kind: 'insert', values: { name: 'x' } }]);
    expect(pendingCount(revertRow(added, newRow(0)))).toBe(0);
  });
});

describe('typing binary', () => {
  it('reads hex, with or without 0x and spaces', () => {
    expect(parseHex('0x00FF10')).toEqual({ hex: '00ff10' });
    expect(parseHex('00 ff 10')).toEqual({ hex: '00ff10' });
    expect(parseHex('0x')).toEqual({ hex: '' });
  });

  it('refuses what is not whole bytes of hex', () => {
    for (const text of ['0xabc', 'xyz', '0x0g', '1 2 3', '0x0x00']) expect(parseHex(text)).toBeUndefined();
  });

  it('writes bytes as it reads them', () => {
    expect(parseHex(hexText({ hex: 'abcd' }))).toEqual({ hex: 'abcd' });
  });

  it('knows the binary types of the Engines', () => {
    for (const type of ['bytea', 'BLOB', 'longblob', 'varbinary(16)', 'binary(4)']) expect(isBinaryType(type)).toBe(true);
    for (const type of ['text', 'varchar(20)', undefined]) expect(isBinaryType(type)).toBe(false);
  });
});
