import type { CellValue, Engine, ForeignKeyInfo, TableStructure, Value } from '@agentable/shared';
import { quoteName, tokensOf } from '@agentable/shared/sql';
import { isDefault, uuidText } from './gridEdits.ts';

/** A cell of the grid, by the index of its row and of its column. */
export interface Cell {
  row: number;
  col: number;
}

/** The cells from the anchor to the cursor. The cursor is the one the keys move. */
export interface Selection {
  anchor: Cell;
  cursor: Cell;
}

export interface Shape {
  rows: number;
  cols: number;
  /** How many rows a page key moves by. */
  page: number;
}

export interface Keystroke {
  key: string;
  shift?: boolean;
  ctrl?: boolean;
}

const clamp = (value: number, high: number) => Math.max(0, Math.min(high, value));

/** The selection after a key; `undefined` where the key moves nothing, so that the browser may handle it. */
export function moveSelection(selection: Selection, { key, shift, ctrl }: Keystroke, shape: Shape): Selection | undefined {
  const { rows, cols, page } = shape;
  if (!rows || !cols) return undefined;
  const { row, col } = selection.cursor;
  const last = { row: rows - 1, col: cols - 1 };
  let next: Cell;
  switch (key) {
    case 'ArrowUp':
      next = { row: clamp(row - 1, last.row), col };
      break;
    case 'ArrowDown':
      next = { row: clamp(row + 1, last.row), col };
      break;
    case 'ArrowLeft':
      next = { row, col: clamp(col - 1, last.col) };
      break;
    case 'ArrowRight':
      next = { row, col: clamp(col + 1, last.col) };
      break;
    case 'PageUp':
      next = { row: clamp(row - page, last.row), col };
      break;
    case 'PageDown':
      next = { row: clamp(row + page, last.row), col };
      break;
    case 'Home':
      next = { row: ctrl ? 0 : row, col: 0 };
      break;
    case 'End':
      next = { row: ctrl ? last.row : row, col: last.col };
      break;
    case 'Tab': {
      // Tab goes from cell to cell; at the ends it leaves the grid.
      const index = row * cols + col + (shift ? -1 : 1);
      if (index < 0 || index >= rows * cols) return undefined;
      const cell = { row: Math.floor(index / cols), col: index % cols };
      return { anchor: cell, cursor: cell };
    }
    default:
      return undefined;
  }
  return { anchor: shift ? selection.anchor : next, cursor: next };
}

export function selectedRange({ anchor, cursor }: Selection) {
  return {
    fromRow: Math.min(anchor.row, cursor.row),
    toRow: Math.max(anchor.row, cursor.row),
    fromCol: Math.min(anchor.col, cursor.col),
    toCol: Math.max(anchor.col, cursor.col),
  };
}

