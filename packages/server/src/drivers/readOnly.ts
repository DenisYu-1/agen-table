import { safetyOf, type ConnectionInput, type Engine } from '@agentable/shared';
import type { Driver } from './driver.ts';

const COMMENT = String.raw`\/\*[\s\S]*?\*\/|`;
/** What each Engine takes for a comment or for quoted text, in which words and semicolons mean nothing. */
const MYSQL = {
  comments: COMMENT + String.raw`--(?=\s|$)[^\r\n]*|#[^\r\n]*`,
  quoted: String.raw`'(?:\\[\s\S]|''|[^'\\])*'|"(?:\\[\s\S]|""|[^"\\])*"|` + '`(?:``|[^`])*`',
};
const SKIPPED: Record<Engine, { comments: string; quoted: string }> = {
  mysql: MYSQL,
  mariadb: MYSQL,
  postgresql: {
    comments: COMMENT + String.raw`--[^\r\n]*`,
    quoted: String.raw`'(?:''|[^'])*'|"(?:""|[^"])*"|(?<![\w$])\$([A-Za-z_]\w*)?\$[\s\S]*?\$\2\$`,
  },
  sqlite: {
    comments: COMMENT + String.raw`--[^\r\n]*`,
    quoted: String.raw`'(?:''|[^'])*'|"(?:""|[^"])*"|\[[^\]]*\]|` + '`(?:``|[^`])*`',
  },
};

const READ = /^[(\s]*(select|show|explain|describe|desc|with|values|table)\b/i;
/** These may carry another statement inside. */
const CARRIES = /^[(\s]*(explain|describe|desc|with)\b/i;
const WRITES = ['insert', 'update', 'delete', 'merge'];

/**
 * Whether this is a single statement known to read. What cannot be told apart is taken for a write. It is
 * not enough alone: a function that is read from may write, which only the Engine's session stops.
 */
function reads(engine: Engine, sql: string): boolean {
  const { comments, quoted } = SKIPPED[engine];
  // MySQL and MariaDB run what these comments hold.
  if (comments === MYSQL.comments && /\/\*M?!/i.test(sql)) return false;
  const code = sql
    // One pass, so that a quote inside a comment, or a comment inside a quote, is not taken for one.
    .replace(new RegExp(`(${comments})|${quoted}`, 'g'), (_, comment) => (comment ? ' ' : ' ? '))
    .replace(/[;\s]+$/, '');
  if (code.includes(';') || !READ.test(code)) return false;
  const words: string[] = code.toLowerCase().match(/[a-z_][\w$]*/g) ?? [];
  // `SELECT ... INTO` makes a table, or a file on the server.
  if (words.includes('into')) return false;
  return !CARRIES.test(code) || !words.some((word) => WRITES.includes(word));
}

/** The Driver, refusing on a Read-only connection every statement that is not a single read. */
export function guarded<Target extends ConnectionInput>(driver: Driver<Target>): Driver<Target> {
  return {
    capabilities: driver.capabilities,
    async connect(target, options) {
      const session = await driver.connect(target, options);
      if (!safetyOf(target).readOnly) return session;
      const only =
        <T>(ask: (sql: string) => Promise<T>) =>
        async (sql: string): Promise<T> => {
          if (!reads(target.engine, sql)) {
            throw new Error('This connection is read only; only a single statement that reads is allowed');
          }
          return ask(sql);
        };
      return { ...session, query: only(session.query), run: only(session.run) };
    },
  };
}
