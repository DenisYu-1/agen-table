import { statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { newerVersionError, readText, writeJson } from './jsonFile.ts';

const VERSION = 1;

/** What an install says of its Store in `stores.json`. */
export interface StoreEntry {
  id: string;
  label: string;
  /** Its data folder, as a full path. */
  dataDir: string;
  /** The folder name it uses inside a Project. */
  projectFolder: string;
  /** The keychain service its passwords are under. */
  keychainService: string;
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

export const isFolderName = (name: string) => !/[/\\]|^\.\.?$/.test(name);

/** Keychain services of other programs are not for an entry to name. */
export const KEYCHAIN_PREFIX = 'agentable:';

/** The entry, or why it cannot be used. `stores.json` is written by others: nothing of it is taken on trust. */
function entryOf(value: unknown): StoreEntry | string {
  const entry = (value ?? {}) as Record<string, unknown>;
  const text = (field: keyof StoreEntry) => (typeof entry[field] === 'string' ? entry[field] : '');
  const found: StoreEntry = {
    id: text('id'),
    label: text('label'),
    dataDir: text('dataDir'),
    projectFolder: text('projectFolder'),
    keychainService: text('keychainService'),
  };
  const missing = Object.entries(found).find(([, text]) => !text);
  if (missing) return `it needs a ${missing[0]}`;
  // Merely looking at a network path would reach out to its server.
  if (!isAbsolute(found.dataDir) || /^[\\/]{2}/.test(found.dataDir)) return 'its dataDir is not a full local path';
  if (!isFolderName(found.projectFolder)) return 'its projectFolder is not one folder name';
  if (!found.keychainService.startsWith(KEYCHAIN_PREFIX)) {
    return `its keychainService does not start with ${KEYCHAIN_PREFIX}`;
  }
  return { ...found, dataDir: resolve(found.dataDir) };
}

/** `<home>/.agentable/stores.json`: `{ "version": 1, "stores": [...] }`, one entry for each install. */
export function storesFile(homeDir: string) {
  const path = join(homeDir, '.agentable', 'stores.json');

  const stored = (): Data => {
    const text = readText(path);
    if (text === undefined) return { version: VERSION, stores: [] };
    let data: Partial<Data> | null = null;
    try {
      data = JSON.parse(text) as Partial<Data> | null;
    } catch {
      // Reported below.
    }
    if (typeof data?.version !== 'number' || !Array.isArray(data.stores)) {
      throw new Error(`${path} is not valid and was left as it is`);
    }
    return data as Data;
  };
  const idOf = (entry: unknown) => (entry as Partial<StoreEntry> | null)?.id;

  return {
    /** Puts this install's entry in place; the others stay as they are. */
    record(own: StoreEntry) {
      const data = stored();
      const index = data.stores.findIndex((entry) => idOf(entry) === own.id);
      const entry = { ...(data.stores[index] as object | undefined), ...own };
      if (JSON.stringify(entry) === JSON.stringify(data.stores[index])) return;
      if (data.version > VERSION) throw newerVersionError(path);
      const stores = index < 0 ? [...data.stores, entry] : data.stores.with(index, entry);
      writeJson(path, { ...data, version: VERSION, stores });
    },
    /** The other installs' Stores that can be looked at, and a notice for each entry that cannot. */
    others(own: StoreEntry): { stores: StoreEntry[]; notices: string[] } {
      const stores: StoreEntry[] = [];
      const notices: string[] = [];
      for (const value of stored().stores) {
        if (idOf(value) === own.id) continue;
        const entry = entryOf(value);
        if (typeof entry === 'string') {
          notices.push(`An entry of ${path} was skipped: ${entry}.`);
        } else if (entry.dataDir === own.dataDir || entry.keychainService === own.keychainService) {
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
