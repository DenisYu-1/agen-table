import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type HandlerOptions } from '../src/index.ts';

/** What an Embedding host sets: its own metadata folder inside the Project, and no Cross-check at launch. */
describe('Embedding host options', () => {
  const opened: { close(): Promise<void> }[] = [];
  let root: string;

  afterEach(async () => {
    await Promise.all(opened.splice(0).map((one) => one.close()));
    rmSync(root, { recursive: true, force: true });
  });

  async function start(more: Partial<HandlerOptions> = {}) {
    root = mkdtempSync(join(tmpdir(), 'agentable-embedding-'));
    const dataDir = join(root, 'data');
    const project = join(root, 'shop');
    for (const folder of [dataDir, project, join(root, 'home')]) mkdirSync(folder);
    const handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: join(root, 'home'),
      store: { id: 'host', label: 'A host', projectFolder: '.host/modules/database' },
      secrets: memorySecrets(),
      ...more,
    });
    const server: Server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    opened.push({ close: async () => void server.close() }, handler);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    return { project, dataDir, send };
  }

  it('keeps Project connections and Saved queries under a relative project folder', async () => {
    const { project, send } = await start();
    await send('POST', API_PATHS.projects, { path: project });

    const created = await send('POST', API_PATHS.connections, {
      name: 'Shop',
      engine: 'sqlite',
      file: 'shop.db',
      project,
    });
    expect(created.status).toBe(200);
    const saved = JSON.parse(readFileSync(join(project, '.host/modules/database/datasources.json'), 'utf8'));
    expect(saved.connections.map(({ name }: { name: string }) => name)).toEqual(['Shop']);

    expect((await send('POST', API_PATHS.savedQueries, { name: 'all', text: 'SELECT 1;', project })).status).toBe(200);
    expect(readFileSync(join(project, '.host/modules/database/queries/all.sql'), 'utf8')).toBe('SELECT 1;');
  });

  it('does not follow a link on the way to the project folder', async () => {
    const { project, send } = await start();
    await send('POST', API_PATHS.projects, { path: project });
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(project, '.host'));

    const saved = await send('POST', API_PATHS.savedQueries, { name: 'all', text: 'SELECT 1;', project });
    expect(saved.status).toBe(409);
    expect(existsSync(join(elsewhere, 'modules'))).toBe(false);
  });

  it.each(['../elsewhere', '.host/../..', '/etc/host', '.host//database', '.host/', '.', 'a\\b'])(
    'refuses the project folder %s',
    (projectFolder) => {
      const folders = { dataDir: '/nowhere/data', homeDir: '/nowhere/home' };
      expect(() =>
        createHandler({ token: 'secret', ...folders, store: { id: 'host', label: 'A host', projectFolder } }),
      ).toThrow('store.projectFolder');
    },
  );

  it('opens only the Project folders the host allows', async () => {
    const asked: string[] = [];
    const { project, send } = await start({
      allowProject: async (folder) => {
        asked.push(folder);
        return folder === project;
      },
    });
    const other = join(root, 'other');
    mkdirSync(other);

    const refused = await send('POST', API_PATHS.projects, { path: other });
    expect(refused.status).toBe(403);
    expect(existsSync(join(other, '.host'))).toBe(false);
    expect((await send('GET', API_PATHS.connections)).body.projects).toEqual([]);

    expect((await send('POST', API_PATHS.projects, { path: project })).status).toBe(200);
    expect(asked).toEqual([other, project]);
  });

  it('offers the Cross-check at launch unless told not to', async () => {
    expect((await (await start()).send('GET', API_PATHS.info)).body.launchCrossCheck).toBeUndefined();
    await Promise.all(opened.splice(0).map((one) => one.close()));
    rmSync(root, { recursive: true, force: true });
    expect((await (await start({ launchCrossCheck: false })).send('GET', API_PATHS.info)).body).toMatchObject({
      launchCrossCheck: false,
    });
  });
});
