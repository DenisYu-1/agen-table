import { readFileSync } from 'node:fs';
import { expect, test } from './fixtures.ts';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test("the page gets the name and version from its worker's server", async ({ page, server }) => {
  await page.goto(server.url);
  await expect(page.getByText(`Agentable ${version}`)).toBeVisible();
});

test("the app's own page keeps the design's smallest size in a smaller window", async ({ page, server }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await page.goto(server.url);
  await expect(page.getByText(`Agentable ${version}`)).toBeVisible();
  expect(await page.locator('.agentable').boundingBox()).toMatchObject({ width: 1120, height: 760 });
  const footer = await page.locator('.agentable .statusbar').boundingBox();
  expect(footer!.y + footer!.height).toBe(760);
});
