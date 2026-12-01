import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { KEY_FILE_FIELDS, type ConnectionInput, type FilesToAllow, type KeyFile } from '@agentable/shared';
import { versionedFile } from './jsonFile.ts';

const VERSION = 1;

/** Where `path` ends up, when it is a link or goes through one. No file is read for this. */
function leadsTo(path: string): string | undefined {
  // Merely looking up a network path would reach out to its server.
  if (/^[\\/]{2}/.test(path)) return undefined;
  try {
    const real = realpathSync(path);
    return real === path ? undefined : real;
  } catch {
    // Not there: using it will say so.
    return undefined;
  }
}

/** The key and certificate files `target` names, as the user is shown them. */
export function filesOf(target: ConnectionInput): KeyFile[] {
  if (target.engine === 'sqlite') return [];
  return KEY_FILE_FIELDS.flatMap((field) => {
    const path = target[field];
    if (!path) return [];
    const real = leadsTo(path);
    return [{ field, path, ...(real && { leadsTo: real }) }];
  });
}

/** `{ "version": 1, "allowed": { "<where and which connection>": "<what was allowed>" } }`. */
interface Data {
  version: number;
  allowed: Record<string, string>;
}

/** What is to be shown of `target`'s files, and the approval that answers for exactly that, if it names any. */
export function toAllow(source: string, id: string | undefined, target: ConnectionInput): FilesToAllow | undefined {
  const files = filesOf(target);
  if (target.engine === 'sqlite' || !files.length) return undefined;
  const { host, port, sshHost, sshPort, sshUser } = target;
  const approval = createHash('sha256')
    .update(JSON.stringify([source, id, files, host, port, sshHost, sshPort, sshUser]))
    .digest('base64url');
  return { files, approval };
}

/**
 * The key and certificate files the user has allowed, of Connections that others wrote. What was allowed is
 * the files, where their links lead, and the server they are used with: any of it changed is asked again.
 */
export function allowedFilesIn(path: string) {
  const file = versionedFile<Data>(
    path,
    () => ({ version: VERSION, allowed: {} }),
    ({ allowed }) => typeof allowed === 'object' && allowed !== null,
  );

  return {
    /**
     * What the user has to be shown before any of `target`'s files is read, or nothing when it may go ahead.
     * `source`: who wrote the Connection, such as a Project's folder. `answer`: the `approval` the user sent
     * back, which is remembered.
     */
    ask(source: string, id: string | undefined, target: ConnectionInput, answer?: string): FilesToAllow | undefined {
      const asked = toAllow(source, id, target);
      if (!asked) return undefined;
      const key = JSON.stringify([source, id]);
      const data = file.read();
      if (data.allowed[key] === asked.approval) return undefined;
      if (answer !== asked.approval) return asked;
      file.write({ ...data, allowed: { ...data.allowed, [key]: answer } });
      return undefined;
    },
  };
}
