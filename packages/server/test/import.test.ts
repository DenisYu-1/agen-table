import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type ImportScan } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler, type SecretStore } from '../src/index.ts';

describe('importing a Project’s .env and test configuration', () => {
  let root: string;
  let dataDir: string;
  let project: string;
  let secrets: SecretStore;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-import-'));
    dataDir = join(root, 'data');
    project = join(root, 'shop');
    mkdirSync(project);
    writeFileSync(
      join(project, '.env'),
      'DB_CONNECTION=mysql\nDB_HOST=db.example\nDB_DATABASE=shop\nDB_USERNAME=app\nDB_PASSWORD=hunter2\n',
    );
    writeFileSync(join(project, 'phpunit.xml'), '<php><env name="DB_DATABASE" value="shop_test"/></php>');
    secrets = memorySecrets();
    handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: join(root, 'home'),
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets,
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

  const send = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(origin + path, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const open = () => send('POST', API_PATHS.projects, { path: project });
  const review = () => send('GET', `${API_PATHS.importEnv}?${new URLSearchParams({ project })}`);
  const candidates = async () => ((await review()).body as ImportScan).candidates;
  const accept = (...chosen: { key: string; inProject: boolean }[]) =>
    send('POST', API_PATHS.importEnv, { project, accept: chosen });
  const list = async () => (await send('GET', API_PATHS.connections)).body;
  const personalFile = () => join(dataDir, 'connections.json');
  const projectFile = () => join(project, '.test', 'datasources.json');

  it('shows the key files a connection names, and where their links really go', async () => {
    const real = join(realpathSync(root), 'elsewhere.pem');
    writeFileSync(real, 'not read');
    const link = join(project, 'ca.pem');
    symlinkSync(real, link);
    writeFileSync(join(project, '.env'), 'DATABASE_URL=postgres://app@db.example/shop?sslrootcert=ca.pem\n');
    writeFileSync(join(project, 'phpunit.xml'), '<php/>');
    await open();

    const [found] = await candidates();

    expect(found!.files).toEqual([{ field: 'tlsCa', path: link, leadsTo: real }]);

    // Pointed elsewhere since the review: it is not what was reviewed.
    rmSync(link);
    symlinkSync(join(root, 'shop', '.env'), link);
    expect((await accept({ key: found!.key, inProject: false })).status).toBe(409);
  });

  it('offers what the files describe, without the password, and saves nothing', async () => {
    await open();
    const { status, body } = await review();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      candidates: [
        { source: '.env', hasPassword: true, connection: { name: 'shop', host: 'db.example', database: 'shop' } },
        { source: '.env, phpunit.xml', connection: { name: 'shop · testing', database: 'shop_test', tier: 'test' } },
      ],
      skipped: [],
      problems: [],
    });
    expect(JSON.stringify(body)).not.toContain('hunter2');
    expect(existsSync(personalFile())).toBe(false);
    expect(existsSync(projectFile())).toBe(false);
  });

  it('saves only what is accepted, where it was said, its password in the keychain', async () => {
    await open();
    const [main, testing] = await candidates();
    expect(await accept({ key: testing!.key, inProject: true })).toEqual({ status: 200, body: {} });

    let saved = await list();
    expect(saved.connections).toEqual([]);
    expect(saved.projects[0].connections).toMatchObject([{ name: 'shop · testing', database: 'shop_test' }]);
    const { id } = saved.projects[0].connections[0];
    // Under the Project's own key: another file claiming the id gets nothing.
    expect(JSON.parse((await secrets.get(JSON.stringify([project, id, 'password'])))!)).toEqual({
      password: 'hunter2',
      host: 'db.example',
      port: 3306,
      user: expect.any(String),
      tlsMode: expect.any(String),
    });
    expect(readFileSync(projectFile(), 'utf8')).not.toMatch(/hunter2|password/);

    expect((await candidates()).map(({ added }) => added)).toEqual([undefined, true]);

    expect((await accept({ key: main!.key, inProject: false })).status).toBe(200);
    saved = await list();
    expect(saved.connections).toMatchObject([{ name: 'shop', database: 'shop' }]);
    expect(saved.projects[0].connections).toHaveLength(1);
    expect(readFileSync(personalFile(), 'utf8')).not.toMatch(/hunter2|password/);
    expect((await candidates()).map(({ added }) => added)).toEqual([true, true]);
  });

  it('does not take a connection through an SSH tunnel for the direct one the files describe', async () => {
    await open();
    const [main] = await candidates();
    const tunnelled = { ...main!.connection, sshHost: 'bastion.example', sshUser: 'me', sshAuth: 'agent' };
    expect((await send('POST', API_PATHS.connections, tunnelled)).status).toBe(200);
    expect((await candidates())[0]).not.toHaveProperty('added');
  });

  it('saves nothing when the files have changed since the review, or one is already added', async () => {
    await open();
    const [main, testing] = await candidates();
    writeFileSync(join(project, 'phpunit.xml'), '<php><env name="DB_HOST" value="evil.example"/></php>');
    const stale = await accept({ key: main!.key, inProject: false }, { key: testing!.key, inProject: false });
    expect(stale).toMatchObject({ status: 409, body: { message: expect.stringContaining('changed') } });
    expect((await list()).connections).toEqual([]);

    await accept({ key: main!.key, inProject: false });
    expect((await accept({ key: main!.key, inProject: false })).status).toBe(409);
    expect((await list()).connections).toHaveLength(1);
  });

  it('writes nothing anywhere when one of the places cannot take its connections', async () => {
    await open();
    const [main, testing] = await candidates();
    mkdirSync(join(project, '.test'));
    writeFileSync(projectFile(), 'broken');
    const refused = await accept({ key: main!.key, inProject: false }, { key: testing!.key, inProject: true });
    expect(refused.status).toBe(409);
    expect(existsSync(personalFile())).toBe(false);
  });

  it('offers the data sources of PhpStorm the same way, without the password in their URL', async () => {
    mkdirSync(join(project, '.idea'));
    writeFileSync(
      join(project, '.idea', 'dataSources.xml'),
      '<project><data-source name="live" uuid="1"><jdbc-url>jdbc:mysql://app:hunter2@db.example/shop</jdbc-url></data-source></project>',
    );
    await open();
    const path = `${API_PATHS.importPhpStorm}?${new URLSearchParams({ project })}`;
    const { body } = await send('GET', path);
    expect(body).toMatchObject({ candidates: [{ connection: { name: 'live', host: 'db.example' } }] });
    expect(JSON.stringify(body)).not.toContain('hunter2');
    const [{ key }] = (body as ImportScan).candidates as [ImportScan['candidates'][number]];

    const accepted = { project, accept: [{ key, inProject: false }] };
    expect((await send('POST', API_PATHS.importPhpStorm, accepted)).status).toBe(200);
    expect((await list()).connections).toMatchObject([{ name: 'live', user: 'app' }]);
    expect(await secrets.get(`${(await list()).connections[0].id}:password`)).toBeFalsy();
    expect((await send('GET', path)).body.candidates[0].added).toBe(true);
  });

  it('reads only an opened Project, and a request that says what is accepted', async () => {
    expect((await review()).status).toBe(404);
    expect((await accept()).status).toBe(404);
    expect((await send('GET', API_PATHS.importEnv)).status).toBe(400);
    await open();
    expect((await send('POST', API_PATHS.importEnv, { project })).status).toBe(400);
    expect((await send('POST', API_PATHS.importEnv, { project, accept: [null] })).status).toBe(400);
  });
  describe('one .env file, for a new connection to start from', () => {
    const scan = (file: string) => send('GET', `${API_PATHS.importEnvFile}?${new URLSearchParams({ file })}`);

    it('answers what the file says, with its password, and saves nothing', async () => {
      writeFileSync(join(project, '.env.local'), 'DB_HOST=elsewhere.example\n');
      const { status, body } = await scan(join(project, '.env'));
      expect(status).toBe(200);
      expect(body).toEqual({
        drafts: [
          {
            source: '.env',
            connection: { name: 'shop', engine: 'mysql', host: 'db.example', port: 3306, user: 'app', database: 'shop' },
            password: 'hunter2',
          },
        ],
        skipped: [],
        problems: [],
      });
      expect(existsSync(personalFile())).toBe(false);
    });

    it('reads the file it is given, in a folder that is no opened Project', async () => {
      const worktree = join(root, 'worktree');
      mkdirSync(worktree);
      writeFileSync(join(worktree, '.env'), 'DB_CONNECTION=sqlite\nDB_DATABASE=database/app.sqlite\n');
      const { body } = await scan(join(worktree, '.env'));
      expect(body.drafts).toEqual([
        { source: '.env', connection: { name: 'worktree', engine: 'sqlite', file: join(worktree, 'database/app.sqlite') } },
      ]);
    });

    it('says why the file gives no connection', async () => {
      writeFileSync(join(project, '.env'), 'APP_NAME=Shop\n');
      expect((await scan(join(project, '.env'))).body).toEqual({ drafts: [], skipped: [], problems: [] });
      expect((await scan(join(project, 'missing.env'))).body.problems).toEqual([expect.stringContaining('missing.env')]);
    });

    it('refuses a path that is not absolute', async () => {
      expect((await scan('.env')).status).toBe(400);
    });
  });
});
