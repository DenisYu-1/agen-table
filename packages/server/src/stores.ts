import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { versionedFile } from './jsonFile.ts';

const VERSION = 1;

/** What an install says of its Store in `stores.json`. */
export interface StoreEntry {
  id: string;
  label: string;
  /** Its data folder: the real full path, links followed. */
  dataDir: string;
  /** The folder name it uses inside a Project. */
  projectFolder: string;
  /** The keychain service its passwords are under. Left out, they are not in the system keychain. */
  keychainService?: string;
}

type Data = { version: number; stores: unknown[] };

/** One that cannot even be looked at is as good as not there. */
function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Where a path really is, links followed, whether or not all of it is there yet. */
export function realPath(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    return dirname(full) === full ? full : join(realPath(dirname(full)), basename(full));
  }
}

export const isFolderName = (name: string) => !/[/\\]|^\.\.?$/.test(name);

/**
 * A folder inside a Project, as a Store names its own: one or more plain folder names joined by `/`. Never
 * absolute, never `..` or `.`, never an empty step, so that it cannot lead out of the Project.
 */
export const isFolderPath = (path: string) => path !== '' && path.split('/').every((name) => name !== '' && isFolderName(name));

/** The steps of a Store's folder in a Project. */
export const stepsOf = (projectFolder: string) => projectFolder.split('/');

/** Keychain services of other programs are not for an entry to name. */
export const KEYCHAIN_PREFIX = 'agentable:';

/** The entry, or why it cannot be used. `stores.json` is written by others: nothing of it is taken on trust. */
function entryOf(value: unknown): StoreEntry | string {
  const entry = (value ?? {}) as Record<string, unknown>;
  const text = (field: keyof StoreEntry) => (typeof entry[field] === 'string' ? entry[field] : '');
  const found = {
    id: text('id'),
    label: text('label'),
    dataDir: text('dataDir'),
    projectFolder: text('projectFolder'),
  };
  const { keychainService } = entry;
  const missing = Object.entries(found).find(([, text]) => !text);
  if (missing) return `it needs a ${missing[0]}`;
  // Merely looking at a network path would reach out to its server.
  if (!isAbsolute(found.dataDir) || /^[\\/]{2}/.test(found.dataDir)) return 'its dataDir is not a full local path';
  if (!isFolderPath(found.projectFolder)) return 'its projectFolder is not a folder inside a Project';
  const dataDir = realPath(found.dataDir);
  if (keychainService === undefined) return { ...found, dataDir };
  if (typeof keychainService !== 'string' || !keychainService.startsWith(KEYCHAIN_PREFIX)) {
    return `its keychainService does not start with ${KEYCHAIN_PREFIX}`;
  }
  return { ...found, dataDir, keychainService };
}

/** `<home>/.agentable/stores.json`: `{ "version": 1, "stores": [...] }`, one entry for each install. */
export function storesFile(homeDir: string) {
  const path = join(homeDir, '.agentable', 'stores.json');

  const file = versionedFile<Data>(
    path,
    () => ({ version: VERSION, stores: [] }),
    ({ stores }) => Array.isArray(stores),
  );
  const idOf = (entry: unknown) => (entry as Partial<StoreEntry> | null)?.id;

  return {
    /** Puts this install's entry in place; the others stay as they are. */
    record(own: StoreEntry) {
      const data = file.read();
      const index = data.stores.findIndex((entry) => idOf(entry) === own.id);
      const entry = { ...(data.stores[index] as object | undefined), ...own };
      if (JSON.stringify(entry) === JSON.stringify(data.stores[index])) return;
      const stores = index < 0 ? [...data.stores, entry] : data.stores.with(index, entry);
      file.write({ ...data, stores });
    },
    /** The other installs' Stores that can be looked at, and a notice for each entry that cannot. */
    others(own: StoreEntry): { stores: StoreEntry[]; notices: string[] } {
      const stores: StoreEntry[] = [];
      const notices: string[] = [];
      for (const value of file.read().stores) {
        if (idOf(value) === own.id) continue;
        const entry = entryOf(value);
        if (typeof entry === 'string') {
          notices.push(`An entry of ${path} was skipped: ${entry}.`);
        } else if (
          entry.dataDir === own.dataDir ||
          (entry.keychainService !== undefined && entry.keychainService === own.keychainService)
        ) {
          notices.push(`The Store “${entry.label}” was skipped: it says it is this one.`);
        } else if (!isFolder(entry.dataDir)) {
          notices.push(`The Store “${entry.label}” was skipped: there is no folder ${entry.dataDir}.`);
        } else {
          stores.push(entry);
        }
      }
      return { stores, notices };
    },
  };
}
