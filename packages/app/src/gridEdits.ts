import type { CellValue, RowChange, Value } from '@agentable/shared';

/**
 * What the user has changed in a grid and not yet applied. Rows read are told by their index, and keep the row
 * as it was read, so that a change is made against the values that were seen. New rows are told by `newRow`.
 */
export interface Pending {
  updates: ReadonlyMap<number, { original: Value[]; set: ReadonlyMap<number, CellValue> }>;
  deletes: ReadonlyMap<number, Value[]>;
  /** Each new row's cells that were set, by column; the others are left to the database. */
  inserts: ReadonlyArray<ReadonlyMap<number, CellValue>>;
}

export const NO_CHANGES: Pending = { updates: new Map(), deletes: new Map(), inserts: [] };

/** Pending changes as JSON can carry them, to be kept while the page is reloaded. */
export interface PendingJson {
  updates: [number, { original: Value[]; set: [number, CellValue][] }][];
  deletes: [number, Value[]][];
  inserts: [number, CellValue][][];
}

export const pendingToJson = ({ updates, deletes, inserts }: Pending): PendingJson => ({
  updates: [...updates].map(([target, { original, set }]) => [target, { original, set: [...set] }]),
  deletes: [...deletes],
  inserts: inserts.map((cells) => [...cells]),
});

export const pendingFromJson = ({ updates, deletes, inserts }: PendingJson): Pending => ({
  updates: new Map(updates.map(([target, { original, set }]) => [target, { original, set: new Map(set) }])),
  deletes: new Map(deletes),
  inserts: inserts.map((cells) => new Map(cells)),
});

/** The target of the `at`th new row: below zero, where rows read are not. */
export const newRow = (at: number) => -1 - at;
/** Whether a target is a new row, not a row read. */
export const isNewRow = (target: number) => target < 0;
/** Which new row a target is. */
export const insertOf = (target: number) => -1 - target;

export const isDefault = (cell: CellValue | undefined): cell is { default: true } =>
  cell !== null && typeof cell === 'object' && 'default' in cell;

/** Whether a column's type, as the Engine writes it, holds bytes. */
export const isBinaryType = (type: string | undefined) => /blob|binary|bytea/i.test(type ?? '');

/** Bytes as they are typed: `0x` and hex digits, in pairs. */
export const hexText = (value: { hex: string }) => `0x${value.hex}`;

/** Bytes from what was typed: hex digits in pairs, with `0x` before them and spaces between them if wanted. `undefined` if it is not. */
export function parseHex(text: string): { hex: string } | undefined {
  const digits = text.trim().replace(/^0x/i, '').replace(/\s+/g, '');
  return /^([0-9a-f]{2})*$/i.test(digits) ? { hex: digits.toLowerCase() } : undefined;
}

/** Whether a column's type is a UUID column: `BINARY(16)`. */
export const isUuidType = (type: string | undefined) => /^binary\s*\(\s*16\s*\)/i.test(type ?? '');

/** Sixteen bytes as a UUID: 8-4-4-4-12 hex digits, in the order the bytes are in. `undefined` if it is not sixteen bytes. */
export function uuidText(value: { hex: string }): string | undefined {
  const h = value.hex;
  return h.length === 32 ? `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` : undefined;
}

/** Bytes from a typed UUID (dashes and braces optional), or from hex. `undefined` if it is neither. */
export function parseUuid(text: string): { hex: string } | undefined {
  const digits = text.trim().replace(/^\{(.*)\}$/, '$1').replaceAll('-', '');
  if (/^[0-9a-f]{32}$/i.test(digits)) return { hex: digits.toLowerCase() };
  return parseHex(text);
}

export type Picker = 'date' | 'datetime-local';

/** Which native picker a column's type gets; none for time, and for time zones, which a picker cannot carry. */
export function pickerOf(type: string | undefined): Picker | undefined {
  const t = (type ?? '').toLowerCase().trim();
  if (/with time zone|timestamptz/.test(t)) return undefined;
  if (t === 'date') return 'date';
  return /^(datetime|timestamp)\b/.test(t) ? 'datetime-local' : undefined;
}

const DATE = /^(?!0000)\d{4}-(?!00)[01]\d-(?!00)[0-3]\d$/;
const DATETIME = /^((?!0000)\d{4}-(?!00)[01]\d-(?!00)[0-3]\d)[ T](\d{2}:\d{2})(?::(\d{2})(\.\d{1,3})?)?$/;

/**
 * What a picker is given from the text of a cell, or `undefined` where the picker cannot hold it (a zero date, more
 * than milliseconds): then the cell stays a text input. Empty is fine.
 */
