/**
 * Masked columns: columns whose values AI clients never get, told by name. A read may name one only as a bare
 * output column, whose values are then masked; any other use (an expression, a function, `WHERE`, `JOIN`,
 * `ORDER BY`, a subquery) is refused. Read by tokens, not parsed: it guards against accidents, not against a
 * client set on getting round it.
 */
import type { Engine, Value } from '@agentable/shared';
import { tokensOf } from '@agentable/shared/sql';

/** What masked values are replaced with. */
export const MASKED = '•••';

/** Whether a column name is masked by one of `patterns`: whole names, case ignored, `*` any text, `?` one character. */
export function maskOf(patterns: readonly string[]): (column: string) => boolean {
  const wanted = patterns.map((each) => each.trim()).filter(Boolean);
  if (wanted.length === 0) return () => false;
  const glob = (pattern: string) =>
    pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
  const pattern = new RegExp(`^(?:${wanted.map(glob).join('|')})$`, 'i');
  return (column) => pattern.test(column);
}

interface Token {
  kind: 'name' | 'word' | 'string' | 'punct';
  /** A keyword in lower case; the name a word or a quoted name gives. */
  value: string;
}

const isName = (token: Token | undefined) =>
  token !== undefined && (token.kind === 'name' || (token.kind === 'word' && !/^\d/.test(token.value)));

/** What ends a select list. */
const LIST_ENDS = new Set([
  'from', 'where', 'group', 'order', 'having', 'limit', 'union', 'intersect', 'except', 'window', 'into', 'offset',
  'fetch', 'for',
]);
/** What begins a clause; `from` and `join` are followed by a table. */
const CLAUSES = new Set([...LIST_ENDS, 'select', 'join', 'on', 'using', 'returning', 'qualify']);

function significant(engine: Engine, sql: string): Token[] {
  return tokensOf(engine, sql).flatMap(({ kind, from, to }): Token[] => {
    const text = sql.slice(from, to);
    if (kind === 'space' || kind === 'comment' || kind === 'code-comment') return [];
    if (kind === 'name') {
      const quote = text[0]!;
      const close = quote === '[' ? ']' : quote;
      return [{ kind, value: text.slice(1, text.endsWith(close) ? -1 : undefined).replaceAll(close + close, close) }];
    }
    if (kind === 'word') return [{ kind, value: text }];
    return [{ kind: kind === 'string' ? 'string' : 'punct', value: text }];
  });
}

const keyword = (token: Token | undefined) => (token?.kind === 'word' ? token.value.toLowerCase() : undefined);

export interface MaskedUse {
  /** The masked column the read uses other than as a bare output column; none when it does not. */
  misused?: string;
  /** Whether the result column of that name is to be masked. */
  outputs: (column: string) => boolean;
}

/** How `sql` uses the columns `masked` tells, as far as its tokens show. */
export function maskedUse(engine: Engine, sql: string, masked: (column: string) => boolean): MaskedUse {
  const tokens = significant(engine, sql);
  /** Names in a bare output column of the statement's own select lists: the column, and its new name. */
  const bare = new Set<number>();
  /** New names of masked columns, in lower case, and the column each is. */
  const renamed = new Map<string, string>();

  // The statement's own select lists (not a subquery's): which of their columns are bare.
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const text = tokens[i]!.value;
    if (text === '(') depth++;
    else if (text === ')') depth--;
    if (depth !== 0 || keyword(tokens[i]) !== 'select') continue;
    let item: number[] = [];
    const items: number[][] = [item];
    let inner = 0;
    for (i++; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.value === '(') inner++;
      else if (token.value === ')') inner--;
      if (inner < 0 || (inner === 0 && LIST_ENDS.has(keyword(token) ?? ''))) break;
      if (inner === 0 && token.value === ',') items.push((item = []));
      else item.push(i);
    }
    i--;
    for (const each of items) {
      if (['distinct', 'all'].includes(keyword(tokens[each[0]!]) ?? '')) each.shift();
      const at = (k: number) => tokens[each[k]!];
      if (!isName(at(0))) continue;
      let k = 1;
      while (at(k)?.value === '.' && isName(at(k + 1))) k += 2;
      const column = each[k - 1]!;
      let alias: number | undefined;
      if (keyword(at(k)) === 'as' && k + 2 === each.length && isName(at(k + 1))) alias = each[k + 1];
      else if (k + 1 === each.length && isName(at(k))) alias = each[k];
      else if (k !== each.length) continue;
      bare.add(column);
      if (alias === undefined) continue;
      bare.add(alias);
      if (masked(tokens[column]!.value)) renamed.set(tokens[alias]!.value.toLowerCase(), tokens[column]!.value);
    }
  }

  const outputs = (column: string) => masked(column) || renamed.has(column.toLowerCase());
  // Every other name, as a clause at its level of parentheses has it.
  const levels = [{ query: true, table: false }];
  let afterAs = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const level = levels.at(-1)!;
    const word = keyword(token);
    if (token.value === '(') levels.push({ query: false, table: false });
    else if (token.value === ')') {
      if (levels.length > 1) levels.pop();
    }
    else if (word && CLAUSES.has(word)) {
      if (word === 'select') level.query = true;
      // `FROM` in `EXTRACT(YEAR FROM x)` is not followed by a table.
      level.table = level.query && (word === 'from' || word === 'join');
    } else if (word === 'as') {
      afterAs = true;
      continue;
    } else if (token.value === ',' && level.query && level.table === false && fromList(tokens, i)) {
      level.table = true;
    } else if (isName(token) && !['lateral', 'only'].includes(word ?? '')) {
      const first = i;
      let last = i;
      while (tokens[last + 1]?.value === '.' && isName(tokens[last + 2])) last += 2;
      const next = tokens[last + 1]?.value;
      const name = tokens[last]!.value;
      const named = !afterAs && !level.table && next !== '(' && next !== '.' && !bare.has(last);
      i = last;
      afterAs = false;
      if (level.table) {
        level.table = false;
        continue;
      }
      if (!named) continue;
      if (masked(name)) return { misused: name, outputs };
      const column = first === last && renamed.get(name.toLowerCase());
      if (column) return { misused: column, outputs };
      continue;
    }
    afterAs = false;
  }
  return { outputs };
}

/** Whether the comma at `at` is in a `FROM` list: `FROM` comes before it at its level, with no other clause between. */
function fromList(tokens: Token[], at: number): boolean {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const value = tokens[i]!.value;
    if (value === ')') depth++;
    else if (value === '(') {
      if (depth === 0) return false;
      depth--;
    } else if (depth === 0 && CLAUSES.has(keyword(tokens[i]) ?? '')) return keyword(tokens[i]) === 'from';
  }
  return false;
}

/** The rows with the values of masked result columns replaced. */
export function maskRows(columns: readonly string[], rows: Value[][], outputs: (column: string) => boolean): Value[][] {
  const hidden = columns.map(outputs);
  if (!hidden.includes(true)) return rows;
  return rows.map((row) => row.map((value, k) => (hidden[k] ? MASKED : value)));
}
