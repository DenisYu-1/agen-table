/**
 * Writing a new file into a folder of a Project, whatever its content is: the part that every output format of a
 * schema change (plain SQL, Laravel and Doctrine Migrations) goes through. The folder is checked to be inside the Project,
 * and a file that is there is never touched.
 */
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { httpError, MAX_BYTES } from './jsonFile.ts';
import { pathInside } from './projects.ts';

const statsOf = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/**
 * One folder of an opened Project (`folder` as `safeFolder` keeps it, `/`-separated), and the files in it. A pulled
 * Project could hold a link that leads anywhere, so no link on the way is followed.
 */
export function projectFolder(project: string, folder: string) {
  const parts = folder.split('/').filter(Boolean);
  const path = join(project, ...parts);
  const checkWay = () => {
    parts.forEach((_, at) => {
      const step = join(project, ...parts.slice(0, at + 1));
      if (statsOf(step)?.isSymbolicLink()) throw httpError(409, `${step} is a link, which is not followed`);
      if (statsOf(step) && !statsOf(step)!.isDirectory()) throw httpError(409, `${step} is not a folder`);
    });
  };
  const fileAt = (name: string) => {
    const file = join(path, name);
    // A name is one file's: nothing else gets here, but this is where it would be caught.
    if (pathInside(path, file) !== name) throw httpError(400, `${JSON.stringify(name)} is not a filename`);
    return file;
  };
  return {
    /** The names of what is in the folder; none where it is not there yet. */
    names(): string[] {
      checkWay();
      try {
        return readdirSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    },
    /** Where a file of that name is. */
    pathOf: fileAt,
    /** The file, made with its folder if need be; `exists` and nothing written where a file or a link is at its name. */
    create(name: string, text: string): { path: string; exists?: true } {
      const file = fileAt(name);
      if (Buffer.byteLength(text) > MAX_BYTES) throw httpError(413, 'The SQL is too large to be written');
      checkWay();
      // The Project's folder is shared; others are to read what is made in it.
      mkdirSync(path, { recursive: true, mode: 0o777 });
      try {
        // `wx` fails on any entry at the name, a link included, and does not follow one.
        writeFileSync(file, text, { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { path: file, exists: true };
        throw error;
      }
      return { path: file };
    },
  };
}
