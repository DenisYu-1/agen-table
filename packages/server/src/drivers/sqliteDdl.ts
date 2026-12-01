/** What SQLite says only in the text a table or trigger was created with. */
import type { CheckInfo } from '@agentable/shared';

/** Comments, quoted text and names, words, and every other character on its own. */
const TOKEN =
  /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[\w$\u0080-￿]+|\S/g;

/** The statement's tokens with where they start, comments left out. */
const tokensOf = (sql: string) =>
  [...sql.matchAll(TOKEN)].flatMap((match) =>
    match[1] ? [] : [{ token: match[0], word: match[0].toUpperCase(), at: match.index }],
  );

/** A name as it is meant, without the quotes it may be written in. */
function unquoted(name: string) {
  const close = { '"': '"', "'": "'", '`': '`', '[': ']' }[name[0]!];
  return close ? name.slice(1, -1).replaceAll(close + close, close) : name;
}

/** The checks of a `CREATE TABLE` statement. SQLite names none itself: an unnamed one is numbered. */
export function checksIn(sql: string): CheckInfo[] {
  const tokens = tokensOf(sql);
  const checks: CheckInfo[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.word !== 'CHECK' || tokens[i + 1]?.token !== '(') continue;
    let end = i + 1;
    for (let depth = 0; end < tokens.length; end++) {
      if (tokens[end]!.token === '(') depth++;
      else if (tokens[end]!.token === ')' && --depth === 0) break;
    }
    const named = tokens[i - 2]?.word === 'CONSTRAINT';
    checks.push({
      name: named ? unquoted(tokens[i - 1]!.token) : `check ${checks.length + 1}`,
      expression: sql.slice(tokens[i + 1]!.at + 1, tokens[end]?.at).trim(),
    });
    i = end;
  }
  return checks;
}

/** When a `CREATE TRIGGER` statement's trigger runs: `AFTER UPDATE`. Left unsaid, it is before. */
export function timingOf(sql: string): string {
  const words = tokensOf(sql).map(({ word }) => word);
  let at = words.indexOf('TRIGGER') + 1;
  if (words[at] === 'IF') at += 3;
  // Past the name, which may say its schema.
  at += words[at + 1] === '.' ? 3 : 1;
  const when = words[at] === 'INSTEAD' ? 'INSTEAD OF' : words[at] === 'AFTER' ? 'AFTER' : 'BEFORE';
  if (words[at] === 'INSTEAD') at += 2;
  else if (words[at] === 'BEFORE' || words[at] === 'AFTER') at += 1;
  return `${when} ${words[at]}`;
}
