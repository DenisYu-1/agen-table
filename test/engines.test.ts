import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerDatabases, ENGINES, SERVERS, type WorkerDatabases } from './engines.ts';

const index = Number(process.env.VITEST_POOL_ID);

describe('test databases of a worker', () => {
  let mine: WorkerDatabases;
  /** What a second run on the same machine gets for the same worker index. */
  let theirs: WorkerDatabases;

  beforeAll(async () => {
    mine = await createWorkerDatabases(index);
    theirs = await createWorkerDatabases(index, 'otherrun');
  });

  afterAll(async () => {
    await mine?.drop();
    await theirs?.drop();
  });

  it('are named after the worker and the run', () => {
    expect(mine.name).toMatch(new RegExp(`^e2e_w${index}_[0-9a-f]{8}$`));
    expect(theirs.name).toBe(`e2e_w${index}_otherrun`);
  });

  it.each(ENGINES)('can be written and read on %s, apart from those of another run', async (engine) => {
    for (const [databases, value] of [
      [mine, 'mine'],
      [theirs, 'theirs'],
    ] as const) {
      await databases.query(engine, 'CREATE TABLE note (body VARCHAR(20))');
      await databases.query(engine, `INSERT INTO note VALUES ('${value}')`);
    }
    expect(await mine.query(engine, 'SELECT body FROM note')).toEqual([{ body: 'mine' }]);
    expect(await theirs.query(engine, 'SELECT body FROM note')).toEqual([{ body: 'theirs' }]);
  });

  it.each(ENGINES)('are gone on %s once dropped', async (engine) => {
    const gone = await createWorkerDatabases(index, 'dropped');
    await gone.query(engine, 'CREATE TABLE note (body VARCHAR(20))');
    await gone.drop();
    await expect(gone.query(engine, 'SELECT body FROM note')).rejects.toThrow();
    if (engine === 'sqlite') expect(existsSync(gone.sqlite.file)).toBe(false);
  });

  it('say how to start the engines when one is not running, and leave nothing behind', async () => {
    const servers = { ...SERVERS, postgresql: { ...SERVERS.postgresql, port: 1 } };
    await expect(createWorkerDatabases(index, 'partial', servers)).rejects.toThrow(
      /PostgreSQL test engine at 127\.0\.0\.1:1\. Start the test engines with `pnpm engines:up`/,
    );
    const left = `SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'e2e_w${index}_partial'`;
    expect(await mine.query('mysql', left)).toEqual([]);
    expect(await mine.query('mariadb', left)).toEqual([]);
  });
});
