import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { safetyOf } from '@agentable/shared';
import { byName, oneAtATime, type Driver, type FileTarget } from './driver.ts';
import { checkFile } from './file.ts';
import { sqliteObjects } from './sqliteObjects.ts';

/**
 * What the worker runs: `node:sqlite` is synchronous, so it must not run on the server's thread. Source text,
 * because the server is also shipped as one bundled file; `getBuiltinModule` works whether Node takes the
 * text for CommonJS or for a module.
 */
const WORKER = `
const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const database = new DatabaseSync(workerData.file, { readOnly: workerData.readOnly });
// Opening reads nothing: this fails on a file that is not a database.
database.prepare('PRAGMA schema_version').get();
parentPort.on('message', ({ sql, params }) => {
  try {
    parentPort.postMessage({ rows: database.prepare(sql).all(...params) });
  } catch (error) {
    parentPort.postMessage({ error: error.message });
  }
});
parentPort.postMessage('open');
`;

export const sqlite: Driver<FileTarget> = {
  capabilities: {
    schemas: false,
    triggers: true,
    events: false,
    routines: false,
    grants: false,
    tls: false,
    ssh: false,
  },
  async connect(target, { timeoutMs, queryTimeoutMs }) {
    const { file } = target;
    checkFile(file);

    const { readOnly } = safetyOf(target);
    const worker = new Worker(WORKER, { eval: true, workerData: { file, readOnly } });
    // An error between two questions would otherwise end the process.
    worker.on('error', () => {});
    // A terminated worker says nothing more to what waits for it.
    const closed = new AbortController();
    /** The worker's next message; its error, closing, or silence for too long throws and ends it. */
    const answer = async (limitMs?: number): Promise<unknown> => {
      const signals = [closed.signal, ...(limitMs === undefined ? [] : [AbortSignal.timeout(limitMs)])];
      try {
        const [message] = await once(worker, 'message', { signal: AbortSignal.any(signals) });
        return message;
      } catch (error) {
        void worker.terminate();
        throw closed.signal.aborted ? closed.signal.reason : error;
      }
    };
    await answer(timeoutMs);
    const inTurn = oneAtATime();
    const query = (sql: string, params: string[] = []) =>
      inTurn(async () => {
        const answered = answer(queryTimeoutMs);
        worker.postMessage({ sql, params });
        const { rows, error } = (await answered) as { rows?: unknown[]; error?: string };
        if (!rows) throw new Error(error);
        return rows;
      });
    return {
      query: (sql) => query(sql),
      // The one database opened; another cannot be attached from here.
      schemas: async () => [{ name: 'main', isDefault: true }],
      tables: async (schema) =>
        byName(
          (await query(
            // `shadow` tables hold a virtual table's data, and `sqlite_` ones are SQLite's own.
            `SELECT name FROM pragma_table_list
              WHERE schema = ? AND type IN ('table', 'virtual') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`,
            [schema],
          )) as { name: string }[],
        ),
      ...sqliteObjects(query),
      async serverVersion() {
        return String(((await query('SELECT sqlite_version() AS version')) as { version: string }[])[0]!.version);
      },
      async close() {
        closed.abort(new Error('the session was closed'));
        await worker.terminate();
      },
    };
  },
};
