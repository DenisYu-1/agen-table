/**
 * The seam of schema change files: a `FileGenerator` says where a change's file goes and what it holds, for one
 * format. A new format (Doctrine, ...) is one new generator, listed in `GENERATORS` in `schemaFile.ts` and in
 * `FILE_FORMATS` in `@agentable/shared/sqlFile`; the route, the form and the settings need nothing else.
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
import type { SchemaChange } from '@agentable/shared/schemaDown';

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
