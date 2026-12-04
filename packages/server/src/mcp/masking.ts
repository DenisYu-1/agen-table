/**
 * Masked columns: columns whose values AI clients never get, told by name. A read may name one only as a bare
 * output column, whose values are then masked; any other use (an expression, a function, `WHERE`, `JOIN`,
 * `ORDER BY`, a subquery) is refused. A write may name one only as what it assigns to. A whole row (PostgreSQL's
 * `row_to_json(u)`, `u.*` in a function) is told, for the caller to refuse when its table has masked columns.
 * Read by tokens, not parsed: it guards against accidents, not against a client set on getting round it.
 */
import type { Engine, Value } from '@agentable/shared';
import { tokensOf, unquotedName } from '@agentable/shared/sql';

/** What masked values are replaced with. */
export const MASKED = '•••';

/** Whether a column, by its name, is masked. */
export type Masked = (column: string) => boolean;

/** No column is masked. */
export const NOTHING_MASKED: Masked = () => false;

/** Whether a column name is masked by one of `patterns`: whole names, case ignored, `*` any text, `?` one character. */
export function maskOf(patterns: readonly string[]): Masked {
  const wanted = patterns.map((each) => each.trim()).filter(Boolean);
  if (wanted.length === 0) return NOTHING_MASKED;
  const glob = (pattern: string) =>
    pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
  const pattern = new RegExp(`^(?:${wanted.map(glob).join('|')})$`, 'i');
  return (column) => pattern.test(column);
}

/** A token that counts: no space, no comment; a quoted name without its quotes. */
interface Piece {
  kind: 'name' | 'word' | 'string' | 'punct';
  /** A keyword in lower case; the name a word or a quoted name gives. */
  value: string;
}

const isName = (piece: Piece | undefined) =>
  piece !== undefined && (piece.kind === 'name' || (piece.kind === 'word' && !/^\d/.test(piece.value)));

/** What ends a select list. */
const LIST_ENDS = new Set([
  'from', 'where', 'group', 'order', 'having', 'limit', 'union', 'intersect', 'except', 'window', 'into', 'offset',
  'fetch', 'for',
]);
/** What begins a clause; `from`, `join`, `into` and `update` are followed by a table. */
const CLAUSES = new Set([...LIST_ENDS, 'select', 'join', 'on', 'using', 'returning', 'qualify', 'update', 'set']);
const TABLE_CLAUSES = new Set(['from', 'join', 'into', 'update']);
/** Words after a table that are not its alias. */
const NOT_ALIASES = new Set([
  ...CLAUSES, 'left', 'right', 'inner', 'outer', 'cross', 'natural', 'full', 'straight_join', 'values', 'default',
  'tablesample', 'use', 'force', 'ignore', 'partition', 'indexed', 'not', 'as', 'with', 'overriding',
]);

function significant(engine: Engine, sql: string): Piece[] {
  return tokensOf(engine, sql).flatMap(({ kind, from, to }): Piece[] => {
    const text = sql.slice(from, to);
    if (kind === 'space' || kind === 'comment' || kind === 'code-comment') return [];
    if (kind === 'name') return [{ kind, value: unquotedName(text) }];
    if (kind === 'word') return [{ kind, value: text }];
    return [{ kind: kind === 'string' ? 'string' : 'punct', value: text }];
  });
}

const keyword = (piece: Piece | undefined) => (piece?.kind === 'word' ? piece.value.toLowerCase() : undefined);

/** A whole row a statement uses: of a table (its name, schema first when written), or of a subquery when none. */
export interface WholeRow {
  /** How the statement names it: the alias, else the table. */
  alias: string;
  table?: string[];
}

export interface MaskedUse {
  /** The masked column the read uses other than as a bare output column; none when it does not. */
  misused?: string;
  /** Whether the result column of that name is to be masked. */
  outputs: Masked;
  /** The whole rows it uses other than as `t.*` or `*` of its own select list. */
  rows: WholeRow[];
}

