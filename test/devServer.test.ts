import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memorySecrets } from '@agentable/server';
import { AGENTABLE_STORE, API_PATHS, TOKEN_HEADER, TOKEN_QUERY_PARAM } from '@agentable/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDevServer, type DevServer } from '../scripts/devServer.ts';

describe('dev server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentable-dev-'));
  const asked: string[] = [];
  const options = {
    dataDir: join(dir, 'data'),
    homeDir: dir,
    store: AGENTABLE_STORE,
    secrets: memorySecrets(),
    pick: async (kind: string) => (asked.push(kind), `/picked/${kind}`),
  };
  let dev: DevServer;
  let url: URL;
  let token: string;

  beforeAll(async () => {
    dev = await startDevServer(options);
    url = new URL(dev.url);
    token = url.searchParams.get(TOKEN_QUERY_PARAM)!;
  }, 30_000);

  afterAll(async () => {
    await dev.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const api = (headers: Record<string, string>) => fetch(new URL(API_PATHS.info, url), { headers });

  it('binds 127.0.0.1 on a port of its own and serves the page', async () => {
    expect(url.hostname).toBe('127.0.0.1');
    expect(dev.address.address).toBe('127.0.0.1');
    expect(await (await fetch(url)).text()).toContain('<div id="root">');
  });

  it('answers the API with the token from its URL', async () => {
    expect((await api({ [TOKEN_HEADER]: token, origin: url.origin })).status).toBe(200);
  });

  it('refuses the API without the token or from a foreign Origin', async () => {
    expect((await api({})).status).toBe(401);
    expect((await api({ [TOKEN_HEADER]: token, origin: 'https://evil.example' })).status).toBe(403);
  });

  const pick = (kind: string, headers: Record<string, string>) =>
    fetch(new URL(`/dev/pick/${kind}`, url), { method: 'POST', headers });

  it('opens the OS dialog for its own page, and gives the page the bridge to ask for it', async () => {
    const res = await pick('folder', { [TOKEN_HEADER]: token, origin: url.origin });
    expect(await res.json()).toEqual({ path: '/picked/folder' });
    expect(await (await fetch(url)).text()).toContain('window.agentableDesktop');
  });

  it('opens no dialog without the token, from a foreign or missing Origin, or by GET', async () => {
    asked.length = 0;
    expect((await pick('file', { origin: url.origin })).status).toBe(403);
    expect((await pick('file', { [TOKEN_HEADER]: token, origin: 'https://evil.example' })).status).toBe(403);
    expect((await pick('file', { [TOKEN_HEADER]: token })).status).toBe(403);
    await fetch(new URL('/dev/pick/file', url), { headers: { [TOKEN_HEADER]: token, origin: url.origin } });
    expect(asked).toEqual([]);
  });

  it('makes a new random token on each launch', async () => {
    const other = await startDevServer(options);
    const otherToken = new URL(other.url).searchParams.get(TOKEN_QUERY_PARAM);
    await other.close();
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(otherToken).not.toBe(token);
  }, 30_000);
});
