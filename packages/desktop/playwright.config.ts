import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // Apart from the browser suite's folders, so that neither run empties the other's.
  outputDir: 'test-results',
  // Each test launches an app of its own with temp folders.
  fullyParallel: true,
  workers: 2,
  forbidOnly: !!process.env.CI,
});
