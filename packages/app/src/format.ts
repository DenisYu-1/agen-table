/** Formatting SQL on request: statement by statement, and only where it surely still means the same. */
import type { Engine } from '@agentable/shared';
import { splitStatements, tokensOf, type Token } from '@agentable/shared/sql';
import { formatDialect, mariadb, mysql, postgresql, sqlite, type DialectOptions } from 'sql-formatter';

const DIALECTS: Record<Engine, DialectOptions> = { mysql, mariadb, postgresql, sqlite };

/** MySQL takes these for its own functions only with the parenthesis right after the name. */
const MYSQL_ADJACENT = new Set(
  (
    'adddate bit_and bit_or bit_xor cast count curdate curtime date_add date_sub extract group_concat max mid min ' +
    'now position session_user std stddev stddev_pop stddev_samp subdate substr substring sum sysdate system_user ' +
    'trim var_pop var_samp variance'
  ).split(' '),
);

const SEPARATORS = ['(', ')', ',', ';'];
const OPERATOR = /^[=<>!+\-*/%|&^~]$/;

/** One token of a statement that is not space, with the space before it. */
interface Piece {
  kind: Token['kind'];
  text: string;
  before: string;
}

function piecesOf(engine: Engine, sql: string): Piece[] {
  const pieces: Piece[] = [];
  let before = '';
  for (const { kind, from, to, open } of tokensOf(engine, sql)) {
    const text = sql.slice(from, to);
    if (kind === 'space') {
      before = text;
      continue;
    }
    // A comment's lines may be indented anew. What is not closed compares as nothing does.
    const kept = kind === 'comment' ? text.replace(/\n[ \t]*/g, '\n').trimEnd() : text;
    pieces.push({ kind, text: open ? `${kept}\0` : kept, before });
    before = '';
  }
  return pieces;
}

/** Whether space may come or go between two tokens without changing what they say. */
function spaceIsFree(engine: Engine, left: Piece, right: Piece): boolean {
  const mysqlLike = engine === 'mysql' || engine === 'mariadb';
  if (mysqlLike && right.text === '(' && MYSQL_ADJACENT.has(left.text.toLowerCase())) return false;
  if (SEPARATORS.includes(left.text) || SEPARATORS.includes(right.text)) return true;
  if ((left.kind === 'name' && right.kind === 'word') || (left.kind === 'word' && right.kind === 'name')) return true;
  // A character set before its string.
  if (mysqlLike && left.text.startsWith('_') && right.kind === 'string') return true;
  // `1e-5` is one number.
  if (/^\d[\d_]*e$/i.test(left.text)) return false;
  // `:` for MySQL's `:=`, `@` for PostgreSQL's absolute value.
  const operator = ({ text }: Piece) =>
    OPERATOR.test(text) || (mysqlLike && text === ':') || (engine === 'postgresql' && text === '@');
  const value = ({ kind }: Piece) => kind === 'word' || kind === 'name' || kind === 'string';
  if ((operator(left) && value(right)) || (value(left) && operator(right))) return true;
  // A comparison before a sign or a parameter: `a=-1`, `a=?`.
  const after = engine === 'postgresql' ? /^[-+$]$/ : /^[-+$?@:]$/;
  return /^[=<>]$/.test(left.text) && after.test(right.text);
}

/** Whether `formatted` says to the Engine what `sql` did: the same tokens, joined and apart as they were. */
function saysTheSame(engine: Engine, sql: string, formatted: string): boolean {
  const was = piecesOf(engine, sql);
  const is = piecesOf(engine, formatted);
  return (
    was.length === is.length &&
    was.every((piece, i) => {
      const now = is[i]!;
      if (piece.text !== now.text || piece.text.endsWith('\0')) return false;
      if (!i) return true;
      // PostgreSQL joins two strings only across a line break.
      if (piece.kind === 'string' && was[i - 1]!.kind === 'string') {
        if (piece.before.includes('\n') !== now.before.includes('\n')) return false;
      }
      return !piece.before === !now.before || spaceIsFree(engine, was[i - 1]!, piece);
    })
  );
}

/** One statement formatted, or as it is if it cannot be. */
function formatStatement(engine: Engine, sql: string): string {
  // A body with statements of its own is more than the formatter knows.
  if (tokensOf(engine, sql).some(({ kind, from }) => kind === 'punct' && sql[from] === ';')) return sql;
  let formatted;
  try {
    formatted = formatDialect(sql, { dialect: DIALECTS[engine] });
  } catch {
    return sql;
  }
  return saysTheSame(engine, sql, formatted) ? formatted : sql;
}

/**
 * What to change in `text` to format it: with a selection from `from` to `to`, the statements it touches, and
 * without one every statement. What is between the statements stays as it is.
 */
export function formatChanges(engine: Engine, text: string, from: number, to: number) {
  return splitStatements(engine, text)
    .filter((statement) => from === to || (statement.from < to && statement.end > from))
    .map((statement) => ({ from: statement.from, to: statement.to, insert: formatStatement(engine, statement.text) }))
    .filter(({ insert, from, to }) => insert !== text.slice(from, to));
}
