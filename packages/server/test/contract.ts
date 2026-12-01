/** What the Driver contract suites are built on: the same databases and way of connecting for every Engine. */
import type { ConnectionInput, SafetySettings } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, describe } from 'vitest';
import { createWorkerDatabases, ENGINES, type Engine, type WorkerDatabases } from '../../../test/engines.ts';
import type { Session } from '../src/drivers/driver.ts';
import { DRIVERS } from '../src/drivers/index.ts';

export interface Contract {
  engine: Engine;
  /** This worker's databases, empty at the start of each Engine's block. */
  databases: WorkerDatabases;
  /** A session on this Engine's database, closed after the test. `change` overrides fields of the Connection. */
  connect(change?: SafetySettings & { database?: string }): Promise<Session>;
}

/** One `describe` per Engine, each with databases of its own. */
export function describeEveryEngine(tests: (contract: Contract) => void) {
  describe.each(ENGINES)('on %s', (engine) => {
    const open: Session[] = [];
    const contract: Contract = {
      engine,
      databases: undefined as unknown as WorkerDatabases,
      async connect(change = {}) {
        let target: ConnectionInput;
        let password: string | undefined;
        if (engine === 'sqlite') target = { name: 'T', engine, file: contract.databases.sqlite.file, ...change };
        else {
          const server = contract.databases[engine];
          const { host, port, user, database } = server;
          password = server.password;
          // The test engines' certificates are from no well known authority.
          target = { name: 'T', engine, host, port, user, database, tlsMode: 'prefer', ...change };
        }
        const session = await DRIVERS[engine].connect(target, { password, timeoutMs: 10_000 });
        open.push(session);
        return session;
      },
    };
    beforeAll(async () => {
      contract.databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    });
    afterEach(async () => {
      await Promise.all(open.splice(0).map((session) => session.close()));
    });
    afterAll(() => contract.databases.drop());
    tests(contract);
  });
}
