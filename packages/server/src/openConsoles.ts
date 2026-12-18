import { join } from 'node:path';
import type { OpenConsole, OpenConsoles } from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { httpError, versionedFile } from './jsonFile.ts';

const VERSION = 1;

/** All tabs together: each may hold a pasted dump. */
const MAX_BYTES = 32 * 1024 * 1024;

type Data = OpenConsoles & { version: number };

const isText = (value: unknown) => typeof value === 'string';
const isOptionalText = (value: unknown) => value === undefined || isText(value);

function isTab(value: unknown): value is OpenConsole {
  const tab = (value ?? {}) as Partial<OpenConsole>;
  const { id, project } = tab.connection ?? {};
  const { saved } = tab;
  const from = saved === undefined || (isText(saved?.name) && isOptionalText(saved.project));
  const mode = tab.manual === undefined || typeof tab.manual === 'boolean';
  const where = isOptionalText(project) && isOptionalText(tab.database);
  return isText(tab.title) && isText(tab.text) && isText(id) && where && from && mode;
}

const isOpenConsoles = ({ tabs, active }: Partial<OpenConsoles>) =>
  Array.isArray(tabs) && tabs.every(isTab) && (active === undefined || Number.isInteger(active));

/**
 * The open Console tabs, in `<dataDir>/consoles.json`: `{ "version": 1, "tabs": [...], "active": 0 }`. Kept
 * by the server because a page's own storage belongs to its Origin, whose port changes with each start.
 */
export function openConsoleRoutes(app: FastifyInstance, path: string, dataDir: string) {
  const file = versionedFile<Data>(
    join(dataDir, 'consoles.json'),
    () => ({ version: VERSION, tabs: [] }),
    isOpenConsoles,
    // Written indented, it is a little larger than the body that brought it.
    MAX_BYTES + 5_000_000,
  );

  app.get(path, async (): Promise<OpenConsoles> => {
    const { tabs, active } = file.read();
    return { tabs, active };
  });
  app.put<{ Body: Partial<OpenConsoles> }>(
    path,
    { schema: { body: { type: 'object' } }, bodyLimit: MAX_BYTES },
    async (req) => {
      if (!isOpenConsoles(req.body)) throw httpError(400, 'tabs must be a list of Console tabs');
      const { tabs, active } = req.body as OpenConsoles;
      // Read first: a file that cannot be read is left as it is.
      file.write({ ...file.read(), tabs, active });
      return {};
    },
  );
}