/** How the read `sql` uses the columns `masked` tells, as far as its tokens show. */
export function maskedUse(engine: Engine, sql: string, masked: Masked): MaskedUse {
  const pieces = significant(engine, sql);
  /** Names in a bare output column of the statement's own select lists: the column, and its new name. */
  const bare = new Set<number>();
  /** `*` of a bare `t.*` there. */
  const bareStars = new Set<number>();
  /** New names of masked columns, in lower case, and the column each is. */
  const renamed = new Map<string, string>();

  // The statement's own select lists (not a subquery's): which of their columns are bare.
  let depth = 0;
  for (let i = 0; i < pieces.length; i++) {
    const text = pieces[i]!.value;
    if (text === '(') depth++;
    else if (text === ')') depth--;
    if (depth !== 0 || keyword(pieces[i]) !== 'select') continue;
    let item: number[] = [];
    const items: number[][] = [item];
    let inner = 0;
    for (i++; i < pieces.length; i++) {
      const piece = pieces[i]!;
      if (piece.value === '(') inner++;
      else if (piece.value === ')') inner--;
      if (inner < 0 || (inner === 0 && LIST_ENDS.has(keyword(piece) ?? ''))) break;
      if (inner === 0 && piece.value === ',') items.push((item = []));
      else item.push(i);
    }
    i--;
    for (const each of items) {
      if (['distinct', 'all'].includes(keyword(pieces[each[0]!]) ?? '')) each.shift();
      const at = (k: number) => pieces[each[k]!];
      if (!isName(at(0))) continue;
      let k = 1;
      while (at(k)?.value === '.' && isName(at(k + 1))) k += 2;
      if (at(k)?.value === '.' && at(k + 1)?.value === '*' && k + 2 === each.length) bareStars.add(each[k + 1]!);
      const column = each[k - 1]!;
      let alias: number | undefined;
      if (keyword(at(k)) === 'as' && k + 2 === each.length && isName(at(k + 1))) alias = each[k + 1];
      else if (k + 1 === each.length && isName(at(k))) alias = each[k];
      else if (k !== each.length) continue;
      bare.add(column);
      if (alias === undefined) continue;
      bare.add(alias);
      if (masked(pieces[column]!.value)) renamed.set(pieces[alias]!.value.toLowerCase(), pieces[column]!.value);
    }
  }

  const outputs = (column: string) => masked(column) || renamed.has(column.toLowerCase());
  const { misused, rows } = scan(pieces, masked, { allowed: bare, renamed, bareStars, write: false });
  return { ...(misused !== undefined && { misused }), outputs, rows };
}

export interface MaskedWrite {
  /** The masked column the write uses other than as what it assigns to; none when it does not. */
  misused?: string;
  /** The whole rows it uses, `*` and `t.*` of a select list or `RETURNING` among them. */
  rows: WholeRow[];
}

/**
 * How a statement that may write uses the columns `masked` tells: only what `SET` assigns to and the column list
 * of `INSERT` may name one, so no value of one is copied, compared or answered.
 */
export function maskedWrite(engine: Engine, sql: string, masked: Masked): MaskedWrite {
  const pieces = significant(engine, sql);
  const { misused, rows } = scan(pieces, masked, {
    allowed: targetsOf(pieces),
    renamed: new Map(),
    bareStars: new Set(),
    write: true,
  });
  return { ...(misused !== undefined && { misused }), rows };
}

/** The last name of the name (`a.b.c`) that begins at `at`. */
function lastOfName(pieces: Piece[], at: number): number {
  let last = at;
  while (pieces[last + 1]?.value === '.' && isName(pieces[last + 2])) last += 2;
  return last;
}

