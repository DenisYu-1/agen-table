import { describe, expect, it } from 'vitest';
import { fromPickerValue, isUuidType, parseUuid, pickerOf, toPickerValue, uuidText } from '../src/gridEdits.ts';
import { toTsv, uuidFilter, valueView } from '../src/gridModel.ts';

const HEX = '123e4567e89b12d3a456426614174000';
const UUID = '123e4567-e89b-12d3-a456-426614174000';

describe('UUID columns', () => {
  it('are BINARY(16) only', () => {
    expect(isUuidType('binary(16)')).toBe(true);
    expect(isUuidType('BINARY(16)')).toBe(true);
    for (const type of ['binary(4)', 'varbinary(16)', 'bytea', 'uuid', undefined]) expect(isUuidType(type)).toBe(false);
  });
  it('turn bytes into a UUID and back, in plain order', () => {
    expect(uuidText({ hex: HEX })).toBe(UUID);
    expect(uuidText({ hex: 'ab' })).toBeUndefined();
    expect(parseUuid(UUID)).toEqual({ hex: HEX });
    expect(parseUuid(`{${UUID.toUpperCase()}}`)).toEqual({ hex: HEX });
    expect(parseUuid(`0x${HEX}`)).toEqual({ hex: HEX });
    expect(parseUuid('nope')).toBeUndefined();
  });
  it('are copied and shown as UUIDs', () => {
    expect(toTsv(() => [{ hex: HEX }, { hex: HEX }], { anchor: { row: 0, col: 0 }, cursor: { row: 0, col: 1 } }, [true, false])).toBe(`${UUID}\t0x${HEX}`);
    expect(valueView({ hex: HEX }, true).uuid).toBe(UUID);
    expect(valueView({ hex: HEX }).uuid).toBeUndefined();
  });
  it('are written as bytes in a filter', () => {
    expect(uuidFilter(`id = '${UUID}' AND name = '${UUID}'`, ['id'])).toBe(`id = X'${HEX}' AND name = '${UUID}'`);
    expect(uuidFilter(`\`id\`<>'${UUID.toUpperCase()}'`, ['id'])).toBe(`\`id\`<>X'${HEX.toUpperCase()}'`);
    expect(uuidFilter(`uid = '${UUID}'`, ['id'])).toBe(`uid = '${UUID}'`);
  });
});

describe('pickers', () => {
  it('are for dates and times without a time zone', () => {
    expect(pickerOf('date')).toBe('date');
    for (const type of ['datetime', 'datetime(3)', 'timestamp', 'timestamp without time zone', 'timestamp(3) without time zone', 'TIMESTAMP']) {
      expect(pickerOf(type)).toBe('datetime-local');
    }
    for (const type of ['time', 'timestamp with time zone', 'timestamptz', 'text', undefined]) expect(pickerOf(type)).toBeUndefined();
  });
  it('hold what they can and leave the rest as text', () => {
    expect(toPickerValue('date', '2024-01-02')).toBe('2024-01-02');
    expect(toPickerValue('datetime-local', '2024-01-02 03:04:05')).toBe('2024-01-02T03:04:05');
    expect(toPickerValue('datetime-local', '2024-01-02 03:04:05.123')).toBe('2024-01-02T03:04:05.123');
    expect(toPickerValue('datetime-local', '')).toBe('');
    for (const text of ['0000-00-00', '0000-00-00 00:00:00', '2024-01-02 03:04:05.123456', 'now']) {
      expect(toPickerValue(text.length > 10 ? 'datetime-local' : 'date', text)).toBeUndefined();
    }
  });
  it('give text back with a space and seconds', () => {
    expect(fromPickerValue('datetime-local', '2024-01-02T03:04')).toBe('2024-01-02 03:04:00');
    expect(fromPickerValue('datetime-local', '2024-01-02T03:04:05.5')).toBe('2024-01-02 03:04:05.5');
    expect(fromPickerValue('date', '2024-01-02')).toBe('2024-01-02');
  });
});
