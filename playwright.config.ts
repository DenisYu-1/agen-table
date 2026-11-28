import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // Workers and the browsers they start get a throwaway HOME.
  globalSetup: ['./test/isolateHome.ts', './test/testRun.ts'],
  // Every worker has its own server (e2e/fixtures.ts), so the tests of one file may run side by side too.
  fullyParallel: true,
  // The one setting for the worker count, locally and in CI.
  workers: Number(process.env.AGENTABLE_E2E_WORKERS || 4),
  forbidOnly: !!process.env.CI,
  // Use the system Chrome; browsers are never downloaded.
  use: { channel: 'chrome', trace: 'retain-on-failure' },
});