/** What a write assigns to: the columns of `SET a = ...`, `SET (a, b) = ...` and of `INSERT INTO t (a, b)`. */
function targetsOf(pieces: Piece[]): Set<number> {
  const targets = new Set<number>();
  /** The names in the parentheses that open at `at`, when they are names only. */
  const list = (at: number) => {
    if (['select', 'with', 'values'].includes(keyword(pieces[at + 1]) ?? '')) return at;
    let i = at + 1;
    for (; i < pieces.length && pieces[i]!.value !== ')'; i++) {
      if (isName(pieces[i])) targets.add((i = lastOfName(pieces, i)));
      else if (pieces[i]!.value !== ',') return i;
    }
    return i;
  };
  for (let i = 0; i < pieces.length; i++) {
    const word = keyword(pieces[i]);
    if (word === 'insert' && pieces[i + 1]?.value === '(') list(i + 1);
    if (word === 'into' && isName(pieces[i + 1])) {
      let at = lastOfName(pieces, i + 1) + 1;
      if (keyword(pieces[at]) === 'as') at += 2;
      if (pieces[at]?.value === '(') list(at);
    }
    // `SET`, and MySQL's `ON DUPLICATE KEY UPDATE`: items at this depth up to the end of the clause.
    if (word !== 'set' && !(word === 'update' && keyword(pieces[i - 1]) === 'key')) continue;
    let depth = 0;
    let start = true;
    for (let j = i + 1; j < pieces.length; j++) {
      const piece = pieces[j]!;
      if (start && depth === 0) {
        start = false;
        if (piece.value === '(') {
          j = list(j);
          continue;
        }
        if (isName(piece)) {
          const last = lastOfName(pieces, j);
          if (pieces[last + 1]?.value === '=') targets.add(last);
          j = last;
          continue;
        }
      }
      if (piece.value === '(') depth++;
      else if (piece.value === ')' && --depth < 0) break;
      else if (depth === 0 && piece.value === ',') start = true;
      else if (depth === 0 && (piece.value === ';' || CLAUSES.has(keyword(piece) ?? ''))) break;
    }
  }
  return targets;
}

interface Source extends WholeRow {
  /** Its depth of parentheses. */
  depth: number;
  /** Named by `FROM` or `JOIN`, not as the table a write goes to. */
  read: boolean;
}

/**
 * Every name the statement uses, as a clause at its level of parentheses has it: the first masked one that is not
 * `allowed` (nor a table, a function or a new name) is misused. Names and `t.*` of tables and aliases are whole rows.
 */
