import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import suite from '../playwright.config.ts';
import { ENGINES } from '../test/engines.ts';
import { expect, test } from './fixtures.ts';

// One test per worker. Each waits until all of them hold their rows, so each runs on a worker of its own.
const count = Number(suite.workers);

for (let n = 1; n <= count; n++) {
  test(`worker ${n} of ${count} writes and reads its own database on every Engine`, async ({ databases }, testInfo) => {
    const { workerIndex, config, project, repeatEachIndex } = testInfo;
    expect(databases.name).toMatch(new RegExp(`^e2e_w${workerIndex}_[0-9a-f]{8}$`));
    // A table of this test's own: the worker, and so its database, may already have served another one.
    const table = `note_${n}_${repeatEachIndex}_${testInfo.retry}`;
    for (const engine of ENGINES) {
      await databases.query(engine, `CREATE TABLE ${table} (body VARCHAR(40))`);
      await databases.query(engine, `INSERT INTO ${table} VALUES ('${databases.name}')`);
    }

    // Playwright empties the output folder when a run starts, so nothing here is left from an earlier one.
    const dir = join(project.outputDir, `engines-${repeatEachIndex}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, String(n)), '');
    // With fewer workers than tests (`--workers` on the command line), only that many can be running at once.
    await expect.poll(() => readdirSync(dir).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(Math.min(count, config.workers));

    for (const engine of ENGINES) {
      expect(await databases.query(engine, `SELECT body FROM ${table}`)).toEqual([{ body: databases.name }]);
    }
  });
}
