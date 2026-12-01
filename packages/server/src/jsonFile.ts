import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** An error that Fastify answers with this status code and message. */
export const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export const newerVersionError = (path: string) =>
  httpError(409, `${path} was written by a newer version of Agentable; not overwritten`);

/** Far more than any of our files needs. */
const MAX_BYTES = 5_000_000;

/** The file's text, or undefined when there is no file. One that cannot be read throws. */
export function readText(path: string): string | undefined {
  try {
    // Some of these files come from others: a link to a device or an endless file must not be read.
    const stats = statSync(path);
    if (!stats.isFile()) throw httpError(409, `${path} is not a file`);
    if (stats.size > MAX_BYTES) throw httpError(409, `${path} is too large to be read`);
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** `folderMode`: of a folder made for it. Left out, only its owner may look inside. */
export function writeJson(path: string, data: unknown, folderMode = 0o700) {
  // A folder that already exists keeps its mode.
  mkdirSync(dirname(path), { recursive: true, mode: folderMode });
  // Written aside and moved into place, so an interrupted write cannot leave half a file. A link already at
  // that name, as a pulled repository could hold, is removed rather than written through.
  rmSync(`${path}.tmp`, { force: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx' });
  renameSync(`${path}.tmp`, path);
}
