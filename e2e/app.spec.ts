import { readFileSync } from 'node:fs';
import { expect, test } from './fixtures.ts';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test("the page gets the name and version from its worker's server", async ({ page, server }) => {
  await page.goto(server.url);
  await expect(page.getByText(`Agentable ${version}`)).toBeVisible();
});
