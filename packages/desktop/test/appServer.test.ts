import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENTABLE_STORE, API_PATHS, TOKEN_HEADER, TOKEN_QUERY_PARAM } from '@agentable/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startAppServer, type AppServer } from '../src/appServer.ts';

describe("the Desktop app's server", () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentable-desktop-'));
  const options = { dataDir: join(dir, 'data'), homeDir: dir, store: AGENTABLE_STORE, pageDir: join(dir, 'page') };
  let server: AppServer;
  let url: URL;
  let token: string;

  beforeAll(async () => {
    mkdirSync(options.pageDir);
    writeFileSync(join(options.pageDir, 'index.html'), '<div id="root"></div>');
    server = await startAppServer(options);
    url = new URL(server.url);
    token = url.searchParams.get(TOKEN_QUERY_PARAM)!;
  });

  afterAll(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const api = (headers: Record<string, string>) => fetch(new URL(API_PATHS.info, url), { headers });

  it('serves the page on 127.0.0.1', async () => {
    expect(url.hostname).toBe('127.0.0.1');
    expect(await (await fetch(url)).text()).toContain('<div id="root">');
  });

  it('answers the API with the token from its URL, and not without it or from a foreign Origin', async () => {
    expect((await api({ [TOKEN_HEADER]: token, origin: url.origin })).status).toBe(200);
    expect((await api({})).status).toBe(401);
    expect((await api({ [TOKEN_HEADER]: token, origin: 'https://evil.example' })).status).toBe(403);
  });

  it('lets the page load and call only what it serves itself', async () => {
    const policy = (await fetch(url)).headers.get('content-security-policy');
    expect(policy?.split('; ')).toEqual(
      expect.arrayContaining(["default-src 'none'", "script-src 'self'", "connect-src 'self'"]),
    );
    expect(policy).not.toMatch(/unsafe-|https?:|\*/);
  });

  it('serves nothing from outside the page folder', async () => {
    writeFileSync(join(dir, 'outside.txt'), 'outside');
    const res = await fetch(`${url.origin}/..%2Foutside.txt`);
    expect(res.status).toBe(404);
  });

  it('takes a port and a token of its own on each launch, and close() stops it', async () => {
    const other = await startAppServer(options);
    const otherUrl = new URL(other.url);
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(otherUrl.searchParams.get(TOKEN_QUERY_PARAM)).not.toBe(token);
    expect(otherUrl.port).not.toBe(url.port);

    await fetch(otherUrl); // leaves a kept-alive connection behind
    await other.close();
    await expect(fetch(otherUrl)).rejects.toThrow();
  });
});