export function toPickerValue(picker: Picker, text: string): string | undefined {
  if (text === '') return '';
  if (picker === 'date') return DATE.test(text) ? text : undefined;
  const found = DATETIME.exec(text);
  if (!found) return undefined;
  return `${found[1]}T${found[2]}:${found[3] ?? '00'}${found[4] ?? ''}`;
}

/** The text of a cell from what a picker says: a space, not a `T`, and seconds always. */
export function fromPickerValue(picker: Picker, value: string): string {
  if (picker === 'date' || value === '') return value;
  const [day, time = ''] = value.split('T');
  return `${day} ${/^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time}`;
}

function same(left: CellValue | undefined, right: CellValue | undefined): boolean {
  if (left === null || right === null || typeof left === 'string' || typeof right === 'string' || !left || !right) return left === right;
  if (isDefault(left) || isDefault(right)) return isDefault(left) && isDefault(right);
  return left.hex === right.hex;
}

export function pendingCount(pending: Pending): number {
  let count = pending.deletes.size + pending.inserts.length;
  for (const { set } of pending.updates.values()) count += set.size;
  return count;
}

/** A cell as it shows: what it was set to, or else what was read. `undefined` is a new row's cell left to the database. */
export function cellOf(pending: Pending, target: number, column: number, read?: Value[]) {
  if (isNewRow(target)) {
    const value = pending.inserts[insertOf(target)]?.get(column);
    return { value, changed: value !== undefined };
  }
  const set = pending.updates.get(target)?.set.get(column);
  return set === undefined ? { value: read?.[column], changed: false } : { value: set, changed: true };
}

/** `read` is the row as it was read, for a row that was. */
export function setCell(pending: Pending, target: number, column: number, value: CellValue, read?: Value[]): Pending {
  if (isNewRow(target)) {
    const inserts = pending.inserts.map((cells, at) => (at === insertOf(target) ? new Map(cells).set(column, value) : cells));
    return { ...pending, inserts };
  }
  const updates = new Map(pending.updates);
  const known = updates.get(target);
  const original = known?.original ?? read;
  if (!original) return pending;
  const set = new Map(known?.set);
  if (same(value, original[column])) set.delete(column);
  else set.set(column, value);
  if (set.size) updates.set(target, { original, set });
  else updates.delete(target);
  return { ...pending, updates };
}

export function revertCell(pending: Pending, target: number, column: number): Pending {
  if (isNewRow(target)) {
    const inserts = pending.inserts.map((cells, at) => {
      if (at !== insertOf(target)) return cells;
      const left = new Map(cells);
      left.delete(column);
      return left;
    });
    return { ...pending, inserts };
  }
  const known = pending.updates.get(target);
  if (!known) return pending;
  const updates = new Map(pending.updates);
  const set = new Map(known.set);
  set.delete(column);
  if (set.size) updates.set(target, { ...known, set });
  else updates.delete(target);
  return { ...pending, updates };
}

/** A new row is dropped; a row read is as it was read, and not marked for deletion. */
export function revertRow(pending: Pending, target: number): Pending {
  if (isNewRow(target)) return { ...pending, inserts: pending.inserts.filter((_, at) => at !== insertOf(target)) };
  const updates = new Map(pending.updates);
  const deletes = new Map(pending.deletes);
  updates.delete(target);
  deletes.delete(target);
  return { ...pending, updates, deletes };
}

export const revertAll = (): Pending => NO_CHANGES;

export function addRow(pending: Pending): Pending {
  return { ...pending, inserts: [...pending.inserts, new Map()] };
}

export function toggleDelete(pending: Pending, target: number, read: Value[]): Pending {
  const deletes = new Map(pending.deletes);
  if (!deletes.delete(target)) deletes.set(target, read);
  return { ...pending, deletes };
}

/** The changes to send. `columns` are the grid's, and `key` those that find a row. */
export function changesOf(pending: Pending, columns: string[], key: string[]): RowChange[] {
  const byName = (read: Value[], names: string[]) =>
    Object.fromEntries(names.map((name) => [name, read[columns.indexOf(name)]!])) as Record<string, Value>;
  const changes: RowChange[] = [];
  for (const [target, { original, set }] of pending.updates) {
    if (pending.deletes.has(target)) continue;
    const named = [...set].map(([column, value]) => [columns[column]!, value] as const);
    changes.push({
      kind: 'update',
      key: byName(original, key),
      original: byName(original, named.map(([name]) => name)),
      set: Object.fromEntries(named),
    });
  }
  for (const read of pending.deletes.values()) changes.push({ kind: 'delete', key: byName(read, key), original: byName(read, columns.filter((name) => !key.includes(name))) });
  for (const cells of pending.inserts) {
    changes.push({ kind: 'insert', values: Object.fromEntries([...cells].map(([column, value]) => [columns[column]!, value])) });
  }
  return changes;
}
