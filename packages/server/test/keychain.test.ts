import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHandler } from '../src/index.ts';

// The OS keychain is the user's own: this stands in for the library that reaches it.
const keychain = vi.hoisted(() => ({ entries: new Map<string, Uint8Array>(), options: [] as unknown[] }));
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    private at: string;
    constructor(service: string, account: string, options: unknown) {
      this.at = `${service} ${account}`;
      keychain.options.push(options);
    }
    getSecret = async () => keychain.entries.get(this.at) ?? null;
    setSecret = async (secret: Uint8Array) => void keychain.entries.set(this.at, secret);
    deleteCredential = async () => keychain.entries.delete(this.at);
  },
}));

describe('the secrets of a handler given none', () => {
  it("are in the OS keychain, under a service of this Store's own", async () => {
    const root = mkdtempSync(join(tmpdir(), 'agentable-keychain-'));
    const handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: root,
      store: { id: 'somewhere', label: 'Somewhere', projectFolder: '.somewhere' },
    });
    const server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(async () => {
      server.close();
      await handler.close();
      rmSync(root, { recursive: true, force: true });
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_PATHS.connections}`;
    const headers = { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' };
    const body = JSON.stringify({ name: 'Shop', engine: 'mysql', host: 'db', port: 3306, password: 'pässword' });

    const { id } = (await (await fetch(url, { method: 'POST', headers, body })).json()) as { id: string };

    const [[at, secret]] = [...keychain.entries] as [[string, Uint8Array]];
    expect(at).toBe(`agentable:somewhere ${id}:password`);
    expect(JSON.parse(Buffer.from(secret).toString())).toEqual({ password: 'pässword', host: 'db', port: 3306, tlsMode: 'prefer' });
    // Linux would otherwise keep it in the kernel, and forget it at the next boot, without saying so.
    expect(keychain.options).toContainEqual({ linux: { store: 'secret-service' } });

    await fetch(`${url}/${id}`, { method: 'DELETE', headers: { [TOKEN_HEADER]: 'secret' } });
    expect(keychain.entries.size).toBe(0);
  });
});
