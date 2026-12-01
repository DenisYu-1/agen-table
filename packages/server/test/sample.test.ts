import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { API_PATHS, TOKEN_HEADER, type ConnectionList, type SavedConnection, type TestStep } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('The sample database', () => {
  let root: string;
  let file: string;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-sample-'));
    // Not there yet, and relative, as a host may give it.
    const dataDir = join(root, 'data');
    file = join(dataDir, 'sample-shop.sqlite');
    handler = createHandler({
      token: 'secret',
      dataDir: relative(process.cwd(), dataDir),
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: memorySecrets(),
    });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function send<T>(method: string, path: string, body?: unknown) {
    const res = await fetch(origin + path, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  }
  const open = () => send<SavedConnection>('POST', API_PATHS.sample);
  const saved = async () => (await send<ConnectionList>('GET', API_PATHS.connections)).connections;
  const inFile = (sql: string) => {
    const database = new DatabaseSync(file);
    try {
      return database.prepare(sql).all();
    } finally {
      database.close();
    }
  };

  it('is made in the data folder, with a Personal connection that works', async () => {
    const sample = await open();
    expect(sample).toMatchObject({ name: 'Sample shop', engine: 'sqlite', file });
    expect(await saved()).toEqual([sample]);
    const { steps } = await send<{ steps: TestStep[] }>('POST', API_PATHS.testConnection, { connection: sample });
    expect(steps).toMatchObject([
      { id: 'open', status: 'ok' },
      { id: 'version', status: 'ok' },
    ]);
    expect(inFile('SELECT COUNT(*) AS orders FROM orders')).toEqual([{ orders: 5 }]);
    expect(inFile('PRAGMA foreign_key_check')).toEqual([]);
  });

  it('is opened again as it was left', async () => {
    const first = await open();
    inFile('DELETE FROM order_items');
    expect((await open()).id).toBe(first.id);
    expect(await saved()).toHaveLength(1);
    expect(inFile('SELECT COUNT(*) AS items FROM order_items')).toEqual([{ items: 0 }]);
  });

  it('is made again when its file is gone', async () => {
    const first = await open();
    rmSync(file);
    expect((await open()).id).toBe(first.id);
    expect(existsSync(file)).toBe(true);
  });
});
