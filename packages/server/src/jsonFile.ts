import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** An error that Fastify answers with this status code and message. */
export const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export const newerVersionError = (path: string) =>
  httpError(409, `${path} was written by a newer version of Agentable; not overwritten`);

/** The file's text, or undefined when there is no file. One that cannot be read throws. */
export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export function writeJson(path: string, data: unknown) {
  // Only its owner may look inside. A folder that already exists keeps its mode.
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Written aside and moved into place, so an interrupted write cannot leave half a file.
  writeFileSync(`${path}.tmp`, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}
