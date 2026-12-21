import { describe, expect, it } from 'vitest';
import { columnSuggestions, columnText } from '../src/columnSuggest.ts';

const NAMES = ['id', 'user_id', 'Idle', 'name', 'order', 'full name'];

describe('columnSuggestions', () => {
  it('matches any part of a name, ignoring case, names that start with the text first', () => {
    expect(columnSuggestions(NAMES, 'id')).toEqual(['id', 'Idle', 'user_id']);
    expect(columnSuggestions(NAMES, 'ID')).toEqual(['id', 'Idle', 'user_id']);
  });
  it('lists every column for no text, in their order', () => {
    expect(columnSuggestions(NAMES, '')).toEqual(NAMES);
  });
  it('lists nothing for text no name holds', () => {
    expect(columnSuggestions(NAMES, 'zzz')).toEqual([]);
  });
});

describe('columnText', () => {
  it('leaves a plain name as it is', () => {
    expect(columnText('mysql', 'user_id')).toBe('user_id');
    expect(columnText('sqlite', 'Idle')).toBe('Idle');
    expect(columnText('mysql', 'Idle')).toBe('Idle');
  });
  it('quotes a name with a space or a reserved word', () => {
    expect(columnText('mysql', 'full name')).toBe('`full name`');
    expect(columnText('postgresql', 'full name')).toBe('"full name"');
    expect(columnText('mariadb', 'order')).toBe('`order`');
    expect(columnText('postgresql', 'ORDER')).toBe('"ORDER"');
  });
  it('quotes capitals on PostgreSQL only', () => {
    expect(columnText('postgresql', 'Idle')).toBe('"Idle"');
    expect(columnText('postgresql', 'idle')).toBe('idle');
  });
  it('doubles the quote inside a name', () => {
    expect(columnText('mysql', 'a`b')).toBe('`a``b`');
  });
});
