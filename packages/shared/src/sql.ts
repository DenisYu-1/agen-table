/**
 * Reading SQL as far as Agentable needs to: where one statement ends and the next begins, in each Engine's
 * dialect. The app, the server and the Read-only check all go by this one reading.
 */
import type { Engine } from './index.ts';

export interface Token {
  /**
   * `code-comment` is a comment that MySQL and MariaDB run. `string` is any quoted text but a `name`, which
   * is quoted as a name. `word` is a keyword, a name or a number. `punct` is one character of the rest.
   */
  kind: 'space' | 'comment' | 'code-comment' | 'string' | 'name' | 'word' | 'punct';
  from: number;
  to: number;
  /** It is not closed: the text ends inside it. */
  open?: true;
}

export interface Statement {
  /** Where its text is in what was split: without the comments before and after it, and its delimiter. */
  from: number;
  to: number;
  /** Past its delimiter; `to` for one that has none. */
  end: number;
  text: string;
  /** What ended statements where this one is: `;`, or what `DELIMITER` set. */
  delimiter: string;
}

const mysqlLike = (engine: Engine) => engine === 'mysql' || engine === 'mariadb';

/** The match of a sticky pattern at a place. */
function at(pattern: RegExp, sql: string, from: number): RegExpExecArray | null {
  pattern.lastIndex = from;
  return pattern.exec(sql);
}

const SPACE = /[ \t\n\r\f\v]+/y;
const LINE_COMMENT = /--[^\r\n]*/y;
// MySQL takes two dashes for a comment only before a space or a control character.
// eslint-disable-next-line no-control-regex
const MYSQL_LINE_COMMENT =/(?:#|--(?![^\x00-\x20]))[^\r\n]*/y;
const WORD = /[\w$\u0080-￿]+/y;
// PostgreSQL ends a number before a `$`, and a name does not begin with one.
const PG_WORD = /\d[\w\u0080-￿]*|[A-Za-z_\u0080-￿][\w$\u0080-￿]*/y;
const PG_DOLLAR = /\$(?:[A-Za-z_\u0080-￿][\w\u0080-￿]*)?\$/y;
const BLOCK_MARK = /\/\*|\*\//g;

/** Past the quote that closes the text opened at `from`; none if it is not closed. */
function closing(sql: string, from: number, close: string, escapes: boolean): number | undefined {
  for (let i = from + 1; i < sql.length; i++) {
    if (escapes && sql[i] === '\\') i++;
    else if (sql[i] === close) {
      // A doubled quote is a quote; a bracket is not doubled.
      if (close === ']' || sql[i + 1] !== close) return i + 1;
      i++;
    }
  }
  return undefined;
}

/** Past the end of the block comment at `from`; none if it is not closed. PostgreSQL's nest. */
function blockEnd(sql: string, from: number, nests: boolean): number | undefined {
  if (!nests) {
    const found = sql.indexOf('*/', from + 2);
    return found < 0 ? undefined : found + 2;
  }
  let depth = 0;
  BLOCK_MARK.lastIndex = from;
  for (let mark; (mark = BLOCK_MARK.exec(sql)); ) {
    depth += mark[0] === '/*' ? 1 : -1;
    if (!depth) return BLOCK_MARK.lastIndex;
  }
  return undefined;
}

/** The one token that begins at `from`. */
function tokenAt(engine: Engine, sql: string, from: number): Token {
  const mysql = mysqlLike(engine);
  const token = (kind: Token['kind'], to: number | undefined): Token =>
    to === undefined ? { kind, from, to: sql.length, open: true } : { kind, from, to };
  const matched = (kind: Token['kind'], pattern: RegExp) => {
    const found = at(pattern, sql, from);
    return found && token(kind, from + found[0].length);
  };
  const space = matched('space', SPACE) ?? matched('comment', mysql ? MYSQL_LINE_COMMENT : LINE_COMMENT);
  if (space) return space;

  const first = sql[from]!;
  if (sql.startsWith('/*', from)) {
    const end = blockEnd(sql, from, engine === 'postgresql');
    const runs = mysql && (sql[from + 2] === '!' || sql.slice(from + 2, from + 4).toUpperCase() === 'M!');
    // SQLite takes a comment that is not closed for one that ends with the text.
    if (end === undefined && engine === 'sqlite') return { kind: 'comment', from, to: sql.length };
    return token(runs ? 'code-comment' : 'comment', end);
  }
  if (first === "'") return token('string', closing(sql, from, first, mysql));
  // A string to MySQL unless its `sql_mode` says otherwise, a name to the others.
  if (first === '"') return token(mysql ? 'string' : 'name', closing(sql, from, first, mysql));
  if (first === '`' && engine !== 'postgresql') return token('name', closing(sql, from, first, false));
  if (first === '[' && engine === 'sqlite') return token('name', closing(sql, from, ']', false));
  if (engine === 'postgresql') {
    if ((first === 'e' || first === 'E') && sql[from + 1] === "'") {
      return token('string', closing(sql, from + 1, "'", true));
    }
    const dollar = at(PG_DOLLAR, sql, from)?.[0];
    if (dollar) {
      const end = sql.indexOf(dollar, from + dollar.length);
      return token('string', end < 0 ? undefined : end + dollar.length);
    }
  }
  return matched('word', engine === 'postgresql' ? PG_WORD : WORD) ?? token('punct', from + 1);
}

const DELIMITER = /delimiter[ \t]+(\S+)[^\n]*/iy;

/**
 * Whether the statement so far is one whose body has semicolons of its own: SQLite's triggers, and
 * PostgreSQL's `BEGIN ATOMIC` functions. Such a body ends with `END` after a semicolon.
 */
function inBody(engine: Engine, words: string[]): boolean {
  if (engine === 'sqlite') {
    if (!/^create (temp |temporary )?trigger /.test(words.slice(0, 3).join(' ') + ' ')) return false;
  } else if (engine === 'postgresql') {
    if (!/^create (or replace )?(function|procedure) /.test(words.slice(0, 4).join(' ') + ' ')) return false;
    if (!words.some((word, i) => word === 'begin' && words[i + 1] === 'atomic')) return false;
  } else return false;
  const last = words.at(-1);
  const before = words.at(-2);
  return !(last === 'end' && (before === ';' || before === 'atomic'));
}

/** Splits, and says what `DELIMITER` did on the way. */
function scan(engine: Engine, sql: string, delimiter: string) {
  const statements: Statement[] = [];
  let directive = false;
  /** Of the statement being read, all but space and comments: in lower case, quoted text left out. */
  let words: string[] = [];
  let from = 0;
  let to = 0;
  let parentheses = 0;
  const finish = (end: number) => {
    if (words.length) statements.push({ from, to, end, text: sql.slice(from, to), delimiter });
    words = [];
    parentheses = 0;
  };

  for (let i = 0; i < sql.length; ) {
    // Where a statement would begin: a command of the client's own, which no server is sent.
    if (mysqlLike(engine) && !words.length) {
      const said = at(DELIMITER, sql, i);
      if (said) {
        delimiter = said[1]!;
        directive = true;
        i += said[0].length;
        continue;
      }
    }
    if (sql.startsWith(delimiter, i) && !(delimiter === ';' && (parentheses > 0 || inBody(engine, words)))) {
      finish(i + delimiter.length);
      i += delimiter.length;
      continue;
    }
    const token = tokenAt(engine, sql, i);
    let end = token.to;
    if (token.kind === 'word') {
      // `END$$`: the delimiter may be written against a word.
      const within = sql.slice(i, end).indexOf(delimiter);
      if (within > 0) end = i + within;
    }
    if (token.kind !== 'space' && token.kind !== 'comment') {
      if (!words.length) from = i;
      to = end;
      const text = token.kind === 'word' || token.kind === 'punct' ? sql.slice(i, end).toLowerCase() : '?';
      words.push(text);
      if (engine === 'postgresql' && text === '(') parentheses++;
      if (engine === 'postgresql' && text === ')') parentheses--;
    } else if (token.open) {
      // A comment that is never closed: the Engine is left to refuse it.
      if (!words.length) from = i;
      to = end;
      words.push('?');
    }
    i = end;
  }
  // One that has no delimiter ends where its text does.
  finish(to);
  return { statements, delimiter, directive };
}

/** The statements of a text, in order. `delimiter` is what ends them where the text begins. */
export function splitStatements(engine: Engine, sql: string, delimiter = ';'): Statement[] {
  return scan(engine, sql, delimiter).statements;
}

/** What ends statements at the end of this text. */
export function delimiterAt(engine: Engine, sql: string): string {
  return scan(engine, sql, ';').delimiter;
}

/**
 * The statement meant by a cursor: the one it is in or at the end of, else one that ends before it on its
 * line, else the next one, else the last.
 */
export function statementAt(engine: Engine, sql: string, position: number): Statement | undefined {
  const statements = splitStatements(engine, sql);
  const before = statements.findLast(({ from }) => from <= position);
  if (before && (position <= before.end || !sql.slice(before.end, position).includes('\n'))) return before;
  return statements.find(({ from }) => from > position) ?? before;
}

/** All the tokens of a statement, space and comments among them. */
export function tokensOf(engine: Engine, sql: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < sql.length; i = tokens.at(-1)!.to) tokens.push(tokenAt(engine, sql, i));
  return tokens;
}

