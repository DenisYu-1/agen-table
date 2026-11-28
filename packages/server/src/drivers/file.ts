import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

/** Throws unless `path` is a file that can safely be read. */
export function checkFile(path: string) {
  // A relative path would be taken from wherever the server happened to be started.
  if (!isAbsolute(path)) throw new Error('the file path must be absolute');
  const found = statSync(path, { throwIfNoEntry: false });
  if (!found) throw new Error('there is no such file');
  // Reading a pipe or a device could block for ever.
  if (!found.isFile()) throw new Error('this is not a file');
}