/** A value as it is copied: NULL and what is left to the database are nothing, binary is hex. */
export function copied(value: CellValue | undefined, uuid?: boolean): string {
  if (value === null || value === undefined || isDefault(value)) return '';
  const text = typeof value === 'string' ? value : ((uuid && uuidText(value)) || `0x${value.hex}`);
  return /[\t\n\r"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The value in text from the clipboard: quoted as `copied` quotes one, it is without its quotes; other text is as it is. */
export function pasted(text: string): string {
  const plain = text.slice(1, -1).replaceAll('""', '"');
  return copied(plain) === text ? plain : text;
}

/** The selected cells as tab-separated lines, which a spreadsheet pastes into cells. */
export function toTsv(rowAt: (index: number) => Value[] | undefined, selection: Selection, uuids: boolean[] = []): string {
  const { fromRow, toRow, fromCol, toCol } = selectedRange(selection);
  const lines: string[] = [];
  for (let row = fromRow; row <= toRow; row++) {
    const cells: string[] = [];
    for (let col = fromCol; col <= toCol; col++) cells.push(copied(rowAt(row)?.[col], uuids[col]));
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

export interface ValueView {
  kind: 'null' | 'text' | 'json' | 'binary';
  text: string;
  /** The length of binary. */
  bytes?: number;
  /** Binary of a UUID column, as a UUID. */
  uuid?: string;
}

/** What the value panel shows of a value. */
export function valueView(value: Value, uuid?: boolean): ValueView {
  if (value === null) return { kind: 'null', text: 'NULL' };
  if (typeof value !== 'string') {
    const dashed = uuid ? uuidText(value) : undefined;
    return {
      kind: 'binary',
      text: (value.hex.match(/../g) ?? []).join(' '),
      bytes: value.hex.length / 2,
      ...(dashed && { uuid: dashed }),
    };
  }
  if (/^\s*[{[]/.test(value)) {
    try {
      return { kind: 'json', text: JSON.stringify(JSON.parse(value), null, 2) };
    } catch {
      // It is text that looks like JSON.
    }
  }
  return { kind: 'text', text: value };
}

/** What a column is bound by, one line each. */
export function constraintsOf(structure: TableStructure | undefined, column: string): string[] {
  const info = structure?.columns.find(({ name }) => name === column);
  if (!structure || !info) return [];
  const lines = [info.type, info.nullable ? 'NULL allowed' : 'NOT NULL'].filter(Boolean);
  for (const key of structure.keys) {
    if (!key.columns.includes(column)) continue;
    lines.push(key.primary ? 'Primary key' : `Unique (${key.name})`);
  }
  for (const { columns, references } of structure.foreignKeys) {
    if (columns.includes(column)) {
      lines.push(`Foreign key to ${references.schema}.${references.table} (${references.columns.join(', ')})`);
    }
  }
  return lines;
}

function literal(engine: Engine, value: string | { hex: string }): string {
  if (typeof value !== 'string') {
    return engine === 'postgresql' ? `'\\x${value.hex}'::bytea` : `X'${value.hex}'`;
  }
  const quoted = `'${value.replaceAll("'", "''")}'`;
  const mysqlLike = engine === 'mysql' || engine === 'mariadb';
  // The WHERE field is one line, which drops line breaks: they are written as escapes.
  const broken = /[\n\r]/.test(value);
  if (engine === 'sqlite') {
    return broken ? `(${quoted.replace(/[\n\r]/g, (found) => `' || char(${found.charCodeAt(0)}) || '`)})` : quoted;
  }
  // MySQL reads a backslash in a string as an escape, PostgreSQL only after an `E`.
  if (!mysqlLike && !broken) return quoted;
  return (mysqlLike ? '' : 'E') + quoted.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r');
}

const PLAIN_NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;

/** The condition that finds the rows with the value a cell was read with. */
export function cellCondition(
  engine: Engine,
  { name, type = '', numeric, uuid }: { name: string; type?: string; numeric?: boolean; uuid?: boolean },
  value: Value,
): string {
  const column = quoteName(engine, name);
  if (value === null) return `${column} IS NULL`;
  if (typeof value !== 'string') {
    // MariaDB compares a BIT with `X'…'` as with text, and with `0x…` as with a number.
    const bytes = /^bit\b/i.test(type) ? `0x${value.hex}` : literal(engine, (uuid && uuidText(value)) || value);
    return `${column} = ${bytes}`;
  }
  if (engine === 'sqlite') {
    const infinite = /^-?Inf$/.test(value);
    // A value has a type of its own here. Where the column does not turn numbers and text into each other, either may show like this.
    const untyped = /^(any)?$|blob/i.test(type.trim()) || (infinite && !/char|clob|text/i.test(type));
    if (untyped && (infinite || PLAIN_NUMBER.test(value))) return `${column} IN (${value.replace('Inf', '9e999')}, ${literal(engine, value)})`;
  }
  if (numeric && PLAIN_NUMBER.test(value)) return `${column} = ${value}`;
  // As the server matches original values: types without an equality of their own are compared as text. That of PostgreSQL's shapes
  // compares areas, or numbers of points.
  let compared = column;
  if (engine === 'postgresql' && /^(jsonb?|xml|jsonpath|point|line|lseg|box|path|polygon|circle)(\[\])?$/i.test(type)) compared = `${column}::text`;
  // MySQL takes a date without a month or day from a column, and refuses it in a condition.
  const zeroDate = /^(date|timestamp)/i.test(type) && /^\d{4}-(00|\d\d-00)/.test(value);
  if (engine === 'mysql' && (zeroDate || /^json$/i.test(type))) compared = `CAST(${column} AS CHAR)`;
  return `${compared} = ${literal(engine, value)}`;
}

/** Whether rows that match `where` match `condition` because it is written there, joined by AND. In doubt they do not. */
function holds(engine: Engine, where: string, condition: string): boolean {
  if (where.trim() === condition) return true;
  // `||` is OR on MySQL and MariaDB, and joins text on the others.
  const or = engine === 'mysql' || engine === 'mariadb' ? ['OR', 'XOR', '|'] : ['OR'];
  const parts: string[] = [];
  let depth = 0;
  /** How many BETWEENs wait for the AND that is theirs. */
  let between = 0;
  let from = 0;
  /** Where the brackets last closed. */
  let closed = 0;
  for (const token of tokensOf(engine, where)) {
    const text = where.slice(token.from, token.to).toUpperCase();
    if (text === '(' || text === '[') depth++;
    else if (text === ')' || text === ']') {
      if (--depth < 0) return false;
      if (depth === 0) closed ||= token.to;
    } else if (token.kind === 'code-comment') return false;
    else if (depth > 0) continue;
    // The ANDs of a CASE are its own, and where it ends is not told from its words alone.
    else if (or.includes(text) || text === 'CASE') return false;
    else if (text === 'BETWEEN') between++;
    else if (text === 'AND' && between) between--;
    else if (text === 'AND') {
      parts.push(where.slice(from, token.from));
      from = token.to;
    }
  }
  if (parts.length) return [...parts, where.slice(from)].some((part) => holds(engine, part, condition));
  // All of it in one pair of brackets.
  const inner = where.trim();
  return inner.startsWith('(') && closed === where.trimEnd().length && holds(engine, inner.slice(1, -1), condition);
}

/** The text of the WHERE field narrowed by one more condition. */
export function addToFilter(engine: Engine, where: string, condition: string): string {
  const there = where.trim();
  if (!there) return condition;
  if (holds(engine, there, condition)) return there;
  // Also inside a string: the extra brackets do no harm.
  return `${/\bx?or\b|\|\|/i.test(there) ? `(${there})` : there} AND ${condition}`;
}

/**
 * The WHERE that shows the row a foreign key points at, from a row of this table; `undefined` where it points at
 * nothing: a NULL, or a column that is not in the grid.
 */
export function followWhere(
  engine: Engine,
  key: Pick<ForeignKeyInfo, 'columns' | 'references'>,
  names: string[],
  row: Value[],
): string | undefined {
  const parts: string[] = [];
  for (const [at, column] of key.columns.entries()) {
    const index = names.indexOf(column);
    const value = index < 0 ? undefined : row[index];
    if (value === undefined || value === null) return undefined;
    parts.push(`${quoteName(engine, key.references.columns[at]!)} = ${literal(engine, value)}`);
  }
  return parts.join(' AND ');
}

const UUID_LITERAL = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * A WHERE with the UUIDs written against UUID columns turned into bytes: `id = '…'` becomes `id = X'…'`, which is
 * what a `BINARY(16)` compares with. Only `=`, `<>`, `!=` and `<=>` straight after the column are read.
 */
// ponytail: a regex, not a SQL parser; `IN ('…')` and UUIDs on the left are left as typed.
export function uuidFilter(where: string, columns: string[]): string {
  let out = where;
  for (const name of columns) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const column = `(?:\`${escaped}\`|"${escaped}"|\\b${escaped}\\b)`;
    out = out.replace(new RegExp(`(${column}\\s*(?:<=>|<>|!=|=)\\s*)'(${UUID_LITERAL})'`, 'gi'), (_, head: string, id: string) => `${head}X'${id.replaceAll('-', '')}'`);
  }
  return out;
}
