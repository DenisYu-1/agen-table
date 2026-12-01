import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('Saved queries', () => {
  let root: string;
  let dataDir: string;
  let project: string;
  let handler: Handler;
  let server: Server;
  let origin: string;

  async function send(method: string, path: string, body?: unknown) {
    const res = await fetch(origin + path, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }
  const save = (body: unknown) => send('POST', API_PATHS.savedQueries, body);
  const list = async () => (await send('GET', API_PATHS.savedQueries)).body;
  const read = (query: { name: string; project?: string }) =>
    send('GET', `${API_PATHS.savedQueries}?${new URLSearchParams({ ...query })}`);
  const openProject = () => send('POST', API_PATHS.projects, { path: project });

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-queries-'));
    dataDir = join(root, 'data');
    project = join(root, 'shop');
    for (const folder of [dataDir, project, join(root, 'home')]) mkdirSync(folder);
    handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: join(root, 'home'),
      // Not `.agentable`: the folder is the Store's to name.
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

  it('saves a query only for me as a .sql file in the data folder, lists it and reads it back', async () => {
    const text = "-- refunds that never left\nSELECT *\nFROM refunds\nWHERE state = 'stuck';\n";
    const file = join(dataDir, 'queries', 'stuck refunds.sql');

    expect(await save({ name: 'stuck refunds', text })).toEqual({ status: 200, body: { file } });

    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(await list()).toEqual({
      queries: [
        { name: 'stuck refunds', sql: "-- refunds that never left SELECT * FROM refunds WHERE state = 'stuck';" },
      ],
      problems: [],
    });
    expect((await read({ name: 'stuck refunds' })).body).toEqual({ name: 'stuck refunds', text });
  });

  it("saves into an opened Project, in the Store's folder there", async () => {
    await openProject();
    await save({ name: 'mine', text: 'SELECT 1' });
    const file = join(project, '.test', 'queries', 'ours.sql');

    expect((await save({ name: 'ours', project, text: 'SELECT 2' })).body).toEqual({ file });

    expect(readFileSync(file, 'utf8')).toBe('SELECT 2');
    expect((await list()).queries).toEqual([
      { name: 'mine', sql: 'SELECT 1' },
      { name: 'ours', project, sql: 'SELECT 2' },
    ]);
    expect((await read({ name: 'ours', project })).body.text).toBe('SELECT 2');
    expect((await read({ name: 'ours' })).status).toBe(404);
  });

  it.each([
    '',
    '..',
    '../escaped',
    'sub/query',
    'sub\\query',
    '/etc/passwd',
    '.hidden',
    'nul\0byte',
    'line\nbreak',
    'C:stream',
    'what?',
    'trailing.',
    'trailing ',
    ' leading',
    'CON',
    'com1.old',
    'x'.repeat(201),
    'é'.repeat(101),
  ])('writes nothing under the name %j', async (name) => {
    expect((await save({ name, text: 'SELECT 1' })).status).toBe(400);
    expect(readdirSync(root, { recursive: true }).filter((path) => String(path).endsWith('.sql'))).toEqual([]);
  });

  it('reads nothing outside the folder', async () => {
    writeFileSync(join(root, 'secret.sql'), 'secret');
    mkdirSync(join(dataDir, 'queries'));

    expect((await read({ name: '../../secret' })).status).toBe(400);
  });

  it('refuses a Project that is not open', async () => {
    expect((await save({ name: 'ours', project, text: 'SELECT 1' })).status).toBe(404);
    expect((await read({ name: 'ours', project })).status).toBe(404);
    expect(existsSync(join(project, '.test'))).toBe(false);
  });

  it('does not overwrite an existing file without being asked', async () => {
    const file = join(dataDir, 'queries', 'daily.sql');
    await save({ name: 'daily', text: 'SELECT 1' });

    expect((await save({ name: 'daily', text: 'SELECT 2' })).body).toEqual({ file, exists: true });
    expect(readFileSync(file, 'utf8')).toBe('SELECT 1');

    expect((await save({ name: 'daily', text: 'SELECT 2', overwrite: true })).body).toEqual({ file });
    expect(readFileSync(file, 'utf8')).toBe('SELECT 2');
  });

  it('refuses a text too large to be read back', async () => {
    expect((await save({ name: 'dump', text: 'x'.repeat(5_000_001) })).status).toBe(413);
    expect(existsSync(join(dataDir, 'queries', 'dump.sql'))).toBe(false);
  });

  it.each(['.test', join('.test', 'queries')])('follows no link at %s of a Project', async (linked) => {
    const outside = join(root, 'outside');
    mkdirSync(join(outside, 'queries'), { recursive: true });
    writeFileSync(join(outside, 'queries', 'theirs.sql'), 'secret');
    writeFileSync(join(outside, 'theirs.sql'), 'secret');
    mkdirSync(dirname(join(project, linked)), { recursive: true });
    symlinkSync(outside, join(project, linked), 'junction');
    await openProject();

    expect((await save({ name: 'ours', project, text: 'SELECT 1' })).status).toBe(409);
    expect((await read({ name: 'theirs', project })).status).toBe(409);
    expect(await list()).toEqual({ queries: [], problems: [expect.stringContaining('is a link')] });
    expect(readdirSync(outside, { recursive: true }).map(String)).not.toContain('ours.sql');
  });

  it('follows no link that is a query file', async () => {
    const outside = join(root, 'secret.txt');
    writeFileSync(outside, 'secret');
    const folder = join(project, '.test', 'queries');
    mkdirSync(folder, { recursive: true });
    symlinkSync(outside, join(folder, 'theirs.sql'));
    await openProject();

    expect((await list()).queries).toEqual([]);
    expect((await read({ name: 'theirs', project })).status).toBe(404);
    expect((await save({ name: 'theirs', project, text: 'SELECT 1' })).body.exists).toBe(true);
    await save({ name: 'theirs', project, text: 'SELECT 1', overwrite: true });
    expect(readFileSync(outside, 'utf8')).toBe('secret');
  });

  it('lists files that came from elsewhere, such as with a pull', async () => {
    const folder = join(project, '.test', 'queries');
    mkdirSync(join(folder, 'a folder.sql'), { recursive: true });
    writeFileSync(join(folder, 'pulled.sql'), 'SELECT 3');
    writeFileSync(join(folder, '.hidden.sql'), 'SELECT 4');
    writeFileSync(join(folder, 'notes.md'), 'no');
    await openProject();

    expect((await list()).queries).toEqual([{ name: 'pulled', project, sql: 'SELECT 3' }]);
  });
});
