import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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

const mysql = { name: 'Shop', engine: 'mysql', host: 'localhost', port: 3306, user: 'app', database: 'shop' };
const sqlite = { name: 'Blog', engine: 'sqlite', file: '/data/blog.sqlite' };
/** As a teammate might commit it, with a field this version does not know. */
const committed = { id: 'from-the-repo', updatedAt: '2020-01-01T00:00:00.000Z', ...mysql, owner: 'team' };

describe('Projects', () => {
  let root: string;
  let home: string;
  let dataDir: string;
  let project: string;
  let file: string;
  const running: { handler: Handler; server: Server }[] = [];

  async function launch() {
    const handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: home,
      // Not `.agentable`: the folder is the Store's to name.
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: memorySecrets(),
    });
    const server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    running.push({ handler, server });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const at = (project?: string) => (project === undefined ? '' : `?${new URLSearchParams({ project })}`);
    const one = (id: string) => `${API_PATHS.connections}/${encodeURIComponent(id)}`;
    return {
      list: async () => (await send('GET', API_PATHS.connections)).body,
      open: (path: unknown) => send('POST', API_PATHS.projects, { path }),
      close: (path: string) => send('DELETE', `${API_PATHS.projects}?${new URLSearchParams({ path })}`),
      create: (body: unknown) => send('POST', API_PATHS.connections, body),
      /** `from`: where it is now; the body says where it is to be. */
      update: (id: string, body: unknown, from?: string) => send('PUT', one(id) + at(from), body),
      duplicate: (id: string, from?: string) => send('POST', `${one(id)}/duplicate${at(from)}`),
      remove: (id: string, from?: string) => send('DELETE', one(id) + at(from)),
    };
  }

  async function stop() {
    for (const { handler, server } of running.splice(0)) {
      server.close();
      await handler.close();
    }
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-projects-'));
    home = join(root, 'home');
    dataDir = join(root, 'data');
    project = join(home, 'code', 'shop');
    file = join(project, '.test', 'datasources.json');
    mkdirSync(project, { recursive: true });
  });

  afterEach(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });

  const write = (text: string, to = file) => {
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
  };
  const holding = (...connections: unknown[]) => JSON.stringify({ version: 1, connections, note: 'ours' });
  const onDisk = (from = file) => JSON.parse(readFileSync(from, 'utf8'));

  it('shows the connections of an opened Project, and remembers it', async () => {
    write(holding(committed));
    const api = await launch();
    expect(await api.list()).toEqual({ connections: [], projects: [] });

    expect(await api.open(`${project}/`)).toEqual({ status: 200, body: { path: project } });
    const listed = { connections: [], projects: [{ path: project, file, connections: [committed] }] };
    expect(await api.list()).toEqual(listed);

    // Opening it again adds nothing.
    await api.open(project);
    await stop();
    expect(await (await launch()).list()).toEqual(listed);
    expect(onDisk(join(dataDir, 'projects.json'))).toEqual({ version: 1, projects: [project] });
  });

  it('takes a typed path below the home folder, and only an existing folder', async () => {
    const api = await launch();
    expect(await api.open('~/code/shop')).toEqual({ status: 200, body: { path: project } });
    // Nothing is written into a Project by opening it.
    expect(existsSync(join(project, '.test'))).toBe(false);

    write('', join(root, 'afile'));
    for (const [path, problem] of [
      ['code/shop', 'full path'],
      ['', 'full path'],
      [7, 'full path'],
      [join(root, 'nowhere'), 'no folder'],
      [join(root, 'afile'), 'no folder'],
    ]) {
      expect(await api.open(path)).toMatchObject({ status: 400, body: { message: expect.stringContaining(`${problem}`) } });
    }
    expect((await api.list()).projects).toHaveLength(1);
  });

  it('reports a Project folder that has gone, and writes nothing there until it is back', async () => {
    const api = await launch();
    await api.create(sqlite);
    await api.open(project);
    rmSync(project, { recursive: true });

    const list = await api.list();
    expect(list.connections).toHaveLength(1);
    expect(list.projects).toEqual([
      { path: project, file, connections: [], problem: expect.stringContaining('no folder') },
    ]);
    expect(await api.create({ ...mysql, project })).toMatchObject({ status: 409 });
    expect(existsSync(project)).toBe(false);

    expect(await api.close(project)).toEqual({ status: 200, body: {} });
    expect((await api.list()).projects).toEqual([]);
  });

  it.each([
    ['is not JSON', () => write('<<<<<<< HEAD'), 'not JSON'],
    ['breaks the schema', () => write(holding({ ...committed, port: 'x' })), 'connection 1: port'],
    ['is a folder', () => mkdirSync(file, { recursive: true }), 'not a file'],
    [
      'is a link to a device',
      () => (mkdirSync(dirname(file), { recursive: true }), symlinkSync('/dev/zero', file)),
      'not a file',
    ],
    ['is far too large', () => write(' '.repeat(5_000_001)), 'too large'],
  ])('reports a Project file that %s, and carries on with the rest', async (_, arrange, problem) => {
    arrange();
    const api = await launch();
    await api.create(sqlite);
    await api.open(project);

    const list = await api.list();
    expect(list.connections).toHaveLength(1);
    expect(list.projects[0]).toMatchObject({ connections: [], problem: expect.stringContaining(problem) });
    expect((await api.create({ ...mysql, project })).status).toBeGreaterThanOrEqual(400);
  });

  it('reports a broken Personal file and still shows the Projects', async () => {
    write('nonsense', join(dataDir, 'connections.json'));
    write(holding(committed));
    const api = await launch();
    await api.open(project);
    expect(await api.list()).toEqual({
      connections: [],
      problem: expect.stringContaining('not JSON'),
      projects: [{ path: project, file, connections: [committed] }],
    });
  });

  it('reports a broken list of opened Projects, and does not overwrite it', async () => {
    const remembered = join(dataDir, 'projects.json');
    write('{"version":1,"projects":[7]}', remembered);
    const api = await launch();
    expect(await api.list()).toEqual({
      connections: [],
      projects: [],
      projectsProblem: expect.stringContaining(remembered),
    });
    expect((await api.open(project)).status).toBe(409);
    expect(readFileSync(remembered, 'utf8')).toBe('{"version":1,"projects":[7]}');
  });

  describe('stored in the Project or on this machine', () => {
    const personalFile = () => join(dataDir, 'connections.json');
    const opened = async () => {
      const api = await launch();
      await api.open(project);
      return api;
    };

    it('creates in the Project file, in the same schema, and never writes the password there', async () => {
      const api = await opened();
      const { status, body } = await api.create({ ...mysql, project, password: 'typed-pa55-1c9e' });
      expect(status).toBe(200);
      expect(onDisk()).toEqual({ version: 1, connections: [body] });
      expect(body).toEqual({ ...mysql, id: expect.any(String), updatedAt: expect.any(String) });
      expect(readFileSync(file, 'utf8')).not.toMatch(/typed-pa55|project/);
      expect(existsSync(personalFile())).toBe(false);
    });

    it('writes no Project that was not opened', async () => {
      const api = await launch();
      expect(await api.create({ ...mysql, project })).toMatchObject({ status: 404 });
      expect(await api.create({ ...mysql, project: 7 })).toMatchObject({ status: 400 });
      expect(existsSync(file)).toBe(false);
    });

    it('edits, duplicates and deletes within the Project, keeping what it does not know about', async () => {
      write(holding(committed));
      const api = await opened();

      const edited = (await api.update(committed.id, { ...mysql, name: 'Orders', project }, project)).body;
      expect(edited).toMatchObject({ id: committed.id, name: 'Orders', owner: 'team' });
      const copy = (await api.duplicate(committed.id, project)).body;
      expect(copy).toMatchObject({ name: 'Orders copy', owner: 'team' });
      expect(onDisk()).toEqual({ version: 1, connections: [edited, copy], note: 'ours' });

      expect((await api.remove(committed.id, project)).status).toBe(200);
      expect(onDisk().connections).toEqual([copy]);
      expect(existsSync(personalFile())).toBe(false);
    });

    it('moves a connection into the Project and back, keeping its id and password', async () => {
      const api = await opened();
      const { body: saved } = await api.create({ ...mysql, password: 'kept' });

      const moved = await api.update(saved.id, { ...mysql, project });
      expect(moved.body).toMatchObject({ id: saved.id });
      expect(await api.list()).toMatchObject({ connections: [], projects: [{ connections: [{ id: saved.id }] }] });

      expect((await api.update(saved.id, mysql, project)).status).toBe(200);
      expect(await api.list()).toMatchObject({ connections: [{ id: saved.id }], projects: [{ connections: [] }] });
    });

    it('does not move a password someone wrote by hand into a Project', async () => {
      write(holding({ ...committed, password: 'hand-pa55' }), personalFile());
      const api = await opened();
      expect((await api.update(committed.id, { ...mysql, project })).status).toBe(200);
      expect(readFileSync(file, 'utf8')).not.toContain('hand-pa55');
    });

    it('leaves both as they were when the Project already has that id', async () => {
      write(holding(committed), personalFile());
      write(holding(committed));
      const api = await opened();
      expect(await api.update(committed.id, { ...mysql, project })).toMatchObject({ status: 409 });
      expect(onDisk(personalFile()).connections).toEqual([committed]);
      expect(onDisk().connections).toEqual([committed]);
    });

    it("writes no path of this machine's: inside the Project or the home folder they are relative", async () => {
      const api = await opened();
      const server = {
        ...mysql,
        tlsCa: join(project, 'certs', 'ca.pem'),
        tlsCert: join(home, '.certs', 'me.pem'),
        tlsKey: '/etc/ssl/me.key',
        ...{ sshHost: 'bastion', sshPort: 22, sshUser: 'deploy', sshAuth: 'key', sshKey: join(home, '.ssh', 'id') },
      };
      const { body } = await api.create({ ...server, project });
      expect(onDisk().connections[0]).toMatchObject({
        tlsCa: 'certs/ca.pem',
        tlsCert: '~/.certs/me.pem',
        tlsKey: '/etc/ssl/me.key',
        sshKey: '~/.ssh/id',
      });
      await api.create({ ...sqlite, file: join(project, 'shop.sqlite'), project });
      expect(onDisk().connections[1].file).toBe('shop.sqlite');
      expect(readFileSync(file, 'utf8')).not.toContain(home);

      // What the app is told are the paths on this machine.
      expect(body).toMatchObject(server);
      const [first, second] = (await api.list()).projects[0].connections;
      expect(first).toMatchObject(server);
      expect(second.file).toBe(join(project, 'shop.sqlite'));
      expect((await api.duplicate(body.id, project)).body).toMatchObject({ ...server, name: 'Shop copy' });
    });

    it('leaves a Project file alone, readable by others, and follows no planted link when writing', async () => {
      const outside = join(root, 'outside');
      write('mine', outside);
      write(holding(committed));
      symlinkSync(outside, `${file}.tmp`);
      const api = await opened();
      expect((await api.create({ ...sqlite, project })).status).toBe(200);
      expect(readFileSync(outside, 'utf8')).toBe('mine');
    });
  });
});