function scan(
  pieces: Piece[],
  masked: Masked,
  { allowed, renamed, bareStars, write }: {
    allowed: Set<number>;
    renamed: Map<string, string>;
    bareStars: Set<number>;
    write: boolean;
  },
): { misused?: string; rows: WholeRow[] } {
  type Level = { query: boolean; table: boolean; read: boolean; derived: boolean; list?: 'select' | 'returning' };
  const levels: Level[] = [{ query: true, table: false, read: false, derived: false }];
  const sources: Source[] = [];
  /** Names used as whole rows, in lower case; `*`, at a depth, of every table read there. */
  const used: (string | { star: number })[] = [];
  /** Names of `WITH` queries. */
  const queries = new Set<string>();
  let misused: string | undefined;
  let afterAs = false;
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!;
    const level = levels.at(-1)!;
    const word = keyword(piece);
    if (piece.value === '(') {
      // A subquery in `FROM`: its alias is a whole row with no table.
      if (level.table) level.derived = true;
      levels.push({ query: false, table: false, read: false, derived: false });
    } else if (piece.value === ')') {
      if (levels.length > 1) levels.pop();
    } else if (word && CLAUSES.has(word)) {
      if (word === 'select') level.query = true;
      // `FROM` in `EXTRACT(YEAR FROM x)` is not followed by a table.
      // Not `FOR UPDATE`, nor MySQL's `ON DUPLICATE KEY UPDATE`.
      const after = keyword(pieces[i - 1]);
      level.table = level.query && TABLE_CLAUSES.has(word) && !(word === 'update' && (after === 'for' || after === 'key'));
      level.read = word === 'from' || word === 'join';
      level.list = word === 'select' || word === 'returning' ? word : undefined;
    } else if (word === 'as') {
      afterAs = true;
      continue;
    } else if (piece.value === ',' && level.query && level.table === false && fromList(pieces, i)) {
      level.table = true;
      level.read = true;
    } else if (piece.value === '*' && write && level.list) {
      const before = pieces[i - 1];
      if (before?.value === ',' || ['select', 'distinct', 'all', 'returning'].includes(keyword(before) ?? '')) {
        used.push({ star: level.list === 'returning' ? -1 : levels.length });
      }
    } else if (isName(piece) && !['lateral', 'only'].includes(word ?? '')) {
      const first = i;
      const last = lastOfName(pieces, i);
      const next = pieces[last + 1]?.value;
      const name = pieces[last]!.value;
      i = last;
      const wasAs = afterAs;
      afterAs = false;
      if (level.table) {
        level.table = false;
        if (next === '(') continue;
        let alias = name;
        let at = last + 1;
        if (keyword(pieces[at]) === 'as') at++;
        if (isName(pieces[at]) && !NOT_ALIASES.has(keyword(pieces[at]) ?? '')) {
          alias = pieces[at]!.value;
          i = at;
        }
        const table = level.derived ? undefined : pieces.slice(first, last + 1).filter((_, k) => k % 2 === 0);
        sources.push({ alias, ...(table && { table: table.map(({ value }) => value) }), depth: levels.length, read: level.read });
        level.derived = false;
        continue;
      }
      if (wasAs) continue;
      if (next === '.' && pieces[last + 2]?.value === '*' && (write || !bareStars.has(last + 2))) {
        used.push(name.toLowerCase());
      }
      if (first === last && next !== '(' && next !== '.') {
        // `WITH t AS (...)` names a query.
        if (keyword(pieces[last + 1]) === 'as' && ['(', 'materialized', 'not'].includes(keyword(pieces[last + 2]) ?? pieces[last + 2]?.value ?? '')) {
          queries.add(name.toLowerCase());
          continue;
        }
        used.push(name.toLowerCase());
      }
      if (misused !== undefined || next === '(' || next === '.' || allowed.has(last)) continue;
      if (masked(name)) misused = name;
      else if (first === last && renamed.has(name.toLowerCase())) misused = renamed.get(name.toLowerCase());
      continue;
    }
    afterAs = false;
  }

  const rows: WholeRow[] = [];
  const add = ({ alias, table }: Source) => {
    const query = table?.length === 1 && queries.has(table[0]!.toLowerCase());
    const row = { alias, ...(table && !query && { table }) };
    if (!rows.some((each) => JSON.stringify(each) === JSON.stringify(row))) rows.push(row);
  };
  for (const use of used) {
    if (typeof use === 'string') {
      const source = sources.find(({ alias, table }) => alias.toLowerCase() === use || table?.at(-1)?.toLowerCase() === use);
      if (source) add(source);
    } else {
      // `RETURNING *`: the table written to; `SELECT *`: every table read at its depth.
      for (const source of sources) {
        if (use.star === -1 ? source.depth === 1 : source.depth === use.star && source.read) add(source);
      }
    }
  }
  return { ...(misused !== undefined && { misused }), rows };
}

/** Whether the comma at `at` is in a `FROM` list: `FROM` comes before it at its level, with no other clause between. */
function fromList(pieces: Piece[], at: number): boolean {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const value = pieces[i]!.value;
    if (value === ')') depth++;
    else if (value === '(') {
      if (depth === 0) return false;
      depth--;
    } else if (depth === 0 && CLAUSES.has(keyword(pieces[i]) ?? '')) return keyword(pieces[i]) === 'from';
  }
  return false;
}

/** The rows with the values of masked result columns replaced. */
export function maskRows(columns: readonly string[], rows: Value[][], outputs: Masked): Value[][] {
  const hidden = columns.map(outputs);
  if (!hidden.includes(true)) return rows;
  return rows.map((row) => row.map((value, k) => (hidden[k] ? MASKED : value)));
}
