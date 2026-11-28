import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { createHandler, launchToken, memorySecrets, type Handler } from '../src/index.ts';

const folders = {
  dataDir: '/nowhere/data',
  homeDir: '/nowhere/home',
  store: { id: 'host', label: 'The host', projectFolder: '.host' },
};
const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));

describe('createHandler', () => {
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    handler = createHandler({ token: 'secret', ...folders, secrets: memorySecrets() });
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await handler.close();
    server.close();
  });

  const get = (path: string, headers: Record<string, string> = { [TOKEN_HEADER]: 'secret' }) =>
    fetch(origin + path, { headers });

  it('answers the name and version', async () => {
    const res = await get(API_PATHS.info);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: 'Agentable', version });
  });

  it.each([
    ['without a token', {} as Record<string, string>],
    ['with a wrong token of the same length', { [TOKEN_HEADER]: 'sekret' }],
    ['with a wrong token of another length', { [TOKEN_HEADER]: 'secret2' }],
  ])('refuses a request %s', async (_name, headers) => {
    expect((await get(API_PATHS.info, headers)).status).toBe(401);
  });

  it('refuses an unknown API path without a token, so paths cannot be probed', async () => {
    expect((await get('/api/nothing', {})).status).toBe(401);
  });

  it.each(['https://evil.example', 'http://127.0.0.1:1', 'null'])('refuses the foreign Origin %s', async (foreign) => {
    expect((await get(API_PATHS.info, { [TOKEN_HEADER]: 'secret', origin: foreign })).status).toBe(403);
  });

  it('accepts its own Origin', async () => {
    expect((await get(API_PATHS.info, { [TOKEN_HEADER]: 'secret', origin })).status).toBe(200);
  });

  it('passes a path outside the API to next', async () => {
    const host = createServer((req, res) => handler(req, res, () => res.end('from the host')));
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
    const res = await fetch(`http://127.0.0.1:${(host.address() as AddressInfo).port}/index.html`);
    expect(await res.text()).toBe('from the host');
    host.close();
  });

  it('answers 404 outside the API when there is no next', async () => {
    expect((await get('/index.html')).status).toBe(404);
  });

  /** A host's own `node:http` server: the handler lives under `/embedded`, the rest is the host's. */
  async function host(options: { origin?: string } = {}) {
    const dataDir = mkdtempSync(join(tmpdir(), 'agentable-host-'));
    const mounted = createHandler({ token: 'secret', ...folders, ...options, dataDir });
    const server = createServer((req, res) => {
      if (!req.url!.startsWith('/embedded/')) return void res.end('from the host');
      req.url = req.url!.slice('/embedded'.length);
      mounted(req, res, () => res.end(`left to the host: ${req.url}`));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(async () => {
      server.close();
      await mounted.close();
      rmSync(dataDir, { recursive: true, force: true });
    });
    const own = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { own, call: (path: string, init: RequestInit = {}) =>
      fetch(own + path, { ...init, headers: { [TOKEN_HEADER]: 'secret', ...init.headers } }) };
  }

  it('works mounted under a path prefix of a plain node:http server', async () => {
    const { call } = await host();
    expect(await (await call(`/embedded${API_PATHS.info}`)).json()).toEqual({ name: 'Agentable', version });
    const saved = await call(`/embedded${API_PATHS.settings}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ theme: 'dark' }),
    });
    expect(saved.status).toBe(200);
    expect(await (await call(`/embedded${API_PATHS.settings}?again=1`)).json()).toEqual({ theme: 'dark' });
    expect((await call(`/embedded${API_PATHS.info}`, { headers: { [TOKEN_HEADER]: 'wrong' } })).status).toBe(401);
    expect(await (await call('/embedded/page.html')).text()).toBe('left to the host: /page.html');
    // Not under the prefix: the handler never sees it.
    expect(await (await call(API_PATHS.info)).text()).toBe('from the host');
  });

  it('accepts the Origin the host names instead of its own, and still asks for the token', async () => {
    const { own, call } = await host({ origin: 'https://tool.example' });
    const info = `/embedded${API_PATHS.info}`;
    expect((await call(info, { headers: { origin: 'https://tool.example' } })).status).toBe(200);
    expect((await call(info)).status).toBe(200);
    expect((await call(info, { headers: { origin: own } })).status).toBe(403);
    expect((await call(info, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    const noToken = await call(info, { headers: { origin: 'https://tool.example', [TOKEN_HEADER]: '' } });
    expect(noToken.status).toBe(401);
  });

  // Written any other way it would never equal what a browser sends.
  it.each(['', 'null', 'https://tool.example/', 'tool.example'])('refuses to start with the origin %j', (origin) => {
    expect(() => createHandler({ ...folders, token: 'secret', origin })).toThrow('origin');
  });

  it.each([
    ['store', undefined],
    ['store.id', { ...folders.store, id: '' }],
    ['store.label', { ...folders.store, label: '' }],
    ['store.projectFolder', { ...folders.store, projectFolder: '' }],
    ['store.projectFolder', { ...folders.store, projectFolder: '../elsewhere' }],
    ['store.projectFolder', { ...folders.store, projectFolder: '..' }],
  ])('refuses to start without a usable %s', (name, store) => {
    expect(() => createHandler({ ...folders, token: 'secret', store: store as typeof folders.store })).toThrow(name);
  });

  it('has launch tokens too long to guess, and never the same twice', () => {
    expect(launchToken().length).toBeGreaterThanOrEqual(32);
    expect(launchToken()).not.toBe(launchToken());
  });

  it('refuses to start with an empty token', () => {
    expect(() => createHandler({ ...folders, token: '' })).toThrow();
  });

  // There is no default: only the caller decides which folders are touched.
  it.each(['dataDir', 'homeDir'])('refuses to start without a %s', (option) => {
    expect(() => createHandler({ ...folders, token: 'secret', [option]: '' })).toThrow(option);
  });
});
