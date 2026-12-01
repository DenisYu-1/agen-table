import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type HomeState } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

const sqlite = { name: 'Blog', engine: 'sqlite', file: '/data/blog.sqlite' };

describe('Home page choices', () => {
  let root: string;
  let dataDir: string;
  let project: string;
  const running: { handler: Handler; server: Server }[] = [];

  /** One launch of the server on the data folder. */
  async function launch() {
    const handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: memorySecrets(),
    });
    const server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    running.push({ handler, server });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    return {
      send,
      home: async () => (await send('GET', API_PATHS.home)).body as HomeState,
      change: (body: unknown) => send('PUT', API_PATHS.home, body),
    };
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-home-'));
    dataDir = join(root, 'data');
    project = join(root, 'shop');
    mkdirSync(project);
  });

  afterEach(async () => {
    for (const { handler, server } of running.splice(0)) {
      server.close();
      await handler.close();
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('starts with cards and nothing pinned or tested, and names the files', async () => {
    const api = await launch();
    expect(await api.home()).toEqual({
      layout: 'cards',
      connections: [],
      personalFile: join(dataDir, 'connections.json'),
      projectFile: '.test/datasources.json',
    });
  });

  it('keeps the layout, pins and last tests in the data folder across launches', async () => {
    const first = await launch();
    await first.change({ layout: 'list' });
    await first.change({ connection: { id: 'a' }, pinned: true });
    // The same id in a Project is another Connection.
    await first.change({ connection: { id: 'a', project }, tested: true, serverVersion: '8.0.36' });

    const state = await (await launch()).home();
    expect(state.layout).toBe('list');
    expect(state.connections).toEqual([
      { id: 'a', pinned: true },
      { id: 'a', project, testedAt: expect.stringMatching(/^\d{4}-.*Z$/), serverVersion: '8.0.36' },
    ]);
  });

  it('unpins, and a test without a version forgets the earlier one', async () => {
    const api = await launch();
    await api.change({ connection: { id: 'a' }, pinned: true });
    await api.change({ connection: { id: 'a' }, tested: true, serverVersion: '8.0.36' });
    await api.change({ connection: { id: 'a' }, pinned: false });
    await api.change({ connection: { id: 'a' }, tested: true });
    expect((await api.home()).connections).toEqual([{ id: 'a', testedAt: expect.any(String) }]);
  });

  it('never writes them into a Project file, and a Connection keeps them when it is moved', async () => {
    const api = await launch();
    await api.send('POST', API_PATHS.projects, { path: project });
    const { body } = await api.send('POST', API_PATHS.connections, sqlite);
    const { id } = body as { id: string };
    await api.change({ connection: { id }, pinned: true });

    await api.send('PUT', `${API_PATHS.connections}/${id}`, { ...sqlite, project });
    expect((await api.home()).connections).toEqual([{ id, project, pinned: true }]);
    await api.change({ connection: { id, project }, tested: true });

    const committed = readFileSync(join(project, '.test', 'datasources.json'), 'utf8');
    expect(committed).not.toMatch(/pinned|testedAt|layout/);
  });

  it('refuses what is not a change', async () => {
    const api = await launch();
    expect((await api.change({ layout: 'grid' })).status).toBe(400);
    expect((await api.change({ connection: {}, pinned: true })).status).toBe(400);
    expect((await api.change({ connection: { id: 'a' }, pinned: 'yes please' })).status).toBe(400);
  });

  it('does not overwrite a file a newer version wrote', async () => {
    const file = join(dataDir, 'home.json');
    mkdirSync(dataDir);
    writeFileSync(file, '{ "version": 2, "layout": "list" }');
    const api = await launch();
    expect((await api.change({ layout: 'cards' })).status).toBe(409);
    expect(readFileSync(file, 'utf8')).toBe('{ "version": 2, "layout": "list" }');
  });
});
