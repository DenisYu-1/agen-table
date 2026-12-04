import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/**
 * `<dataDir>/<name>`, a SQLite file of ours, brought up to the last of `migrations`: one step for each version,
 * never edited. Throws when it cannot be opened or was written by a newer version.
 */
export function openSqlite(dataDir: string, name: string, migrations: readonly string[]): DatabaseSync {
  // Not imported: Node 22 warns as soon as it is loaded, and the server is also shipped as one bundled file.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = join(dataDir, name);
  // It holds what the user or an AI client typed: made for its owner only, as SQLite then makes its side files.
  closeSync(openSync(path, 'a', 0o600));
  const database = new DatabaseSync(path);
  try {
    // Another process of this Store may be at it: worth a moment while starting.
    database.exec('PRAGMA busy_timeout = 500');
    // No write then waits for the disk.
    database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL');
    database.exec('BEGIN IMMEDIATE');
    const { user_version: version } = database.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > migrations.length) throw new Error(`${path} was written by a newer version of Agentable`);
    for (const migration of migrations.slice(version)) database.exec(migration);
    database.exec(`PRAGMA user_version = ${migrations.length}; COMMIT`);
    database.exec('PRAGMA busy_timeout = 0');
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
