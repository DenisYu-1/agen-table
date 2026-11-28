import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

const folders = { dataDir: '/nowhere/data', homeDir: '/nowhere/home' };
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

  it('refuses to start with an empty token', () => {
    expect(() => createHandler({ ...folders, token: '' })).toThrow();
  });

  // There is no default: only the caller decides which folders are touched.
  it.each(['dataDir', 'homeDir'])('refuses to start without a %s', (option) => {
    expect(() => createHandler({ ...folders, token: 'secret', [option]: '' })).toThrow(option);
  });
});
