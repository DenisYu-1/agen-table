import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, type Handler } from '../src/index.ts';

describe('settings', () => {
  let root: string;
  let dataDir: string;
  let file: string;
  const running: { handler: Handler; server: Server }[] = [];

  /** One launch of the server on the data folder; returns a client for its settings. */
  async function launch() {
    const handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
    });
    const server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    running.push({ handler, server });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_PATHS.settings}`;
    return {
      read: async () => (await fetch(url, { headers: { [TOKEN_HEADER]: 'secret' } })).json(),
      save: (body: unknown) =>
        fetch(url, {
          method: 'PUT',
          headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
    };
  }

  async function stop() {
    for (const { handler, server } of running.splice(0)) {
      server.close();
      await handler.close();
    }
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-settings-'));
    // Not created yet, as on a first launch.
    dataDir = join(root, 'data');
    file = join(dataDir, 'settings.json');
  });

  afterEach(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });

  const onDisk = () => JSON.parse(readFileSync(file, 'utf8'));

  it('follows the system until a theme is chosen, without writing a file', async () => {
    const api = await launch();
    expect(await api.read()).toEqual({ theme: 'system' });
    expect(existsSync(file)).toBe(false);
  });

  it('saves the theme with a version in the data folder, and it survives a restart', async () => {
    const res = await (await launch()).save({ theme: 'dark' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ theme: 'dark' });
    expect(onDisk()).toEqual({ version: 1, theme: 'dark' });

    await stop();
    expect(await (await launch()).read()).toEqual({ theme: 'dark' });
  });

  it('creates a data folder that only its owner can open', async () => {
    await (await launch()).save({ theme: 'dark' });
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
  });

  const write = (text: string) => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, text);
  };

  it('does not overwrite a file written by a newer version', async () => {
    const newer = '{"version":2,"theme":"dark","somethingNew":true}';
    write(newer);
    const api = await launch();
    expect(await api.read()).toEqual({ theme: 'dark' });

    const res = await api.save({ theme: 'light' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ message: expect.stringContaining('newer version') });
    expect(readFileSync(file, 'utf8')).toBe(newer);
  });

  it('keeps what it does not know about in a file of its own version', async () => {
    write('{"version":1,"theme":"dark","other":true}');
    await (await launch()).save({ theme: 'light' });
    expect(onDisk()).toEqual({ version: 1, theme: 'light', other: true });
  });

  it.each(['not json', 'null', ''])('starts from the defaults when the file holds %j', async (damaged) => {
    write(damaged);
    const api = await launch();
    expect(await api.read()).toEqual({ theme: 'system' });
    expect((await api.save({ theme: 'dark' })).status).toBe(200);
    expect(onDisk()).toEqual({ version: 1, theme: 'dark' });
  });

  it.each([{ theme: 'sepia' }, {}])('refuses to save %j', async (body) => {
    expect((await (await launch()).save(body)).status).toBe(400);
    expect(existsSync(file)).toBe(false);
  });
});
