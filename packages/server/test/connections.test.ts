import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

const mysql = { name: 'Shop', engine: 'mysql', host: 'localhost', port: 3306, user: 'app', database: 'shop' };
const sqlite = { name: 'Blog', engine: 'sqlite', file: '/data/blog.sqlite' };

describe('Personal connections', () => {
  let root: string;
  let dataDir: string;
  let file: string;
  const running: { handler: Handler; server: Server }[] = [];

  /** One launch of the server on the data folder; returns a client for its connections. */
  async function launch() {
    const handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: memorySecrets(),
    });
    const server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    running.push({ handler, server });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_PATHS.connections}`;
    const send = async (method: string, path = '', body?: unknown) => {
      const res = await fetch(url + path, {
        method,
        headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    return {
      list: () => send('GET'),
      create: (body: unknown) => send('POST', '', body),
      update: (id: string, body: unknown) => send('PUT', `/${encodeURIComponent(id)}`, body),
      duplicate: (id: string) => send('POST', `/${encodeURIComponent(id)}/duplicate`),
      remove: (id: string) => send('DELETE', `/${encodeURIComponent(id)}`),
    };
  }

  async function stop() {
    for (const { handler, server } of running.splice(0)) {
      server.close();
      await handler.close();
    }
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-connections-'));
    // Not created yet, as on a first launch.
    dataDir = join(root, 'data');
    file = join(dataDir, 'connections.json');
  });

  afterEach(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });

  const onDisk = () => JSON.parse(readFileSync(file, 'utf8'));
  const write = (text: string) => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, text);
  };

  it('has none to begin with, without writing a file', async () => {
    expect(await (await launch()).list()).toEqual({ status: 200, body: { connections: [], projects: [] } });
    expect(existsSync(file)).toBe(false);
  });

  it('saves a new connection in connections.json with an id and updatedAt, and it survives a restart', async () => {
    const before = new Date().toISOString();
    const api = await launch();
    const { status, body: created } = await api.create(mysql);
    expect(status).toBe(200);
    expect(created).toEqual({ ...mysql, id: expect.stringMatching(/^[0-9a-f-]{36}$/), updatedAt: expect.any(String) });
    expect(created.updatedAt >= before).toBe(true);
    const second = (await api.create(sqlite)).body;
    expect(second.id).not.toBe(created.id);
    expect(onDisk()).toEqual({ version: 1, connections: [created, second] });
    // Hand-readable.
    expect(readFileSync(file, 'utf8')).toContain('\n      "name": "Shop",\n');

    await stop();
    expect((await (await launch()).list()).body).toEqual({ connections: [created, second], projects: [] });
  });

  const old = '2020-01-01T00:00:00.000Z';
  /** As a later version of this schema, or a person, might leave it: with fields this one does not know. */
  const hand = { id: 'hand/written', updatedAt: old, ...mysql, group: 'billing', ssh: { host: 'bastion' } };
  const writeHand = () => write(JSON.stringify({ version: 1, connections: [hand], note: 'mine' }));

  it('edits a connection, keeping its id and what it does not know about', async () => {
    writeHand();
    const api = await launch();
    // Another Engine: what only a server has goes.
    const { status, body } = await api.update(hand.id, sqlite);
    expect(status).toBe(200);
    expect(body).toEqual({ ...sqlite, id: hand.id, updatedAt: expect.any(String), group: 'billing', ssh: hand.ssh });
    expect(body.updatedAt > old).toBe(true);
    expect(onDisk()).toEqual({ version: 1, connections: [body], note: 'mine' });
  });

  it('refuses an ssh host that ssh would read as an option', async () => {
    const api = await launch();
    for (const sshHost of ['-oProxyCommand=touch /tmp/x', '-F/etc/passwd', 'a b']) {
      expect(await api.create({ ...mysql, sshHost, sshAuth: 'system' })).toMatchObject({
        status: 400,
        body: { message: expect.stringContaining('sshHost must not start with -') },
      });
    }
  });

  it('takes a system ssh tunnel with just its alias, and refuses the fields that belong to other ways', async () => {
    const api = await launch();
    const system = { ...mysql, sshHost: 'bastion', sshAuth: 'system' };
    expect(await api.create(system)).toMatchObject({ status: 200, body: system });
    for (const extra of [{ sshPort: 22 }, { sshUser: 'deploy' }, { sshKey: '/home/me/.ssh/id' }]) {
      const [field] = Object.keys(extra);
      expect(await api.create({ ...system, ...extra })).toMatchObject({
        status: 400,
        body: { message: expect.stringContaining(`${field} must be left out`) },
      });
    }
  });

  it('takes an empty or null port, user and key of a system ssh tunnel as left out', async () => {
    const api = await launch();
    const system = { ...mysql, sshHost: 'bastion', sshAuth: 'system' };
    const made = await api.create({ ...system, sshPort: '', sshUser: null, sshKey: '' });
    expect(made).toMatchObject({ status: 200, body: system });
    expect(made.body).not.toHaveProperty('sshUser');
  });

  it('keeps the ssh path of a system ssh tunnel, through edit and duplicate, and refuses it elsewhere', async () => {
    const api = await launch();
    const system = { ...mysql, sshHost: 'bastion', sshAuth: 'system', sshPath: '/opt/ssh/bin/ssh' };
    const { body: made } = await api.create(system);
    expect(made).toMatchObject(system);
    expect((await api.duplicate(made.id)).body).toMatchObject({ ...system, name: 'Shop copy' });
    const { body: edited } = await api.update(made.id, { ...system, sshPath: 'ssh-9' });
    expect(edited.sshPath).toBe('ssh-9');
    expect((await api.update(made.id, { ...system, sshPath: undefined })).body).not.toHaveProperty('sshPath');
    expect(await api.create({ ...mysql, sshHost: 'h', sshUser: 'u', sshAuth: 'agent', sshPath: 'ssh' })).toMatchObject({
      status: 400,
      body: { message: expect.stringContaining('sshPath') },
    });
  });

  it('duplicates a connection under a new id, with everything it holds', async () => {
    writeHand();
    const api = await launch();
    const { status, body: copy } = await api.duplicate(hand.id);
    expect(status).toBe(200);
    expect(copy).toEqual({ ...hand, id: expect.any(String), updatedAt: expect.any(String), name: 'Shop copy' });
    expect(copy.id).not.toBe(hand.id);
    expect(copy.updatedAt > old).toBe(true);
    expect(onDisk()).toEqual({ version: 1, connections: [hand, copy], note: 'mine' });
  });

  it('does not copy a password somebody wrote into the file by hand', async () => {
    write(JSON.stringify({ version: 1, connections: [{ ...hand, password: 'hand-written' }] }));
    const api = await launch();

    const { body: copy } = await api.duplicate(hand.id);

    expect(copy).not.toHaveProperty('password');
    expect(onDisk().connections[1]).not.toHaveProperty('password');
  });

  it('deletes a connection and leaves the others', async () => {
    const api = await launch();
    const first = (await api.create(mysql)).body;
    const second = (await api.create(sqlite)).body;
    expect(await api.remove(first.id)).toEqual({ status: 200, body: {} });
    expect(onDisk()).toEqual({ version: 1, connections: [second] });
  });

  it('answers 404 for a connection that is not there', async () => {
    writeHand();
    const api = await launch();
    for (const res of [await api.update('gone', mysql), await api.duplicate('gone'), await api.remove('gone')]) {
      expect(res.status).toBe(404);
    }
    expect(onDisk().connections).toEqual([hand]);
  });

  /** Every way there is to use the file: each says what is wrong with it, and none of them touches it. */
  async function refuses(text: string, status: number, message: string) {
    write(text);
    const api = await launch();
    const writes = [api.create(mysql), api.update(hand.id, mysql), api.duplicate(hand.id), api.remove(hand.id)];
    for (const res of await Promise.all(writes)) {
      expect(res).toMatchObject({ status, body: { message: expect.stringContaining(message) } });
    }
    expect(readFileSync(file, 'utf8')).toBe(text);
    return api.list();
  }

  const holding = (...connections: unknown[]) => JSON.stringify({ version: 1, connections });

  it.each([
    ['not json', 'not JSON'],
    ['', 'not JSON'],
    ['null', 'version'],
    ['{"connections":[]}', 'version'],
    ['{"version":1}', 'connections'],
    [holding(null), 'connection 1'],
    [holding(hand, { ...hand, id: 'b', engine: 'redis' }), 'connection 2: engine'],
    [holding({ ...hand, id: '' }), 'id'],
    [holding({ ...hand, updatedAt: 'yesterday' }), 'updatedAt'],
    [holding({ ...hand, name: 7 }), 'name'],
    [holding({ ...hand, port: '3306' }), 'port'],
    [holding({ ...hand, user: ['app'] }), 'user'],
    [holding({ ...hand, engine: 'sqlite' }), 'file'],
    [holding(hand, hand), 'same id'],
  ])('reports a file holding %j and does not overwrite it', async (text, problem) => {
    const list = await refuses(text, 409, problem);
    // Not an error: the Projects are listed beside it.
    expect(list).toMatchObject({ status: 200, body: { connections: [], problem: expect.stringContaining(file) } });
    expect(list.body.problem).toContain(problem);
  });

  it('shows what a newer version wrote, as far as it can read it, and does not overwrite it', async () => {
    const newer = JSON.stringify({ version: 2, connections: [hand] });
    const shown = { status: 200, body: { connections: [hand], projects: [] } };
    expect(await refuses(newer, 409, 'newer version')).toEqual(shown);
  });

  it('says a newer version wrote a file it cannot read', async () => {
    const list = await refuses('{"version":2,"groups":[]}', 409, 'newer version');
    expect(list).toMatchObject({ status: 200, body: { problem: expect.stringContaining('newer version') } });
  });

  it.each([
    [{ ...mysql, name: '  ' }, 'name'],
    [{ ...mysql, engine: 'redis' }, 'engine'],
    [{ ...mysql, host: undefined }, 'host'],
    [{ ...mysql, port: 0 }, 'port'],
    [{ ...mysql, port: 65536 }, 'port'],
    [{ ...mysql, port: 3306.5 }, 'port'],
    [{ ...mysql, database: 1 }, 'database'],
    [{ ...sqlite, file: '' }, 'file'],
    [[mysql], 'object'],
  ])('refuses to save %j', async (input, problem) => {
    const api = await launch();
    expect(await api.create(input)).toMatchObject({ status: 400, body: { message: expect.stringContaining(problem) } });
    expect(existsSync(file)).toBe(false);
  });

  it('keeps the TLS mode and certificate paths of a server connection, and none for SQLite', async () => {
    const api = await launch();
    const tls = { tlsMode: 'verify-full', tlsCa: '/certs/ca.pem', tlsCert: '/certs/me.pem', tlsKey: '/certs/me.key' };
    const { body: created } = await api.create({ ...mysql, ...tls });
    expect(created).toMatchObject(tls);

    // An empty path is no path, and one taken away is gone.
    const { body: edited } = await api.update(created.id, { ...mysql, tlsMode: 'require', tlsCa: ' ' });
    expect(edited).toEqual({ ...mysql, tlsMode: 'require', id: created.id, updatedAt: expect.any(String) });

    const { body: file } = await api.create({ ...sqlite, ...tls });
    expect(file).toEqual({ ...sqlite, id: expect.any(String), updatedAt: expect.any(String) });

    expect(await api.create({ ...mysql, tlsMode: 'sometimes' })).toMatchObject({
      status: 400,
      body: { message: expect.stringContaining('tlsMode') },
    });
  });

  it.each([mysql, sqlite])('keeps the Tier, color and safety settings of a $engine connection', async (target) => {
    const api = await launch();
    const safety = { tier: 'production', color: 'violet', readOnly: false, confirmWrites: 'outside-transactions' };
    const { body: created } = await api.create({ ...target, ...safety });
    expect(created).toMatchObject(safety);
    expect(onDisk().connections[0]).toMatchObject(safety);

    // An edit replaces them as a whole.
    const { body: edited } = await api.update(created.id, { ...target, tier: 'test' });
    expect(edited).toEqual({ ...target, tier: 'test', id: created.id, updatedAt: expect.any(String) });
  });

  it.each([
    [{ tier: 'prod' }, 'tier'],
    [{ color: 'url(x)' }, 'color'],
    [{ readOnly: 'false' }, 'readOnly'],
    [{ confirmWrites: 'sometimes' }, 'confirmWrites'],
  ])('refuses to save, or to read from a file, %j', async (safety, problem) => {
    const api = await launch();
    const refused = { body: { message: expect.stringContaining(problem) } };
    expect(await api.create({ ...mysql, ...safety })).toMatchObject({ status: 400, ...refused });
    write(holding({ ...hand, ...safety }));
    expect(await api.list()).toMatchObject({ status: 200, body: { connections: [], problem: expect.stringContaining(problem) } });
  });

  it('writes only the fields of the Engine, trimmed, and never a password', async () => {
    const api = await launch();
    const sent = { ...mysql, name: ' Shop ', user: ' ', database: '', file: '/x', id: 'mine', password: 'hunter2' };
    const { body } = await api.create(sent);
    expect(body).toEqual({
      id: expect.not.stringMatching('mine'),
      updatedAt: expect.any(String),
      name: 'Shop',
      engine: 'mysql',
      host: 'localhost',
      port: 3306,
    });
    await api.update(body.id, { ...sqlite, password: 'hunter2' });
    expect(readFileSync(file, 'utf8')).not.toContain('hunter2');
  });

  it('keeps a comment and the session settings of any Engine, trimmed', async () => {
    const api = await launch();
    const settings = {
      comment: ' The shop ',
      timeZone: ' Europe/Berlin ',
      rowsPerPage: 200,
      statementTimeout: 30,
      runOnConnect: ' SET search_path TO shop ',
    };
    const { body } = await api.create({ ...mysql, ...settings });
    expect(body).toMatchObject({
      comment: 'The shop',
      timeZone: 'Europe/Berlin',
      rowsPerPage: 200,
      statementTimeout: 30,
      runOnConnect: 'SET search_path TO shop',
    });
    const file = await api.update(body.id, { ...sqlite, comment: 'A file', rowsPerPage: 50, timeZone: '' });
    expect(file.body).toMatchObject({ comment: 'A file', rowsPerPage: 50 });
    expect(file.body).not.toHaveProperty('timeZone');
  });

  it.each([
    [{ rowsPerPage: 0 }, 'rowsPerPage'],
    [{ rowsPerPage: 1.5 }, 'rowsPerPage'],
    [{ statementTimeout: -1 }, 'statementTimeout'],
    [{ timeZone: "UTC'; DROP" }, 'timeZone'],
  ])('refuses the session setting %o', async (wrong, field) => {
    const api = await launch();
    const { status, body } = await api.create({ ...mysql, ...wrong });
    expect(status).toBe(400);
    expect(JSON.stringify(body)).toContain(field);
  });
});
