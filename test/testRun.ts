import { randomBytes } from 'node:crypto';

/** Vitest and Playwright global setup: names this run, so its test databases differ from any other run's. */
export default function testRun(): void {
  process.env.AGENTABLE_TEST_RUN = randomBytes(4).toString('hex');
}
