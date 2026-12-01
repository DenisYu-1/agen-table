import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type OpenConsoles } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('open Console tabs', () => {
  let root: string;
  let handler: Handler;
  let server: Server;
  let origin: string;

  /** A server over the same folders as any started before it. */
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

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-open-consoles-'));
    await start();
  });
  afterEach(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });

  async function call(method = 'GET', body?: unknown) {
    const res = await fetch(origin + API_PATHS.consoleTabs, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as OpenConsoles & { message?: string } };
  }
  const file = () => join(root, 'data', 'consoles.json');

  const two: OpenConsoles = {
    tabs: [
      { connection: { id: 'b' }, title: 'console 2', text: "SELECT 'two';\n" },
      { connection: { id: 'a', project: '/work/shop' }, title: 'late', text: '', saved: { name: 'late' } },
    ],
    active: 1,
  };

  it('has none to begin with', async () => {
    expect(await call()).toEqual({ status: 200, body: { tabs: [] } });
  });

  it('keeps them, in their order, across a restart, whether or not their Connections are there', async () => {
    expect((await call('PUT', two)).status).toBe(200);
    await stop();
    await start();
    expect((await call()).body).toEqual(two);

    expect((await call('PUT', { tabs: [] })).status).toBe(200);
    expect((await call()).body).toEqual({ tabs: [] });
  });

  it('keeps a text larger than other files of ours may be', async () => {
    const text = '-- dump\n'.repeat(1_000_000);
    const dump = { tabs: [{ connection: { id: 'a' }, title: 'console', text }], active: 0 };
    expect((await call('PUT', dump)).status).toBe(200);
    expect((await call()).body.tabs[0]!.text).toBe(text);
  });

  it('refuses what is not a list of tabs, and keeps what it has', async () => {
    await call('PUT', two);
    const [tab] = two.tabs;
    for (const wrong of [
      {},
      { tabs: 'none' },
      { tabs: [null] },
      { tabs: [{ ...tab, text: 1 }] },
      { tabs: [{ ...tab, title: undefined }] },
      { tabs: [{ ...tab, connection: {} }] },
      { tabs: [{ ...tab, connection: { id: 'a', project: 1 } }] },
      { tabs: [{ ...tab, saved: null }] },
      { tabs: [{ ...tab, saved: {} }] },
      { tabs: [{ ...tab, saved: { name: 'late', project: 1 } }] },
      { tabs: [tab], active: 'first' },
    ]) {
      expect((await call('PUT', wrong)).status, JSON.stringify(wrong)).toBe(400);
    }
    expect((await call()).body).toEqual(two);
  });

  it('leaves a file it cannot read as it is', async () => {
    mkdirSync(join(root, 'data'), { recursive: true });
    for (const content of ['{ half', '{"version": 99, "tabs": []}']) {
      writeFileSync(file(), content);
      expect((await call('PUT', two)).status).toBe(409);
      expect(readFileSync(file(), 'utf8')).toBe(content);
    }
    writeFileSync(file(), '{ half');
    const read = await call();
    expect(read.status).toBe(409);
    expect(read.body.message).toContain('consoles.json');
  });
});
