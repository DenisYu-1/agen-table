import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type Connection, type CrossCheck } from '@agentable/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler, type SecretStore } from '../src/index.ts';

describe('Cross-check', () => {
  /** The home folder both installs share. */
  let home: string;
  /** The keychain: one store of secrets for each service name. */
  let keychain: Map<string, Map<string, string>>;
  const running: { handler: Handler; server: Server }[] = [];

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'agentable-cross-check-')));
    keychain = new Map();
  });

  afterEach(async () => {
    for (const { handler, server } of running.splice(0)) {
      server.close();
      await handler.close();
    }
    rmSync(home, { recursive: true, force: true });
  });

  function held(name: string) {
    let secrets = keychain.get(name);
    if (!secrets) keychain.set(name, (secrets = new Map()));
    return secrets;
  }

  function service(name: string): SecretStore {
    return {
      get: async (key) => held(name).get(key),
      set: async (key, value) => void held(name).set(key, value),
      delete: async (key) => void held(name).delete(key),
    };
  }

  async function install(
    id: string,
    label: string,
    { dataDir = join(home, `${id}-data`), secrets }: { dataDir?: string; secrets?: SecretStore } = {},
  ) {
    mkdirSync(dataDir, { recursive: true });
    const handler = createHandler({
      token: 'secret',
      dataDir,
      homeDir: home,
      store: { id, label, projectFolder: `.${id}` },
      keychain: service,
      secrets,
    });
    const server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    running.push({ handler, server });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    /** Every answer's text, to look for what must not be in it. */
    const answered: string[] = [];
    const send = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(origin + path, {
        method,
        headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      answered.push(text);
      return { status: res.status, body: JSON.parse(text) };
    };
    return {
      dataDir,
      send,
      answered,
      file: join(dataDir, 'connections.json'),
      open: (path: string) => send('POST', API_PATHS.projects, { path }),
      create: async (body: object) => (await send('POST', API_PATHS.connections, body)).body as Connection,
      update: (id: string, body: object) => send('PUT', `${API_PATHS.connections}/${id}`, body),
      remove: (id: string) => send('DELETE', `${API_PATHS.connections}/${id}`),
      listed: async () => (await send('GET', API_PATHS.connections)).body.connections as Connection[],
      check: async () => (await send('GET', API_PATHS.crossCheck)).body as CrossCheck,
    };
  }

  const shop = { name: 'Shop', engine: 'postgresql', host: 'db.example', port: 5432, user: 'app' };
  const pair = async () => ({ mine: await install('mine', 'Mine'), theirs: await install('theirs', 'Theirs') });
  /** What another program writes into a file of Connections. */
  const written = (path: string, ...connections: object[]) =>
    writeFileSync(path, JSON.stringify({ version: 1, connections }));
  const at = '2020-01-01T00:00:00.000Z';

  const registry = () => join(home, '.agentable', 'stores.json');
  const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

  it('each install records its Store in the shared home folder', async () => {
    const mine = await install('mine', 'Mine');
    const theirs = await install('theirs', 'Theirs');
    // Launched again: still one entry.
    await install('mine', 'Mine');

    expect(json(registry())).toEqual({
      version: 1,
      stores: [
        { id: 'mine', label: 'Mine', dataDir: mine.dataDir, projectFolder: '.mine', keychainService: 'agentable:mine' },
        {
          id: 'theirs',
          label: 'Theirs',
          dataDir: theirs.dataDir,
          projectFolder: '.theirs',
          keychainService: 'agentable:theirs',
        },
      ],
    });
    expect(readdirSync(join(home, '.agentable'))).toEqual(['stores.json']);
  });

  it('records the real path of its Store, and knows itself by it', async () => {
    const real = join(home, 'real-data');
    mkdirSync(real);
    const link = join(home, 'link');
    symlinkSync(real, link);

    const mine = await install('mine', 'Mine', { dataDir: link });

    const data = json(registry());
    expect(data.stores).toMatchObject([{ dataDir: real }]);
    data.stores.push({ ...data.stores[0], id: 'alias', label: 'Alias', dataDir: link, keychainService: 'agentable:a' });
    writeFileSync(registry(), JSON.stringify(data));
    expect((await mine.check()).notices).toEqual([expect.stringContaining('“Alias” was skipped: it says it is this')]);
  });

  it('says that no password was copied from or to a Store that does not keep them in the keychain', async () => {
    const mine = await install('mine', 'Mine');
    const host = await install('host', 'Host', { secrets: memorySecrets() });
    expect(json(registry()).stores[1]).not.toHaveProperty('keychainService');
    await host.create({ ...shop, password: 'pa55' });

    const { body } = await choose(mine, (await only(mine)).key, 'here');

    expect(body.passwordProblem).toContain('Host does not keep its passwords in the system keychain');
    expect(await mine.listed()).toHaveLength(1);

    await mine.create({ ...shop, name: 'Mine only', password: 'pa55' });
    const there = await choose(mine, (await only(mine)).key, 'there');
    expect(there.body.passwordProblem).toContain('Host does not keep its passwords in the system keychain');
    expect(keychain.has('agentable:host')).toBe(false);
  });

  it('shows changed key and certificate files before writing them into the other Store', async () => {
    const { mine, theirs } = await pair();
    const keyFile = join(home, 'ca.pem');
    written(theirs.file, { ...shop, id: 'a', updatedAt: at });
    written(mine.file, { ...shop, id: 'a', updatedAt: at, tlsCa: keyFile });
    const before = readFileSync(theirs.file, 'utf8');
    const { key } = await only(mine);

    const asked = await choose(mine, key, 'there');

    expect(asked.body.filesToAllow.files).toEqual([{ field: 'tlsCa', path: keyFile }]);
    expect((await choose(mine, key, 'there', 'something else')).body.filesToAllow).toBeDefined();
    expect(readFileSync(theirs.file, 'utf8')).toBe(before);
    expect(await choose(mine, key, 'there', asked.body.filesToAllow.approval)).toEqual({ status: 200, body: {} });
    expect(await theirs.listed()).toMatchObject([{ tlsCa: keyFile }]);

    // Asked every time, not only the first.
    written(theirs.file, { ...shop, id: 'a', updatedAt: at });
    expect((await choose(mine, (await only(mine)).key, 'there')).body.filesToAllow).toBeDefined();
  });

  it('tells how the Personal connections differ, matched by id and then by name', async () => {
    const { mine, theirs } = await pair();
    written(
      mine.file,
      { ...shop, id: 'both', updatedAt: at, host: 'old.example', password: 'hand-written' },
      { ...shop, id: 'here-1', updatedAt: at, name: 'Same' },
      { ...shop, id: 'mine-only', updatedAt: at, name: 'Only mine', aiAccess: 'none' },
    );
    written(
      theirs.file,
      { ...shop, id: 'both', updatedAt: at, name: 'Renamed' },
      // Another id, the same in all else: nothing to ask about.
      { ...shop, id: 'there-1', updatedAt: at, name: 'Same' },
      { ...shop, id: 'theirs-only', updatedAt: at, name: 'Only theirs' },
    );

    const { differences, notices } = await mine.check();

    expect(notices).toEqual([]);
    expect(differences).toEqual([
      {
        key: expect.any(String),
        store: 'Theirs',
        here: { connection: { ...shop, host: 'old.example' }, updatedAt: at },
        there: { connection: { ...shop, name: 'Renamed' }, updatedAt: at },
      },
      { key: expect.any(String), store: 'Theirs', here: { connection: { ...shop, name: 'Only mine' }, updatedAt: at } },
      {
        key: expect.any(String),
        store: 'Theirs',
        there: { connection: { ...shop, name: 'Only theirs' }, updatedAt: at },
      },
    ]);
    expect(mine.answered.join()).not.toContain('hand-written');
  });

  it('compares the Project connections of the Projects opened here', async () => {
    const { mine, theirs } = await pair();
    const [opened, other] = [join(home, 'opened'), join(home, 'other')];
    for (const folder of [opened, other]) {
      mkdirSync(join(folder, '.theirs'), { recursive: true });
      written(join(folder, '.theirs', 'datasources.json'), { ...shop, id: 'p', updatedAt: at });
    }
    await mine.open(opened);
    await theirs.open(other);

    const { differences } = await mine.check();

    expect(differences).toEqual([
      { key: expect.any(String), store: 'Theirs', project: opened, there: { connection: shop, updatedAt: at } },
    ]);
  });

  it('skips a missing or unreadable entry or file, and says so', async () => {
    const { mine, theirs } = await pair();
    await theirs.create(shop);
    const gone = await install('gone', 'Gone');
    rmSync(gone.dataDir, { recursive: true });
    const broken = await install('broken', 'Broken');
    writeFileSync(broken.file, '{');
    const data = json(registry());
    const odd = { id: 'odd', label: 'Odd', dataDir: 'relative', projectFolder: '.odd', keychainService: 'agentable:odd' };
    data.stores.push(null, odd, { ...odd, dataDir: home, keychainService: 'login' });
    writeFileSync(registry(), JSON.stringify(data));

    const { differences, notices } = await mine.check();

    expect(differences).toHaveLength(1);
    expect(notices).toEqual([
      expect.stringContaining('“Gone” was skipped: there is no folder'),
      expect.stringContaining('skipped: it needs a id'),
      expect.stringContaining('dataDir is not a full local path'),
      expect.stringContaining('keychainService does not start with'),
      expect.stringMatching(/“Broken” was skipped.*it is not JSON/),
    ]);

    writeFileSync(registry(), '{');
    expect((await mine.check()).notices).toEqual([expect.stringContaining('is not valid')]);
    expect(readFileSync(registry(), 'utf8')).toBe('{');
  });

  /** The one difference the install sees, and a way to answer it. */
  async function only(on: Awaited<ReturnType<typeof install>>) {
    const { differences } = await on.check();
    expect(differences).toHaveLength(1);
    return differences[0]!;
  }
  const choose = (on: Awaited<ReturnType<typeof install>>, key: string, choice: string, allowFiles?: string) =>
    on.send('POST', API_PATHS.crossCheck, { key, choice, ...(allowFiles && { allowFiles }) });

  it('copies a Connection either way, and its password from keychain to keychain', async () => {
    const { mine, theirs } = await pair();
    const { id } = await theirs.create({ ...shop, password: 'pa55-theirs' });
    const files = () => [mine.file, theirs.file, registry()].filter(existsSync).map((path) => readFileSync(path, 'utf8'));

    const added = await only(mine);
    // Looking writes nothing into either Store.
    expect(existsSync(mine.file)).toBe(false);
    expect(held('agentable:mine').size).toBe(0);
    expect(await choose(mine, added.key, 'here')).toEqual({ status: 200, body: {} });

    expect(await mine.listed()).toEqual(await theirs.listed());
    expect(held('agentable:mine').get(`${id}:password`)).toBe(held('agentable:theirs').get(`${id}:password`));
    expect(held('agentable:mine').size).toBe(1);
    expect((await mine.check()).differences).toEqual([]);

    await mine.update(id, { ...shop, host: 'new.example', password: 'pa55-mine' });
    const changed = await only(mine);
    expect((await choose(mine, changed.key, 'there')).status).toBe(200);

    expect(await theirs.listed()).toEqual(await mine.listed());
    expect(held('agentable:theirs').get(`${id}:password`)).toContain('pa55-mine');
    expect((await mine.check()).differences).toEqual([]);
    for (const text of [...files(), ...mine.answered]) expect(text).not.toContain('pa55');
  });

  it('keeps what each file holds of its own, and brings nothing of the other along', async () => {
    const { mine, theirs } = await pair();
    written(mine.file, { ...shop, id: 'a', updatedAt: at, aiAccess: 'none' });
    written(theirs.file, { ...shop, id: 'b', updatedAt: '2021-01-01T00:00:00.000Z', host: 'x.example', aiAccess: 'all' });

    await choose(mine, (await only(mine)).key, 'here');

    // Matched by name: it stays the Connection it was here.
    expect(json(mine.file).connections).toEqual([
      { ...shop, id: 'a', updatedAt: '2021-01-01T00:00:00.000Z', host: 'x.example', aiAccess: 'none' },
    ]);
  });

  it('does not act on a difference that has changed since it was shown', async () => {
    const { mine, theirs } = await pair();
    const { id } = await theirs.create(shop);
    const { key } = await only(mine);
    await theirs.update(id, { ...shop, host: 'other.example' });

    expect((await choose(mine, key, 'here')).status).toBe(409);
    expect(existsSync(mine.file)).toBe(false);
  });

  it('shows a deletion as a difference, and applies it only when chosen', async () => {
    const { mine, theirs } = await pair();
    const { id } = await theirs.create({ ...shop, password: 'pa55' });
    // Not in both yet: only an addition, which there is no deleting by way of this.
    const added = await only(mine);
    expect(added.deleted).toBeUndefined();
    expect((await choose(mine, added.key, 'there')).status).toBe(400);
    await choose(mine, added.key, 'here');
    // Its own launch: each install remembers for itself what it has seen in both.
    expect((await theirs.check()).differences).toEqual([]);

    await mine.remove(id);
    const deleted = await only(mine);
    expect(deleted).toMatchObject({ deleted: 'here' });
    expect(await theirs.listed()).toHaveLength(1);
    expect(await only(theirs)).toMatchObject({ deleted: 'there' });
    expect(await theirs.listed()).toHaveLength(1);

    expect((await choose(mine, deleted.key, 'there')).status).toBe(200);
    expect(await theirs.listed()).toEqual([]);
    expect(held('agentable:theirs').size).toBe(0);
    expect((await mine.check()).differences).toEqual([]);
  });

  it('tells a deletion of a Connection that was only ever seen in both', async () => {
    const { mine, theirs } = await pair();
    written(mine.file, { ...shop, id: 'a', updatedAt: at });
    written(theirs.file, { ...shop, id: 'a', updatedAt: at });
    expect((await mine.check()).differences).toEqual([]);

    written(theirs.file);

    expect(await only(mine)).toMatchObject({ deleted: 'there' });
  });

  it('asks again about what was kept different only once either side changes', async () => {
    const { mine, theirs } = await pair();
    const { id } = await mine.create(shop);
    written(theirs.file, { ...shop, id, updatedAt: at, host: 'theirs.example' });

    await choose(mine, (await only(mine)).key, 'keep');

    expect((await mine.check()).differences).toEqual([]);
    written(theirs.file, { ...shop, id, updatedAt: '2022-01-01T00:00:00.000Z', host: 'theirs.example' });
    expect((await mine.check()).differences).toEqual([]);
    written(theirs.file, { ...shop, id, updatedAt: at, host: 'again.example' });
    await choose(mine, (await only(mine)).key, 'keep');
    await mine.update(id, { ...shop, port: 5433 });
    expect((await mine.check()).differences).toHaveLength(1);
  });

  it('shows the key and certificate files of the other Store before taking them over', async () => {
    const { mine, theirs } = await pair();
    const keyFile = join(home, 'id_key');
    writeFileSync(keyFile, 'not read');
    written(theirs.file, { ...shop, id: 'a', updatedAt: at, tlsCa: keyFile });
    const { key } = await only(mine);

    const asked = await choose(mine, key, 'here');

    expect(asked.body.filesToAllow.files).toEqual([{ field: 'tlsCa', path: keyFile }]);
    expect(existsSync(mine.file)).toBe(false);
    expect((await choose(mine, key, 'here', 'something else')).body.filesToAllow).toBeDefined();
    expect(await choose(mine, key, 'here', asked.body.filesToAllow.approval)).toEqual({ status: 200, body: {} });
    expect(await mine.listed()).toHaveLength(1);
  });

  it('copies a Project connection into the Project, with the password kept for it there', async () => {
    const { mine, theirs } = await pair();
    const project = join(home, 'shop');
    mkdirSync(project);
    await theirs.open(project);
    await mine.open(project);
    const { id } = await theirs.create({ ...shop, project, password: 'pa55' });
    // Another's secret under the same id: not this one's.
    held('agentable:theirs').set(`${id}:password`, 'a Personal one');

    await choose(mine, (await only(mine)).key, 'here');

    expect(json(join(project, '.mine', 'datasources.json')).connections).toEqual(
      json(join(project, '.theirs', 'datasources.json')).connections,
    );
    expect([...held('agentable:mine').keys()]).toEqual([JSON.stringify([project, id, 'password'])]);
  });

  it('says why a password was not copied, with the Connection copied', async () => {
    const { mine, theirs } = await pair();
    await theirs.create({ ...shop, password: 'pa55' });
    const { key } = await only(mine);
    keychain.set('agentable:theirs', {
      get: () => {
        throw new Error('the keychain is locked');
      },
    } as unknown as Map<string, string>);

    const { body } = await choose(mine, key, 'here');

    expect(body.passwordProblem).toContain('the keychain is locked');
    expect(await mine.listed()).toHaveLength(1);
  });

  describe('remembered choices', () => {
    const [older, newer] = ['2020-01-01T00:00:00.000Z', '2021-01-01T00:00:00.000Z'];
    const alwaysNewest = (on: Awaited<ReturnType<typeof install>>) =>
      on.send('PUT', API_PATHS.crossCheck, { takeNewest: true });

    it('takes the newest by updatedAt, whichever side has it', async () => {
      const { mine, theirs } = await pair();
      written(
        mine.file,
        { ...shop, id: 'a', updatedAt: older, name: 'Old here' },
        { ...shop, id: 'b', updatedAt: newer, name: 'New here' },
        { ...shop, id: 'c', updatedAt: older, name: 'Same time here' },
      );
      written(
        theirs.file,
        { ...shop, id: 'a', updatedAt: newer, name: 'New there' },
        { ...shop, id: 'b', updatedAt: older, name: 'Old there' },
        { ...shop, id: 'c', updatedAt: older, name: 'Same time there' },
      );
      expect(await mine.check()).toMatchObject({ takeNewest: false, taken: [] });
      expect((await mine.listed())[0]!.name).toBe('Old here');

      expect((await alwaysNewest(mine)).status).toBe(200);
      const checked = await mine.check();

      expect(checked.taken).toEqual(['“New there” was taken from Theirs.', '“New here” was copied to Theirs.']);
      expect(checked.differences.map(({ here }) => here!.connection.name)).toEqual(['Same time here']);
      const names = async (on: typeof mine) => (await on.listed()).map(({ name }) => name);
      expect(await names(mine)).toEqual(['New there', 'New here', 'Same time here']);
      expect(await names(theirs)).toEqual(['New there', 'New here', 'Same time there']);
      expect(await mine.check()).toMatchObject({ takeNewest: true, taken: [] });
    });

    /** Each way of being less safe, as what the stricter side says and what the looser one says. */
    const loosening: [string, object, object][] = [
      ['turning Read-only connection off', { readOnly: true }, { readOnly: false }],
      ['weakening Confirm writes', { confirmWrites: 'always' }, { confirmWrites: 'outside-transactions' }],
      ['turning Confirm writes off', { confirmWrites: 'outside-transactions' }, { confirmWrites: 'never' }],
      [
        'lowering the Tier',
        { tier: 'staging', readOnly: false, confirmWrites: 'never', tlsMode: 'prefer' },
        { tier: 'test', readOnly: false, confirmWrites: 'never', tlsMode: 'prefer' },
      ],
      ['a Tier left out, so local', { tier: 'production' }, {}],
      ['lowering the TLS mode', { tlsMode: 'verify-full' }, { tlsMode: 'verify-ca' }],
    ];

    it.each(loosening)('asks before %s, and tightens without asking', async (_, strict, loose) => {
      const { mine, theirs } = await pair();
      written(mine.file, { ...shop, ...strict, id: 'a', updatedAt: older });
      written(theirs.file, { ...shop, ...loose, id: 'a', updatedAt: newer });
      await alwaysNewest(mine);
      const files = () => [mine.file, theirs.file].map((path) => readFileSync(path, 'utf8'));
      const before = files();

      const asked = await mine.check();

      expect(asked.taken).toEqual([]);
      expect(asked.differences).toHaveLength(1);
      expect(files()).toEqual(before);

      written(theirs.file, { ...shop, ...loose, id: 'a', updatedAt: older });
      written(mine.file, { ...shop, ...strict, id: 'a', updatedAt: newer });

      expect(await mine.check()).toMatchObject({ differences: [], taken: [expect.stringContaining('copied to')] });
      expect(await theirs.listed()).toEqual(await mine.listed());
    });

    it('never applies a deletion, nor an addition, which may be a deletion not known of', async () => {
      const { mine, theirs } = await pair();
      written(mine.file, { ...shop, id: 'gone', updatedAt: older });
      written(theirs.file, { ...shop, id: 'gone', updatedAt: older });
      await alwaysNewest(mine);
      await mine.check();
      written(theirs.file, { ...shop, id: 'new', updatedAt: newer, name: 'New there' });

      const { differences, taken } = await mine.check();

      expect(taken).toEqual([]);
      expect(differences.map(({ deleted }) => deleted)).toEqual(['there', undefined]);
      expect((await mine.listed()).map(({ id }) => id)).toEqual(['gone']);
      expect((await theirs.listed()).map(({ id }) => id)).toEqual(['new']);
    });

    const tunnel = { sshHost: 'jump.example', sshPort: 22, sshUser: 'me', sshAuth: 'agent' };
    it.each([
      ['host', {}, { host: 'elsewhere.example' }],
      ['port', {}, { port: 6000 }],
      ['user', {}, { user: 'root' }],
      ['SSH server', tunnel, { ...tunnel, sshHost: 'elsewhere.example' }],
      ['SSH user', tunnel, { ...tunnel, sshUser: 'root' }],
      ['tunnel', tunnel, {}],
      ['engine', {}, { engine: 'mysql' }],
    ])('asks before another %s, so no password goes there', async (_, here, there) => {
      const { mine, theirs } = await pair();
      const { id } = await mine.create({ ...shop, ...here, password: 'pa55-mine' });
      await theirs.create({ ...shop, name: 'Other' });
      written(theirs.file, { ...shop, ...there, id, updatedAt: '2999-01-01T00:00:00.000Z' });
      held('agentable:theirs').set(`${id}:password`, 'for the other endpoint');
      const kept = [...held('agentable:mine')];
      await alwaysNewest(mine);

      const { differences, taken } = await mine.check();

      expect(taken).toEqual([]);
      expect(differences).toHaveLength(1);
      expect([...held('agentable:mine')]).toEqual(kept);
      expect(await mine.listed()).toMatchObject([{ ...shop, ...here }]);
    });

    it('takes the password along to the same endpoint', async () => {
      const { mine, theirs } = await pair();
      const { id } = await theirs.create({ ...shop, password: 'pa55' });
      written(mine.file, { ...shop, id, updatedAt: older, name: 'Old name' });
      await alwaysNewest(mine);

      expect((await mine.check()).taken).toHaveLength(1);

      expect(held('agentable:mine').get(`${id}:password`)).toContain('pa55');
      expect(mine.answered.join()).not.toContain('pa55');
    });

    it('says what could not be done with a taken Connection', async () => {
      const { mine, theirs } = await pair();
      const { id } = await theirs.create(shop);
      written(mine.file, { ...shop, id, updatedAt: older, name: 'Old name' });
      keychain.set('agentable:theirs', {
        get: () => {
          throw new Error('the keychain is locked');
        },
      } as unknown as Map<string, string>);
      await alwaysNewest(mine);

      expect((await mine.check()).taken).toEqual([expect.stringMatching(/was taken from Theirs.*keychain is locked/)]);
    });

    it('does not take files that have not been shown', async () => {
      const { mine, theirs } = await pair();
      const keyFile = join(home, 'id_key');
      writeFileSync(keyFile, 'not read');
      written(mine.file, { ...shop, id: 'a', updatedAt: older });
      written(theirs.file, { ...shop, id: 'a', updatedAt: newer, tlsCa: keyFile });
      await alwaysNewest(mine);

      const { differences, taken } = await mine.check();

      expect(taken).toEqual([]);
      expect(differences).toHaveLength(1);
      expect((await mine.listed())[0]).not.toHaveProperty('tlsCa');
      expect((await choose(mine, differences[0]!.key, 'here')).body.filesToAllow).toBeDefined();
    });

    it.each([
      ['mine', 'added'],
      ['theirs', 'added'],
      ['mine', 'removed'],
      ['theirs', 'removed'],
    ] as const)('asks before taking a certificate path of %s that was %s', async (side, how) => {
      const installs = await pair();
      const { mine, theirs } = installs;
      const other = side === 'mine' ? theirs : mine;
      const tlsCa = join(home, 'ca.pem');
      const [changed, unchanged] = how === 'added' ? [{ tlsCa }, {}] : [{}, { tlsCa }];
      written(installs[side].file, { ...shop, ...changed, id: 'a', updatedAt: newer });
      written(other.file, { ...shop, ...unchanged, id: 'a', updatedAt: older });
      const files = () => [mine.file, theirs.file].map((path) => readFileSync(path, 'utf8'));
      const before = files();
      await alwaysNewest(mine);

      expect(await mine.check()).toMatchObject({ taken: [], differences: [expect.anything()] });
      expect(files()).toEqual(before);
    });

    it('still compares when what was to be taken cannot be written', async () => {
      const { mine, theirs } = await pair();
      written(mine.file, { ...shop, id: 'a', updatedAt: newer, name: 'New name' });
      writeFileSync(theirs.file, JSON.stringify({ version: 2, connections: [{ ...shop, id: 'a', updatedAt: older }] }));
      await alwaysNewest(mine);

      const { differences, notices, taken } = await mine.check();

      expect(taken).toEqual([]);
      expect(differences).toHaveLength(1);
      expect(notices).toEqual([expect.stringContaining('newer version')]);
    });

    it('never asks again about an item the user said so for, however it changes', async () => {
      const { mine, theirs } = await pair();
      written(mine.file, { ...shop, id: 'a', updatedAt: older }, { ...shop, id: 'b', updatedAt: older, name: 'B' });
      written(theirs.file, { ...shop, id: 'a', updatedAt: newer, host: 'x.example' });
      const [first] = (await mine.check()).differences;

      expect(await choose(mine, first!.key, 'never')).toEqual({ status: 200, body: {} });

      written(theirs.file, { ...shop, id: 'a', updatedAt: newer, name: 'Renamed', readOnly: true });
      // The other item is asked about as before.
      expect((await mine.check()).differences.map(({ here }) => here!.connection.name)).toEqual(['B']);
      await alwaysNewest(mine);
      expect((await mine.check()).taken).toEqual([]);
      expect((await mine.listed())[0]!.name).toBe('Shop');
    });

    it.each(loosening)('asks after all about an item once either side does %s', async (_, strict, loose) => {
      for (const side of ['mine', 'theirs'] as const) {
        const installs = await pair();
        const other = side === 'mine' ? installs.theirs : installs.mine;
        written(installs[side].file, { ...shop, ...strict, id: 'a', updatedAt: older });
        written(other.file, { ...shop, ...strict, id: 'a', updatedAt: older, name: 'Another' });
        await choose(installs.mine, (await only(installs.mine)).key, 'never');
        expect((await installs.mine.check()).differences).toEqual([]);
        await alwaysNewest(installs.mine);

        written(installs[side].file, { ...shop, ...loose, id: 'a', updatedAt: newer });

        expect((await installs.mine.check()).taken).toEqual([]);
        expect((await installs.mine.check()).differences).toHaveLength(1);
        await installs.mine.send('DELETE', API_PATHS.crossCheck);
        rmSync(installs.mine.file);
        rmSync(installs.theirs.file);
      }
    });

    it('forgets what was remembered when reset, and still knows what was deleted', async () => {
      const { mine, theirs } = await pair();
      const kept = { ...shop, id: 'kept', updatedAt: older, name: 'Kept' };
      const quiet = { ...shop, id: 'quiet', updatedAt: older, name: 'Quiet' };
      const gone = { ...shop, id: 'gone', updatedAt: older, name: 'Gone' };
      written(mine.file, kept, quiet, gone);
      written(theirs.file, { ...kept, port: 1 }, { ...quiet, port: 2 }, gone);
      expect((await mine.check()).remembered).toBe(false);
      await choose(mine, (await mine.check()).differences[0]!.key, 'keep');
      expect((await mine.check()).remembered).toBe(true);
      await choose(mine, (await mine.check()).differences[0]!.key, 'never');
      await alwaysNewest(mine);
      written(theirs.file, { ...kept, port: 1 }, { ...quiet, port: 2 });

      expect((await mine.send('DELETE', API_PATHS.crossCheck)).status).toBe(200);

      const checked = await mine.check();
      expect(checked).toMatchObject({ takeNewest: false, remembered: false });
      expect(checked.differences.map(({ here, deleted }) => [here!.connection.name, deleted])).toEqual([
        ['Kept', undefined],
        ['Quiet', undefined],
        ['Gone', 'there'],
      ]);
    });
  });

  describe('Saved queries', () => {
    /** The `.sql` file of a query: a Personal one in a data folder, or one in a Store's folder of a Project. */
    const inStore = (on: { dataDir: string }, name: string) => join(on.dataDir, 'queries', `${name}.sql`);
    const put = (path: string, text: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    const queries = async (on: Awaited<ReturnType<typeof install>>) => (await on.check()).queries;

    it('shows added and changed queries, the user’s own and those of opened Projects', async () => {
      const { mine, theirs } = await pair();
      const project = join(home, 'shop');
      put(join(project, '.theirs', 'queries', 'theirs only.sql'), 'select 3');
      put(inStore(mine, 'mine only'), 'select 1');
      put(inStore(mine, 'changed'), 'select 2');
      put(inStore(theirs, 'changed'), 'select 22');
      put(inStore(mine, 'same'), 'select 4');
      put(inStore(theirs, 'same'), 'select 4');
      await mine.open(project);

      const checked = await mine.check();

      expect(checked.notices).toEqual([]);
      expect(checked.differences).toEqual([]);
      const key = expect.any(String);
      expect(checked.queries).toEqual([
        { key, store: 'Theirs', name: 'changed', here: { text: 'select 2' }, there: { text: 'select 22' } },
        { key, store: 'Theirs', name: 'mine only', here: { text: 'select 1' } },
        { key, store: 'Theirs', project, name: 'theirs only', there: { text: 'select 3' } },
      ]);
    });

    const textOf = (path: string) => readFileSync(path, 'utf8');
    const named = async (on: Awaited<ReturnType<typeof install>>, name: string) =>
      (await queries(on)).find((query) => query.name === name)!;

    it('copies a query either way, into folders that need not be there yet', async () => {
      const { mine, theirs } = await pair();
      const project = join(home, 'shop');
      put(join(project, '.theirs', 'queries', 'from project.sql'), 'select 1');
      put(inStore(mine, 'to them'), 'select 2');
      put(inStore(mine, 'changed'), 'select 3');
      put(inStore(theirs, 'changed'), 'select 33\n');
      await mine.open(project);

      expect(await choose(mine, (await named(mine, 'from project')).key, 'here')).toEqual({ status: 200, body: {} });
      expect(await choose(mine, (await named(mine, 'to them')).key, 'there')).toEqual({ status: 200, body: {} });
      expect((await choose(mine, (await named(mine, 'changed')).key, 'here')).status).toBe(200);

      expect(textOf(join(project, '.mine', 'queries', 'from project.sql'))).toBe('select 1');
      expect(textOf(inStore(theirs, 'to them'))).toBe('select 2');
      expect(textOf(inStore(mine, 'changed'))).toBe('select 33\n');
      expect(await queries(mine)).toEqual([]);

      put(inStore(mine, 'changed'), 'select 4');
      await choose(mine, (await named(mine, 'changed')).key, 'there');
      expect(textOf(inStore(theirs, 'changed'))).toBe('select 4');
    });

    it('does not act on a query that has changed since it was shown', async () => {
      const { mine, theirs } = await pair();
      put(inStore(theirs, 'q'), 'select 1');
      const { key } = await named(mine, 'q');
      put(inStore(theirs, 'q'), 'select 2');

      expect((await choose(mine, key, 'here')).status).toBe(409);
      expect(existsSync(inStore(mine, 'q'))).toBe(false);
    });

    it('keeps different until either side changes, or for good, until reset', async () => {
      const { mine, theirs } = await pair();
      for (const name of ['kept', 'quiet']) {
        put(inStore(mine, name), 'select 1');
        put(inStore(theirs, name), 'select 2');
      }

      await choose(mine, (await named(mine, 'kept')).key, 'keep');
      await choose(mine, (await named(mine, 'quiet')).key, 'never');

      expect(await mine.check()).toMatchObject({ queries: [], remembered: true });
      expect(textOf(inStore(mine, 'kept'))).toBe('select 1');
      expect(textOf(inStore(theirs, 'kept'))).toBe('select 2');
      put(inStore(theirs, 'kept'), 'select 3');
      put(inStore(theirs, 'quiet'), 'select 3');
      expect((await queries(mine)).map(({ name }) => name)).toEqual(['kept']);

      await mine.send('DELETE', API_PATHS.crossCheck);
      expect((await queries(mine)).map(({ name }) => name)).toEqual(['kept', 'quiet']);
    });

    it('shows a deletion as a difference, and applies it only when chosen, also when taking the newest', async () => {
      const { mine, theirs } = await pair();
      for (const name of ['gone there', 'gone here']) {
        put(inStore(mine, name), 'select 1');
        put(inStore(theirs, name), 'select 1');
      }
      await mine.send('PUT', API_PATHS.crossCheck, { takeNewest: true });
      expect(await queries(mine)).toEqual([]);

      rmSync(inStore(theirs, 'gone there'));
      rmSync(inStore(mine, 'gone here'));
      // Twice: nothing is applied on the way.
      await mine.check();

      expect(await queries(mine)).toMatchObject([
        { name: 'gone here', deleted: 'here' },
        { name: 'gone there', deleted: 'there' },
      ]);
      expect(existsSync(inStore(mine, 'gone there'))).toBe(true);
      expect(existsSync(inStore(theirs, 'gone here'))).toBe(true);

      expect((await choose(mine, (await named(mine, 'gone there')).key, 'here')).status).toBe(200);
      expect((await choose(mine, (await named(mine, 'gone here')).key, 'there')).status).toBe(200);
      expect(existsSync(inStore(mine, 'gone there'))).toBe(false);
      expect(existsSync(inStore(theirs, 'gone here'))).toBe(false);
      expect(await queries(mine)).toEqual([]);
    });

    it('brings a deleted query back when chosen, and does not delete one that was never in both', async () => {
      const { mine, theirs } = await pair();
      put(inStore(theirs, 'q'), 'select 1');
      const added = await named(mine, 'q');
      expect(added.deleted).toBeUndefined();
      expect((await choose(mine, added.key, 'there')).status).toBe(400);
      expect(textOf(inStore(theirs, 'q'))).toBe('select 1');
      await choose(mine, added.key, 'here');

      rmSync(inStore(mine, 'q'));
      const deleted = await named(mine, 'q');
      expect(deleted.deleted).toBe('here');
      await choose(mine, deleted.key, 'there');
      // The same name again, after it was gone from both: a new query, and nothing said of the old one.
      put(inStore(theirs, 'q'), 'select 2');
      expect((await named(mine, 'q')).deleted).toBeUndefined();
    });

    it('forgets what was chosen about a name once neither Store has it', async () => {
      const { mine, theirs } = await pair();
      put(inStore(mine, 'q'), 'select 1');
      put(inStore(theirs, 'q'), 'select 2');
      await choose(mine, (await named(mine, 'q')).key, 'never');
      rmSync(inStore(mine, 'q'));
      rmSync(inStore(theirs, 'q'));
      await mine.check();

      put(inStore(theirs, 'q'), 'select 3');

      expect(await queries(mine)).toEqual([{ ...(await named(mine, 'q')), there: { text: 'select 3' } }]);
      expect((await named(mine, 'q')).deleted).toBeUndefined();
    });

    it('copies over a file named by hand, and says so when the other Store cannot be given that name', async () => {
      const { mine, theirs } = await pair();
      put(inStore(mine, 'why?'), 'select 1');

      const refused = await choose(mine, (await named(mine, 'why?')).key, 'there');

      expect(refused).toMatchObject({ status: 400, body: { message: expect.stringContaining('cannot be named "why?"') } });
      expect(existsSync(inStore(theirs, 'why?'))).toBe(false);

      put(inStore(theirs, 'why?'), 'select 2');
      expect((await choose(mine, (await named(mine, 'why?')).key, 'there')).status).toBe(200);
      expect(textOf(inStore(theirs, 'why?'))).toBe('select 1');
    });

    // On a file system that tells case apart, both are simply kept.
    it('never writes over a query whose name differs only in case', async () => {
      const { mine, theirs } = await pair();
      put(inStore(mine, 'Orders'), 'select 1');
      put(inStore(theirs, 'orders'), 'select 2');
      const folds = existsSync(inStore(mine, 'orders'));

      const copied = await choose(mine, (await named(mine, 'orders')).key, 'here');

      expect(copied.status).toBe(folds ? 409 : 200);
      expect(textOf(inStore(mine, 'Orders'))).toBe('select 1');
    });

    it('says which query could not be read or which folder is a link, and compares the rest', async () => {
      const { mine, theirs } = await pair();
      const [project, elsewhere] = [join(home, 'shop'), join(home, 'elsewhere')];
      put(join(elsewhere, 'secret.sql'), 'select 1');
      mkdirSync(join(project, '.theirs'), { recursive: true });
      symlinkSync(elsewhere, join(project, '.theirs', 'queries'));
      await mine.open(project);
      put(inStore(mine, 'big'), 'select 1');
      put(inStore(theirs, 'big'), 'select 1');
      expect((await mine.check()).queries).toEqual([]);
      put(inStore(theirs, 'big'), 'x'.repeat(5_000_001));
      put(inStore(theirs, 'fine'), 'select 2');

      const checked = await mine.check();

      expect(checked.queries.map(({ name }) => name)).toEqual(['fine']);
      expect(checked.notices).toEqual([
        expect.stringMatching(/theirs-data.*big\.sql is too large/),
        expect.stringMatching(/“Theirs” was skipped.*is a link/),
      ]);
      // Not read is not deleted: it is still known to be in both.
      rmSync(inStore(theirs, 'big'));
      expect(await named(mine, 'big')).toMatchObject({ deleted: 'there' });
    });
  });
});
