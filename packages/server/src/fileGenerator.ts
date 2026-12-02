/**
 * The seam of schema change files: a `FileGenerator` says where a change's file goes and what it holds, for one
 * format. A new format is one new generator, with its entries in `GENERATORS` in `schemaFile.ts` and in
 * `FILE_FORMATS` in `@agentable/shared/sqlFile`; the route and the form are not changed.
 */
import {
  DEFAULT_SQL_FILE,
  fileNameOf,
  isProblem,
  nameOfChange,
  nextSequence,
  safeFolder,
  sqlFileText,
  type Checked,
  type SqlFileSettings,
} from '@agentable/shared/sqlFile';
import { downOf, type SchemaChange } from '@agentable/shared/schemaDown';

/** What a generator is asked to place: the change, and when. */
export interface Change {
  table: string;
  now: Date;
}

/** What a generator is asked to write. */
export interface FileInput {
  /** The SQL the user was shown, as it is to run. */
  statements: readonly string[];
  /** The same change as structured data, for formats that undo or restate it; none if the client sent none. */
  change?: SchemaChange;
  /** The moment the file is made at, the one `place` was given; for a format that names something in it by time. */
  now?: Date;
}

/** One output format of a schema change. */
export interface FileGenerator<S = SqlFileSettings> {
  /** The folder and the pattern a Project starts with. */
  defaults: S;
  /** Where the file goes (`folder` is as `safeFolder` keeps it) and its name; `existing` lists a folder's names. */
  place(settings: S, change: Change, existing: (folder: string) => string[]): Checked<{ folder: string; name: string }>;
  /** What the file holds, or why it cannot be made. */
  text(input: FileInput): string | { problem: string };
}

/** `place` for a folder and a filename pattern. */
export const placeByPattern: FileGenerator['place'] = ({ folder, pattern }, { table, now }, existing) => {
  const kept = safeFolder(folder);
  if (isProblem(kept)) return kept;
  const named = fileNameOf(pattern, {
    now,
    sequence: nextSequence(pattern, existing(kept.folder)),
    name: nameOfChange(table),
  });
  return isProblem(named) ? named : { folder: kept.folder, name: named.name };
};

export const plainSql: FileGenerator = {
  defaults: DEFAULT_SQL_FILE,
  place: placeByPattern,
  text: ({ statements }) => sqlFileText(statements),
};

/** A PHP single-quoted string. */
export const php = (text: string) => `'${text.replace(/[\\']/g, '\\$&')}'`;

/** PHP statements, one per SQL statement, indented as a method body; `lines` (comments) come first. */
export const runStatements = (statements: readonly string[], call: (sql: string) => string, lines: string[] = []) =>
  [...lines, ...statements.map(call)].map((line) => `        ${line}`).join('\n');

/** The statements that undo a change, with a `// LOSSY:` line for each part that cannot be restored; or why it cannot be undone. */
export function downFor(change: SchemaChange): { statements: string[]; lossy: string[] } | { problem: string } {
  try {
    const { statements, lossy } = downOf(change);
    return { statements, lossy: lossy.map((reason) => `// LOSSY: ${reason}`) };
  } catch (failure) {
    return { problem: failure instanceof Error ? failure.message : String(failure) };
  }
}
