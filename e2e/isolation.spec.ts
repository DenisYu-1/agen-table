import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './fixtures.ts';

test('runs with a throwaway home folder, so ~/.agentable/ is out of reach', () => {
  // userInfo() reads the account database, homedir() reads HOME.
  expect(homedir()).not.toBe(userInfo().homedir);
});

// Each of the two waits for the other, so they pass only when they run at the same time.
for (const [self, peer] of [
  ['first', 'second'],
  ['second', 'first'],
] as const) {
  test(`the ${self} of two specs running at once shares nothing with the other`, async ({ server }, testInfo) => {
    test.skip(testInfo.config.workers < 2, 'needs two workers');
    // Playwright empties the output folder when a run starts, so nothing here is left from an earlier one.
    const dir = join(testInfo.project.outputDir, 'rendezvous');
    const file = (name: string) => join(dir, `${name}-${testInfo.repeatEachIndex}.json`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file(self)}.part`, JSON.stringify(server));
    renameSync(`${file(self)}.part`, file(self));

    await expect.poll(() => existsSync(file(peer)), { timeout: 20_000 }).toBe(true);
    const other = JSON.parse(readFileSync(file(peer), 'utf8')) as typeof server;

    for (const key of ['origin', 'token', 'dataDir', 'homeDir'] as const) expect(other[key]).not.toBe(server[key]);
  });
}
