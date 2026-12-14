import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

/** What a host's Table tabs and Consoles hold, kept by session key and tab id across a restart. */
describe('tab states', () => {
  let root: string;
  let handler: Handler;
  let server: Server;
  let origin: string;

  async function start() {
    handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: memorySecrets(),
    });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  async function stop() {
    server.close();
    await handler.close();
  }
  async function send(method: string, query: Record<string, string>, body?: unknown) {
    const res = await fetch(`${origin}${API_PATHS.tabStates}?${new URLSearchParams(query)}`, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-tab-states-'));
    await start();
  });
  afterEach(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });

  it('has nothing for a session never seen', async () => {
    expect(await send('GET', { session: 'shop/PROJ-1' })).toEqual({ status: 200, body: { tabs: {} } });
  });

  it('keeps each tab of a session apart from other sessions, across a restart, until it is forgotten', async () => {
    const table = { where: "state = 'stuck'", orderBy: 'id DESC' };
    expect((await send('PUT', { session: 'shop/PROJ-1', tab: 'table:1' }, table)).status).toBe(200);
    await send('PUT', { session: 'shop/PROJ-1', tab: 'console:1' }, { text: 'SELECT 1' });
    await send('PUT', { session: 'shop/PROJ-2', tab: 'table:1' }, { where: '' });

    await stop();
    await start();
    expect((await send('GET', { session: 'shop/PROJ-1' })).body).toEqual({
      tabs: { 'table:1': table, 'console:1': { text: 'SELECT 1' } },
    });

    expect((await send('DELETE', { session: 'shop/PROJ-1', tab: 'table:1' })).status).toBe(200);
    expect((await send('GET', { session: 'shop/PROJ-1' })).body).toEqual({ tabs: { 'console:1': { text: 'SELECT 1' } } });
    expect((await send('GET', { session: 'shop/PROJ-2' })).body).toEqual({ tabs: { 'table:1': { where: '' } } });
  });

  it('refuses a request without a session or a tab', async () => {
    expect((await send('GET', {})).status).toBe(400);
    expect((await send('PUT', { session: 's' }, {})).status).toBe(400);
  });

  it('leaves a file it cannot read as it is', async () => {
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'data', 'tab-states.json'), 'not json');
    expect((await send('PUT', { session: 's', tab: 't' }, {})).status).toBe(409);
  });
});
