import { describe, expect, it } from 'vitest';
import { hiddenColumns, matchingColumns, nearestShown, pruneHidden, shownPlaces } from '../src/gridColumns.ts';

describe('shownPlaces', () => {
  it('leaves out the hidden columns and keeps the order', () => {
    expect(shownPlaces([2, 0, 1, 3], new Set([0, 3]))).toEqual([2, 1]);
    expect(shownPlaces([0, 1], new Set())).toEqual([0, 1]);
  });
});

describe('nearestShown', () => {
  const order = [0, 1, 2, 3, 4];
  it('is the column itself when it is shown', () => {
    expect(nearestShown(order, new Set([1]), 2)).toBe(2);
  });
  it('takes the nearest shown one, the right one first', () => {
    expect(nearestShown(order, new Set([1, 2]), 1)).toBe(0);
    expect(nearestShown(order, new Set([1]), 1)).toBe(2);
    expect(nearestShown(order, new Set([3, 4]), 4)).toBe(2);
  });
  it('goes by the order shown, not the data', () => {
    expect(nearestShown([4, 0, 1], new Set([0]), 0)).toBe(1);
  });
  it('is undefined when nothing is shown', () => {
    expect(nearestShown([0, 1], new Set([0, 1]), 0)).toBeUndefined();
  });
});

describe('matchingColumns', () => {
  const names = ['id', 'user_id', 'Name', 'note'];
  it('keeps the order, finds any part of the name and ignores case', () => {
    expect(matchingColumns(names, 'ID')).toEqual([0, 1]);
    expect(matchingColumns(names, 'NO')).toEqual([3]);
    expect(matchingColumns(names, 'name')).toEqual([2]);
  });
  it('is all of them for no text', () => {
    expect(matchingColumns(names, '')).toEqual([0, 1, 2, 3]);
  });
});

describe('hiddenColumns', () => {
  it('numbers the columns of the data whose keys are hidden', () => {
    expect(hiddenColumns(['a', 'b', 'c'], ['c', 'a', 'gone'])).toEqual(new Set([0, 2]));
    expect(hiddenColumns(['a'], undefined)).toEqual(new Set());
  });
});

describe('pruneHidden', () => {
  it('drops the keys of columns that are gone', () => {
    expect(pruneHidden(['a', 'old'], ['a', 'b'])).toEqual(['a']);
  });
  it('is undefined when none is left, and the same list when none is gone', () => {
    expect(pruneHidden(['old'], ['a'])).toBeUndefined();
    const same = ['a'];
    expect(pruneHidden(same, ['a', 'b'])).toBe(same);
    expect(pruneHidden(undefined, ['a'])).toBeUndefined();
  });
});
