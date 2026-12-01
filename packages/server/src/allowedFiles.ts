import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { ConnectionInput, FilesToAllow, KeyFile } from '@agentable/shared';
import { httpError, newerVersionError, readText, writeJson } from './jsonFile.ts';

const VERSION = 1;

const FIELDS = ['tlsCa', 'tlsCert', 'tlsKey', 'sshKey'] as const;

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

function filesOf(target: ConnectionInput): KeyFile[] {
  if (target.engine === 'sqlite') return [];
  return FIELDS.flatMap((field) => {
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

/**
 * The key and certificate files the user has allowed, of Connections that others wrote. What was allowed is
 * the files, where their links lead, and the server they are used with: any of it changed is asked again.
 */
export function allowedFilesIn(path: string) {
  const stored = (): Data => {
    const text = readText(path);
    if (text === undefined) return { version: VERSION, allowed: {} };
    let data: Partial<Data> | null = null;
    try {
      data = JSON.parse(text) as Partial<Data> | null;
    } catch {
      // Reported below.
    }
    if (typeof data?.version !== 'number' || typeof data.allowed !== 'object' || data.allowed === null) {
      throw httpError(409, `${path} is not valid and was left as it is`);
    }
    return data as Data;
  };

  return {
    /**
     * What the user has to be shown before any of `target`'s files is read, or nothing when it may go ahead.
     * `source`: who wrote the Connection, such as a Project's folder. `answer`: the `approval` the user sent
     * back, which is remembered.
     */
    ask(source: string, id: string | undefined, target: ConnectionInput, answer?: string): FilesToAllow | undefined {
      const files = filesOf(target);
      if (target.engine === 'sqlite' || !files.length) return undefined;
      const { host, port, sshHost, sshPort, sshUser } = target;
      const approval = createHash('sha256')
        .update(JSON.stringify([source, id, files, host, port, sshHost, sshPort, sshUser]))
        .digest('base64url');
      const key = JSON.stringify([source, id]);
      const data = stored();
      if (data.allowed[key] === approval) return undefined;
      if (answer !== approval) return { files, approval };
      if (data.version > VERSION) throw newerVersionError(path);
      writeJson(path, { ...data, allowed: { ...data.allowed, [key]: approval } });
      return undefined;
    },
  };
}
