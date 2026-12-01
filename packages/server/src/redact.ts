/**
 * Keeping passwords out of what is written down. A statement that sets one is not rewritten but cut where the
 * password begins to matter: no quoting, spelling mistake or dialect can then let it through, and what is left
 * does not run.
 */
import type { Engine } from '@agentable/shared';
import { tokensOf, type Token } from '@agentable/shared/sql';

export const REDACTED = '<redacted>';

/** Names after which a password may follow: `password`, `MASTER_PASSWORD`, `authentication_string`, … */
const SECRET_NAME = /passw(or)?d|passphrase|pwd|^identified$|^authentication_string$|^crypt$/i;

/**
 * Quoted text that carries a password in it: a connection string or URL, SQL that sets one, as in `DO $$…$$`
 * or `PREPARE`.
 */
const SECRET_INSIDE =
  /identified\s+(by|with|via)\b|(passw(or)?d|pwd)\w*["'`]?\s*[=(]|(passw(or)?d)\s+E?['$]|:\/\/[^/\s:@'"]*:[^/\s'"]*@/i;

/** Text that names a password, as in a table of settings. */
const SECRET_KEY = /^[\w.-]*(passw(or)?d|passphrase)[\w.-]*$/i;

/** Statements about accounts, which need no quoted text to carry a password. */
const ACCOUNT = /^(set|((create|alter)( or replace)?( \w+)*? (user|role|group|server|subscription)))\b/;

const ROW_WRITES = ['insert', 'update', 'replace', 'merge'];

/** Without any of these nothing below can find anything, and a pasted dump need not be taken apart. */
const MAYBE = /passw|passphrase|pwd|identified|authentication_string|crypt|:\/\//i;

const quoted = (kind: Token['kind']) => kind === 'string' || kind === 'name';

/** One statement as it may be kept, and whether anything was left out of it. */
export function redact(engine: Engine, sql: string): { sql: string; redacted?: true } {
  if (!MAYBE.test(sql)) return { sql };
  const tokens = tokensOf(engine, sql).map((token) => ({ ...token, text: sql.slice(token.from, token.to) }));
  const words = tokens.filter(({ kind }) => kind === 'word').map(({ text }) => text.toLowerCase());
  const writesRows = words.some((word) => ROW_WRITES.includes(word));
  /** Where the password may begin: past a name that announces it, or before quoted text that holds one. */
  let cut: number | undefined;
  let named = false;
  for (const { kind, from, to, text } of tokens) {
    const inside = text.slice(1, -1);
    if (kind === 'word' || kind === 'name') {
      if (SECRET_NAME.test(kind === 'word' ? text : inside)) {
        named = true;
        cut = to;
      }
    } else if (kind === 'string' || kind === 'code-comment') {
      if (SECRET_INSIDE.test(inside) || (writesRows && SECRET_KEY.test(inside))) cut = from;
    }
    if (cut !== undefined) break;
  }
  if (cut === undefined) return { sql };
  // A column called so is only named by most statements: one that gives it no value is kept whole.
  const gives = writesRows || tokens.some(({ kind }) => kind === 'string' || kind === 'code-comment');
  if (named && !gives && !words.includes('identified') && !ACCOUNT.test(words.slice(0, 6).join(' '))) return { sql };

  // What comes before may hold it too: `crypt('…', password)`, or `SET value = '…' WHERE name = 'password'`.
  const before = tokens.filter(({ from }) => from < cut);
  const kept = before.map(({ kind, text }, at) => {
    if (kind === 'comment') return ' ';
    // MySQL's `'name'@'host'` says whose password it is.
    const account = before[at - 1]?.text === '@' || before[at + 1]?.text === '@';
    return quoted(kind) && kind === 'string' && !account ? "'***'" : text;
  });
  return { sql: `${kept.join('').trimEnd()} ${REDACTED}`, redacted: true };
}
