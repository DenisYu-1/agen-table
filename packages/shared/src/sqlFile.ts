/**
 * A plain SQL file in a Project: where it goes (a folder inside the Project) and how it is named (a pattern with
 * tokens), checked so that it cannot lead out of the folder. Pure; the server makes the file.
 *
 * Tokens: `{timestamp}` (UTC, `20260102030405`), `{date}` (`2026-01-02`), `{sequence}` or `{sequence:6}` (one more
 * than the largest in the folder, padded to 6 digits), `{name}` (what the change is, such as `alter_orders`).
 */

import type { SchemaChange } from './schemaDown.ts';

/** The formats a change can be written in; a new generator on the server adds one here. */
export const FILE_FORMATS = [
  { id: 'sql', label: 'Plain SQL' },
  { id: 'laravel', label: 'Laravel Migration' },
  { id: 'doctrine', label: 'Doctrine Migration' },
] as const;
export type FileFormat = (typeof FILE_FORMATS)[number]['id'];
export const DEFAULT_FORMAT: FileFormat = 'sql';

/** What the user chooses for a Project. */
export interface SqlFileSettings {
  /** Inside the Project, with `/`; empty for the Project's own folder. */
  folder: string;
  pattern: string;
}

export const DEFAULT_SQL_FILE: SqlFileSettings = { folder: 'migrations', pattern: '{timestamp}_{name}.sql' };

/** Either what was asked for, or why it cannot be. */
export type Checked<T> = T | { problem: string };
export const isProblem = <T extends object>(checked: Checked<T>): checked is { problem: string } => 'problem' in checked;

const TOKEN = /\{([^{}]*)\}/g;
const SEQUENCE = /^sequence(?::(\d{1,2}))?$/;
const pad = (value: number, width: number) => String(value).padStart(width, '0');

/** What a file name must not be on a system that others of the Project use. */
// eslint-disable-next-line no-control-regex
const REFUSED = /[\x00-\x1f<>:"|?*]/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d) *(\.|$)/i;
const NAME_BYTES = 200;

/** A change's name as it is put in a file name: lowercase words joined by `_`. */
export const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'change';

/** `fileNameOf` for a change to a table. */
export const nameOfChange = (table: string) => slugOf(`alter ${table}`);

/** The name a pattern gives, or why it gives none. */
export function fileNameOf(
  pattern: string,
  { now, sequence, name }: { now: Date; sequence: number; name: string },
): Checked<{ name: string }> {
  if (!pattern.trim()) return { problem: 'The filename pattern is empty' };
  if (/[/\\]/.test(pattern)) return { problem: 'The pattern is a filename: the folder is chosen apart' };
  const iso = now.toISOString();
  let unknown: string | undefined;
  const filled = pattern.replace(TOKEN, (whole, token: string) => {
    if (token === 'timestamp') return iso.slice(0, 19).replace(/\D/g, '');
    if (token === 'date') return iso.slice(0, 10);
    if (token === 'name') return name;
    const padded = SEQUENCE.exec(token);
    if (padded) return pad(sequence, Number(padded[1] ?? 0));
    unknown ??= whole;
    return whole;
  });
  if (unknown) return { problem: `${unknown} is not a token; use {timestamp}, {date}, {sequence}, {name}` };
  if (/[{}]/.test(filled)) return { problem: 'A { or } in the pattern is not part of a token' };
  if (filled.startsWith('.')) return { problem: 'The file would be hidden: it must not start with a dot' };
  if (/^ |[. ]$/.test(filled) || REFUSED.test(filled)) {
    return { problem: `${JSON.stringify(filled)} has a character that some systems refuse in a filename` };
  }
  if (RESERVED.test(filled)) return { problem: `${filled} is a name that Windows keeps for itself` };
  if (new TextEncoder().encode(filled).length > NAME_BYTES) return { problem: 'The filename is too long' };
  return { name: filled };
}

/** The next `{sequence}`: one more than the largest one that the names already in the folder have. */
export function nextSequence(pattern: string, existing: readonly string[]): number {
  let at = 0;
  const source = pattern
    .split(TOKEN)
    // `split` with a group alternates literal text and the token inside the braces.
    .map((part, index) => {
      if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (part === 'timestamp') return '\\d{14}';
      if (part === 'date') return '\\d{4}-\\d\\d-\\d\\d';
      if (part === 'name') return '.*';
      if (SEQUENCE.test(part)) {
        at += 1;
        return '(\\d+)';
      }
      return '.*';
    })
    .join('');
  if (!at) return 1;
  const matcher = new RegExp(`^${source}$`);
  let largest = 0;
  for (const file of existing) {
    const found = matcher.exec(file);
    // Every `{sequence}` of a pattern is the same number; the first is read.
    if (found?.[1]) largest = Math.max(largest, Number(found[1]));
  }
  return largest + 1;
}

/** The folder as it is kept: relative, `/`-separated, with nothing that leads out of the Project. */
export function safeFolder(typed: string): Checked<{ folder: string }> {
  const text = typed.trim();
  if (/[\\\0]/.test(text) || text.startsWith('/') || text.startsWith('~') || /^[a-z]:/i.test(text)) {
    return { problem: 'The folder must be a path inside the Project, written with /' };
  }
  const parts = text.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.includes('..')) return { problem: 'The folder must stay inside the Project' };
  if (parts.some((part) => REFUSED.test(part) || RESERVED.test(part))) {
    return { problem: 'The folder has a name that some systems refuse' };
  }
  return { folder: parts.join('/') };
}

/** What the file holds: the statements, one to a line. */
export const sqlFileText = (statements: readonly string[]): string => `${statements.join('\n')}\n`;

/** What the user is shown and sent for a file. */
export interface SqlFileRequest extends SqlFileSettings {
  /** The opened Project the file goes into. */
  project: string;
  /** What the change is called, for `{name}`; the table's name gives `alter_<table>`. */
  table: string;
  statements: string[];
  /** What the file is; left out, `sql`. */
  format?: FileFormat;
  /** The change as data, for the formats that undo it (Migrations); plain SQL needs none. */
  change?: SchemaChange;
  /** Write the file; left out, only say where it would go. */
  create?: true;
}

export interface SqlFileResult {
  /** Why there is no path: the folder or the pattern. Nothing was written. */
  problem?: string;
  /** Where the file is, or would be, in full. */
  path?: string;
  /** The same, from the Project's folder. */
  relative?: string;
  /** A file is there already. It is never overwritten, and with a sequence a retry gets the next number. */
  exists?: true;
  created?: true;
}