const READ = ['select', 'show', 'explain', 'describe', 'desc', 'with', 'values', 'table'];
/** These may carry another statement inside. */
const CARRIES = ['explain', 'describe', 'desc', 'with'];
// `EXPLAIN ANALYZE` runs what it explains.
const WRITES = ['insert', 'update', 'delete', 'merge', 'create', 'execute', 'refresh', 'declare'];

/**
 * `read` for a single statement known to read; what cannot be told apart is a `write`. It is not the whole
 * truth: a function that is read from may write, which only the Engine's session stops.
 */
export function classify(engine: Engine, sql: string): 'read' | 'write' {
  const { statements, directive } = scan(engine, sql, ';');
  // The server would be sent the `DELIMITER` line too.
  if (directive || statements.length !== 1) return 'write';
  // MySQL and MariaDB run what these comments hold. Looked for everywhere: how the server reads quotes can be set.
  if (mysqlLike(engine) && /\/\*M?!/i.test(sql)) return 'write';
  const { text } = statements[0]!;
  const tokens = tokensOf(engine, text);
  if (tokens.some((token) => token.open && !(engine === 'sqlite' && token.kind === 'comment'))) return 'write';
  // Quoted text is neither a keyword nor a semicolon. A word is looked into for keywords the server may find
  // there: it takes `1.0into` for a number and `INTO`.
  const code = tokens.flatMap(({ kind, from, to }) => {
    if (kind === 'space' || kind === 'comment') return [];
    const written = text.slice(from, to).toLowerCase();
    if (kind === 'word') return written.match(/[a-z_][\w$]*/g) ?? ['?'];
    return kind === 'punct' ? [written] : ['?'];
  });
  const first = code.find((word) => word !== '(');
  if (!first || !READ.includes(first) || code.includes(';')) return 'write';
  // `SELECT ... INTO` makes a table, or a file on the server.
  if (code.includes('into')) return 'write';
  return CARRIES.includes(first) && code.some((word) => WRITES.includes(word)) ? 'write' : 'read';
}
