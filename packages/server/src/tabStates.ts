import { join } from 'node:path';
import type { TabStates } from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { httpError, versionedFile } from './jsonFile.ts';

const VERSION = 1;

/** All sessions together: a Console may hold a pasted dump. */
const MAX_BYTES = 32 * 1024 * 1024;

interface Data {
  version: number;
  sessions: Record<string, TabStates['tabs']>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isData = ({ sessions }: Partial<Data>) =>
  isObject(sessions) && Object.values(sessions).every((tabs) => isObject(tabs) && Object.values(tabs).every(isObject));

type Query = { Querystring: { session?: string; tab?: string } };

/** Both names a request must have. */
function named({ session, tab }: Query['Querystring'], needsTab: boolean) {
  if (!session) throw httpError(400, 'session is needed');
  if (needsTab && !tab) throw httpError(400, 'tab is needed');
  return { session, tab: tab ?? '' };
}

/**
 * `<dataDir>/tab-states.json`: `{ "version": 1, "sessions": { <session>: { <tab>: {...} } } }`. Kept by the
 * server, as the open Consoles are, because a page's own storage belongs to its Origin.
 */
export function tabStateRoutes(app: FastifyInstance, path: string, dataDir: string) {
  const file = versionedFile<Data>(
    join(dataDir, 'tab-states.json'),
    () => ({ version: VERSION, sessions: {} }),
    isData,
    MAX_BYTES + 5_000_000,
  );
  /** Read first: a file that cannot be read is left as it is. */
  const change = (session: string, tabs: (now: TabStates['tabs']) => TabStates['tabs']) => {
    const data = file.read();
    const next = tabs(data.sessions[session] ?? {});
    const sessions = { ...data.sessions, [session]: next };
    if (!Object.keys(next).length) delete sessions[session];
    file.write({ ...data, sessions });
    return {};
  };

  app.get<Query>(path, async (req): Promise<TabStates> => {
    const { session } = named(req.query, false);
    return { tabs: file.read().sessions[session] ?? {} };
  });
  app.put<Query & { Body: Record<string, unknown> }>(
    path,
    { schema: { body: { type: 'object' } }, bodyLimit: MAX_BYTES },
    async (req) => {
      const { session, tab } = named(req.query, true);
      return change(session, (tabs) => ({ ...tabs, [tab]: req.body }));
    },
  );
  app.delete<Query>(path, async (req) => {
    const { session, tab } = named(req.query, true);
    return change(session, (tabs) => Object.fromEntries(Object.entries(tabs).filter(([id]) => id !== tab)));
  });
}
