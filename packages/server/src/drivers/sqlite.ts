import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { Driver, FileTarget } from './driver.ts';
import { checkFile } from './file.ts';

/**
 * What the worker runs: `node:sqlite` is synchronous, so it must not run on the server's thread. Source text,
 * because the server is also shipped as one bundled file; `getBuiltinModule` works whether Node takes the
 * text for CommonJS or for a module.
 */
const WORKER = `
const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const database = new DatabaseSync(workerData, { readOnly: true });
// Opening reads nothing: this fails on a file that is not a database.
database.prepare('PRAGMA schema_version').get();
parentPort.on('message', (sql) => parentPort.postMessage(database.prepare(sql).all()));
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
  async connect({ file }, { timeoutMs }) {
    checkFile(file);

    const worker = new Worker(WORKER, { eval: true, workerData: file });
    // An error between two questions would otherwise end the process.
    worker.on('error', () => {});
    /** The worker's next message; its error, or silence for too long, throws and ends it. */
    const answer = async (): Promise<unknown> => {
      try {
        const [message] = await once(worker, 'message', { signal: AbortSignal.timeout(timeoutMs) });
        return message;
      } catch (error) {
        void worker.terminate();
        throw error;
      }
    };
    await answer();
    return {
      async serverVersion() {
        const rows = answer();
        worker.postMessage('SELECT sqlite_version() AS version');
        return String(((await rows) as { version: string }[])[0]!.version);
      },
      close: async () => void (await worker.terminate()),
    };
  },
};
