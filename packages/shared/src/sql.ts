/**
 * Reading SQL as far as Agentable needs to: where one statement ends and the next begins, in each Engine's
 * dialect. The app, the server and the Read-only check all go by this one reading.
 */
import type { ConfirmWrites, Engine } from './index.ts';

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

export const mysqlLike = (engine: Engine) => engine === 'mysql' || engine === 'mariadb';

/** The match of a sticky pattern at a place. */
function at(pattern: RegExp, sql: string, from: number): RegExpExecArray | null {
  pattern.lastIndex = from;
  return pattern.exec(sql);
}

const SPACE = /[ \t\n\r\f\v]+/y;
// Only PostgreSQL ends a line comment at a carriage return; the others read on to the line feed.
const PG_LINE_COMMENT = /--[^\r\n]*/y;
const LINE_COMMENT = /--[^\n]*/y;
// MySQL takes two dashes for a comment only before a space or a control character.
// eslint-disable-next-line no-control-regex
const MYSQL_LINE_COMMENT =/(?:#|--(?![^\x00-\x20]))[^\n]*/y;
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
  const lineComment = mysql ? MYSQL_LINE_COMMENT : engine === 'postgresql' ? PG_LINE_COMMENT : LINE_COMMENT;
  const space = matched('space', SPACE) ?? matched('comment', lineComment);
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

/** A quote after an odd number of backslashes. */
const ESCAPED_QUOTE = /(?<!\\)(?:\\\\)*\\(['"])/g;

/**
 * Whether where a string ends depends on the server: MySQL's and MariaDB's `NO_BACKSLASH_ESCAPES` and
 * PostgreSQL's `standard_conforming_strings` say whether a backslash escapes the quote after it.
 */
function quotesInDoubt(engine: Engine, sql: string): boolean {
  if (engine === 'sqlite') return false;
  // An `E` or dollar-quoted string is read one way, and begins with no quote.
  return tokensOf(engine, sql).some(
    ({ kind, from, to }) =>
      kind === 'string' && [...sql.slice(from, to).matchAll(ESCAPED_QUOTE)].some(([, quote]) => quote === sql[from]),
  );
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
  // A read-only session does not keep `INTO OUTFILE` from writing, so it must not pass for quoted text.
  if (mysqlLike(engine) && quotesInDoubt(engine, text) && /into/i.test(text)) return 'write';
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

/** What `CREATE` may make and be a `write`: what it makes holds nothing that runs later, and replaces nothing. */
const CREATED = /^create (?:(?:global|local|temp|temporary|unlogged|unique|fulltext|spatial|materialized) )*(?:table|index|view|schema|database|sequence|type) /;

/** Whether every action of an `ALTER TABLE` adds something. */
function onlyAdds(words: string[]): boolean {
  if (words[1] !== 'table') return false;
  let at = 2;
  while (words[at] === 'if' || words[at] === 'exists' || words[at] === 'only') at++;
  at++;
  while (words[at] === '.') at += 2;
  let depth = 0;
  const starts = [words[at]];
  for (const [index, word] of words.entries()) {
    if (word === '(') depth++;
    else if (word === ')') depth--;
    else if (word === ',' && !depth && index > at) starts.push(words[index + 1]);
  }
  return starts.every((word) => word === 'add');
}

/**
 * What running a statement that is to write may cost: `write` for one surely known to add or change rows that its
 * `WHERE` picks, or to add to the schema; `destructive` for all else, what cannot be told apart included, and so a
 * statement that only reads. A function that a `write` calls is not looked into.
 */
export function writeLevelOf(engine: Engine, sql: string): 'write' | 'destructive' {
  const { statements, directive } = scan(engine, sql, ';');
  // SQLite reads no further than a NUL.
  if (directive || statements.length !== 1 || sql.includes('\0')) return 'destructive';
  if (mysqlLike(engine) && /\/\*M?!/i.test(sql)) return 'destructive';
  const { text } = statements[0]!;
  if (tokensOf(engine, text).some((token) => token.open && !(engine === 'sqlite' && token.kind === 'comment'))) {
    return 'destructive';
  }
  if (quotesInDoubt(engine, text) || lacksWhere(engine, text)) return 'destructive';
  // A piece of a longer name is not the keyword it looks like.
  const words = codeOf(engine, text).map(({ word, part }) => (part ? '?' : word));
  const said = `${words.join(' ')} `;
  const surely =
    /^(?:insert|replace|update|delete) /.test(said) ||
    // A verb of a `WITH` follows a parenthesis; `FOR UPDATE` and the like do not.
    (words[0] === 'with' &&
      !words.includes('merge') &&
      words.some((word, at) => ['insert', 'update', 'delete'].includes(word) && ['(', ')'].includes(words[at - 1]!))) ||
    CREATED.test(said) ||
    (words[0] === 'alter' && onlyAdds(words));
  return surely ? 'write' : 'destructive';
}

/**
 * What manual mode begins no transaction before: statements about transactions themselves, and those an Engine
 * refuses, or ignores, inside one.
 */
const OUTSIDE = /^(begin|start|commit|end|rollback|abort|savepoint|release|prepare|set|use|pragma|vacuum)\b/i;
const REFUSED_IN_TRANSACTION = new RegExp(
  '^(?:alter\\s+system|(?:create|drop)\\s+(?:database|tablespace|subscription)|discard\\s+all|' +
    '(?:create\\s+(?:unique\\s+)?index|drop\\s+index|reindex|alter\\s+table)\\b[\\s\\S]*\\bconcurrently\\b|' +
    'reindex\\s+(?:database|system)\\b|alter\\s+database\\b[\\s\\S]*\\bset\\s+tablespace\\b)',
  'i',
);

/** Whether manual transaction mode begins a transaction before this statement, when none is open. */
export const beginsInManual = (statement: string) =>
  !(OUTSIDE.test(statement) || REFUSED_IN_TRANSACTION.test(statement));

/** A keyword, or one character of what is neither space nor comment; `?` for a name or quoted text. */
interface Code {
  word: string;
  /** It is in a comment that MySQL and MariaDB run, or leave out, as their version says. */
  comment: boolean;
  /** Cut out of a longer word, such as `éwhere` or `$where`: it may well be a name. */
  part?: true;
}

function codeOf(engine: Engine, sql: string, comment = false): Code[] {
  return tokensOf(engine, sql).flatMap(({ kind, from, to, open }): Code[] => {
    const written = sql.slice(from, to).toLowerCase();
    if (kind === 'space' || kind === 'comment') return [];
    if (kind === 'code-comment') {
      return codeOf(engine, written.slice(2, open ? undefined : -2).replace(/^m?!\d*/, ''), true);
    }
    if (kind === 'punct') return [{ word: written, comment }];
    // `t.where`, `@where` and `:where` are names.
    if (kind !== 'word' || /[.@:#$]/.test(sql[from - 1] ?? '')) return [{ word: '?', comment }];
    return (written.match(/[a-z_][\w$]*/g) ?? ['?']).map(
      (word): Code => ({ word, comment, ...(word !== written && { part: true as const }) }),
    );
  });
}

const EXPLAINS = ['explain', 'describe', 'desc'];
/** What a statement of MySQL's and MariaDB's own that holds others begins with. */
const COMPOUND = ['begin', 'if', 'while', 'case', 'for', 'loop', 'repeat'];

/** What `UPDATE` or `DELETE` follows in `FOR UPDATE`, `ON DELETE CASCADE`, `BEFORE UPDATE` and the like. */
const NOT_VERBS = ['for', 'on', 'before', 'after', 'of', 'or', 'instead', 'no', 'key'];

/** The text a quoted string holds, as far as it is told without running the Engine's escapes. */
function unquoted(text: string): string {
  const dollar = /^\$[^$]*\$/.exec(text)?.[0];
  if (dollar) return text.slice(dollar.length, text.endsWith(dollar) ? -dollar.length : undefined);
  const body = text.replace(/^[eE](?=')/, '');
  const quote = body[0]!;
  return body.slice(1, body.length > 1 && body.endsWith(quote) ? -1 : undefined).replaceAll(quote + quote, quote);
}

/**
 * Whether text that the Engine runs from a string is an update or delete without `WHERE`: PostgreSQL's `DO`
 * body, MySQL's and MariaDB's `PREPARE ... FROM`. Such a body is not read through, so a verb in it with no
 * `WHERE` plainly after it counts; and a string inside it is looked into too. Err toward asking.
 */
function embedsWithoutWhere(engine: Engine, sql: string, first: string, loose: boolean): boolean {
  const runs = loose || (engine === 'postgresql' && first === 'do') || (mysqlLike(engine) && first === 'prepare');
  if (!runs) return false;
  return tokensOf(engine, sql).some(
    ({ kind, from, to }) => kind === 'string' && lacksWhere(engine, unquoted(sql.slice(from, to)), true),
  );
}

/**
 * Whether running the statement would update or delete with no `WHERE` of its own: one inside parentheses,
 * such as a subquery's, narrows nothing down.
 */
export function lacksWhere(engine: Engine, sql: string, loose = false): boolean {
  const code = codeOf(engine, sql);
  const first = code.find(({ word }) => word !== '(')?.word ?? '';
  if (embedsWithoutWhere(engine, sql, first, loose)) return true;
  const explains = EXPLAINS.includes(first);
  // Only `ANALYZE` runs what is explained; MariaDB also says it without `EXPLAIN`.
  if (explains && !code.some(({ word }) => word === 'analyze' || word === 'analyse')) return false;
  const analyzes = explains || first === 'analyze';
  // A label: `lbl: BEGIN NOT ATOMIC ...`.
  const compound = mysqlLike(engine) && (COMPOUND.includes(first) || code[1]?.word === ':');
  let depth = 0;
  return code.some(({ word, comment }, at) => {
    if (word === '(') depth++;
    if (word === ')') depth--;
    if (word !== 'update' && word !== 'delete') return false;
    // The verb of a statement, and not of `FOR UPDATE`, `ON DELETE CASCADE` and the like.
    const before = code[at - 1]?.word;
    const begins =
      before === undefined ||
      ['(', ')', ';'].includes(before) ||
      (analyzes && depth === 0) ||
      // MariaDB's `SET STATEMENT ... FOR` runs what follows.
      (first === 'set' && before === 'for') ||
      // PostgreSQL's `PREPARE p AS DELETE ...`, run by a later `EXECUTE`.
      (engine === 'postgresql' && first === 'prepare' && before === 'as') ||
      // A body is not read through: any such word that is not part of another clause is taken for a verb.
      (loose && !NOT_VERBS.includes(before) && !(engine === 'postgresql' && before === 'do')) ||
      (compound && ['atomic', 'then', 'else', 'do', 'loop', 'repeat'].includes(before));
    if (!begins) return false;
    let within = 0;
    for (let i = at + 1; i < code.length; i++) {
      const next = code[i]!;
      if (next.word === '(') within++;
      else if (next.word === ')') within--;
      if (within < 0 || (!within && next.word === ';')) break;
      // `AS where` is a label, which PostgreSQL allows.
      const clause = next.word === 'where' && !next.part && code[i - 1]!.word !== 'as';
      if (!within && clause && (comment || !next.comment)) return false;
    }
    return true;
  });
}

const MODES =
  '(?: (?:work|transaction|deferred|immediate|exclusive|isolation|level|read|write|only|committed|uncommitted|' +
  'repeatable|serializable|deferrable|not deferrable|with consistent snapshot|,))*';
const BEGINS = new RegExp(`^(?:begin|start transaction)${MODES}$`);
const ENDS =
  /^(?:(?:commit|end|rollback|abort)(?: work| transaction)?(?: and no chain)?(?: no)?(?: release)?|prepare transaction \S+)$/;
/** The rest that is only about the transaction, or about where the next statements go. */
const WRITES_NOTHING =
  /^(?:(?:commit|rollback)(?: work| transaction)? and chain|rollback(?: work| transaction)? to(?: savepoint)? \S+|savepoint \S+|release(?: savepoint)? \S+|use \S+)$/;
/** What MySQL and MariaDB can roll back: before much else they commit by themselves. */
const UNDOABLE = /^(?:\( )*(?:insert|update|delete|replace|with)\b/;

/** A statement that is to be confirmed: its place among those that were given. */
export interface ToConfirm {
  index: number;
  /** An `UPDATE` or `DELETE` without `WHERE`. */
  noWhere?: true;
}

/**
 * Which of the statements, run in order, a person has to confirm: writes as Confirm writes says, and whatever
 * the setting, an update or delete without `WHERE`. What cannot be told apart is a write. `inTransaction`:
 * one is open before the first.
 */
export function toConfirm(
  engine: Engine,
  statements: string[],
  state: { confirmWrites: ConfirmWrites; manual: boolean; inTransaction: boolean },
): ToConfirm[] {
  const { confirmWrites, manual } = state;
  let inside = state.inTransaction;
  return statements.flatMap((statement, index) => {
    if (manual && !inside && beginsInManual(statement)) inside = true;
    const said = codeOf(engine, statement)
      .map(({ word }) => word)
      .join(' ');
    const begins = BEGINS.test(said) || (engine === 'sqlite' && said.startsWith('savepoint '));
    // SQLite's outermost `RELEASE` commits; which one that is is not followed.
    const ends = ENDS.test(said) || (engine === 'sqlite' && said.startsWith('release '));
    const writes = !(begins || ends || WRITES_NOTHING.test(said)) && classify(engine, statement) === 'write';
    const undoable = !mysqlLike(engine) || UNDOABLE.test(said);
    const covered = confirmWrites === 'outside-transactions' && inside && undoable;
    const noWhere = lacksWhere(engine, statement);
    const asks = noWhere || (writes && confirmWrites !== 'never' && !covered);
    // A setting commits nothing, but for the one about committing.
    const commits = writes && !undoable && (!said.startsWith('set ') || /\bautocommit\b/i.test(statement));
    if (begins) inside = true;
    else if (ends || commits) inside = false;
    return asks ? [{ index, ...(noWhere && { noWhere: true as const }) }] : [];
  });
}

/** A table or column name as the Engine reads it in a statement, whatever it is made of. */
export const quoteName = (engine: Engine, name: string) =>
  mysqlLike(engine) ? `\`${name.replaceAll('`', '``')}\`` : `"${name.replaceAll('"', '""')}"`;

/**
 * A column (quoted) as it is compared with a value read from it: as text where its type has no equality, or one
 * that does not tell values apart. The Grid's conditions and the matching of original values both go by it.
 */
export function comparedColumn(engine: Engine, column: string, type: string, value: string): string {
  // `=` of PostgreSQL's shapes compares areas, or numbers of points.
  if (engine === 'postgresql' && /^(jsonb?|xml|jsonpath|point|line|lseg|box|path|polygon|circle)(\[\])?$/i.test(type)) return `${column}::text`;
  // MySQL takes a date without a month or day from a column, and refuses it in a condition.
  const zeroDate = engine === 'mysql' && /^(date|timestamp)/i.test(type) && /^\d{4}-(00|\d\d-00)/.test(value);
  if (zeroDate || (mysqlLike(engine) && /^json$/i.test(type))) return `CAST(${column} AS CHAR)`;
  return column;
}
