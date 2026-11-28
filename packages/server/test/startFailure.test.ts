import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHandler, memorySecrets } from '../src/index.ts';

// No option of createHandler can make Fastify fail to start, so Fastify itself is made to.
vi.mock('fastify', async (original) => {
  const { default: fastify } = await original<typeof import('fastify')>();
  return {
    default: () => Object.assign(fastify(), { ready: () => Promise.reject(new Error('did not start')) }),
  };
});

const options = {
  token: 'secret',
  dataDir: '/nowhere/data',
  homeDir: '/nowhere/home',
  store: { id: 'host', label: 'The host', projectFolder: '.host' },
  secrets: memorySecrets(),
};

describe('a handler whose server did not start', () => {
  async function request(server: Server) {
    onTestFinished(() => void server.close());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_PATHS.info}`;
    return fetch(url, { headers: { [TOKEN_HEADER]: 'secret' }, signal: AbortSignal.timeout(2000) });
  }

  it('answers 500 when there is no next', async () => {
    const handler = createHandler(options);
    expect((await request(createServer((req, res) => handler(req, res)))).status).toBe(500);
  });

  it('gives the error to next', async () => {
    const handler = createHandler(options);
    const server = createServer((req, res) =>
      handler(req, res, (error) => res.writeHead(502).end((error as Error).message)),
    );
    const res = await request(server);
    expect([res.status, await res.text()]).toEqual([502, 'did not start']);
  });
});
