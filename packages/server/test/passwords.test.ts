import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type TestConnectionResult } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler, type SecretStore } from '../src/index.ts';

/** An in-memory store that also says what is in it. */
function watchedSecrets() {
  const store = memorySecrets();
  const held = new Map<string, string>();
  return {
    held,
    get: store.get,
    set: async (key: string, value: string) => {
      held.set(key, value);
      await store.set(key, value);
    },
    delete: async (key: string) => {
      held.delete(key);
      await store.delete(key);
    },
  };
}

describe('passwords', () => {
  let databases: WorkerDatabases;
  let root: string;
  let secrets: ReturnType<typeof watchedSecrets>;
  const running: { handler: Handler; server: Server }[] = [];

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
  });
  afterAll(() => databases.drop());

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-passwords-'));
    secrets = watchedSecrets();
  });

  afterEach(async () => {
    for (const { handler, server } of running.splice(0)) {
      server.close();
      await handler.close();
    }
    rmSync(root, { recursive: true, force: true });
  });

  async function launch(kept: SecretStore = secrets) {
    const handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: root,
      store: { id: 'test', label: 'Test', projectFolder: '.test' },
      secrets: kept,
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
    const one = (id: string) => `${API_PATHS.connections}/${id}`;
    return {
      answered,
      list: () => send('GET', API_PATHS.connections),
      create: (body: unknown) => send('POST', API_PATHS.connections, body),
      update: (id: string, body: unknown) => send('PUT', one(id), body),
      duplicate: (id: string) => send('POST', `${one(id)}/duplicate`),
      remove: (id: string) => send('DELETE', one(id)),
      test: async (body: unknown) => (await send('POST', API_PATHS.testConnection, body)).body as TestConnectionResult,
    };
  }

  const mysql = () => {
    const { host, port, user, database } = databases.mysql;
    return { name: 'Shop', engine: 'mysql', host, port, user, database };
  };
  const password = () => databases.mysql.password;

  const signedIn = (result: TestConnectionResult) => result.steps.find(({ id }) => id === 'signIn')?.status === 'ok';

  /** Everything the server has written. */
  const written = () =>
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .map((path) => join(root, path))
      .filter((path) => statSync(path).isFile())
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');

  it('keeps a saved password in the secret store only, and signs in with it', async () => {
    const api = await launch();
    const typed = 'saved-pa55-4f2a';
    const { body: saved } = await api.create({ ...mysql(), password: typed });
    await api.list();

    expect([...secrets.held.values()].join()).toContain(typed);
    expect(written()).toContain('Shop');
    expect(written()).not.toContain(typed);
    expect(api.answered.join()).not.toContain(typed);

    await api.update(saved.id, { ...mysql(), password: password() });
    expect(signedIn(await api.test({ connection: mysql(), id: saved.id }))).toBe(true);
  });

  it('keeps the saved password through an edit that types none', async () => {
    const api = await launch();
    const { body: saved } = await api.create({ ...mysql(), password: password() });
    await api.update(saved.id, { ...mysql(), name: 'Renamed' });
    await api.update(saved.id, { ...mysql(), password: '' });
    expect(signedIn(await api.test({ connection: mysql(), id: saved.id }))).toBe(true);
  });

  it.each([
    ['port', { port: 43307 }],
    ['host', { host: 'localhost' }],
  ])('does not send a saved password to another %s, and says why it asks', async (_, change) => {
    const api = await launch();
    const { body: saved } = await api.create({ ...mysql(), password: password() });

    const result = await api.test({ connection: { ...mysql(), ...change }, id: saved.id });
    expect(result.steps).toEqual([]);
    expect(result.passwordNeeded).toContain(`saved for ${mysql().host}:${mysql().port}`);

    // Saving the new address without typing the password again binds nothing to it.
    await api.update(saved.id, { ...mysql(), ...change });
    expect((await api.test({ connection: { ...mysql(), ...change }, id: saved.id })).steps).toEqual([]);
  });

  describe('saved for another address than the connection now has', () => {
    const moved = () => ({ ...mysql(), host: 'localhost' });
    const edited = async () => {
      const api = await launch();
      const { body: saved } = await api.create({ ...mysql(), password: password() });
      await api.update(saved.id, moved());
      return { api, id: saved.id as string };
    };

    it('sends it there once the user approves, and from then on', async () => {
      const { api, id } = await edited();
      const asked = await api.test({ connection: moved(), id });
      expect(asked).toEqual({
        steps: [],
        passwordNeeded: expect.stringContaining('saved for'),
        passwordApproval: expect.any(String),
      });
      // An answer to another question sends nothing.
      expect(await api.test({ connection: moved(), id, sendSaved: 'yes', keep: true })).toEqual(asked);

      const approved = await api.test({ connection: moved(), id, sendSaved: asked.passwordApproval, keep: true });
      expect(signedIn(approved)).toBe(true);
      expect(signedIn(await api.test({ connection: moved(), id }))).toBe(true);
      expect(api.answered.join()).not.toContain(`"password"`);
    });

    it('approves one address only', async () => {
      const { api, id } = await edited();
      const { passwordApproval } = await api.test({ connection: moved(), id });
      const other = { ...mysql(), port: 43307 };
      const result = await api.test({ connection: other, id, sendSaved: passwordApproval });
      expect(result.steps).toEqual([]);
    });

    it('keeps the retyped one in its place', async () => {
      const { api, id } = await edited();
      await api.test({ connection: moved(), id, password: password(), keep: true });
      expect(signedIn(await api.test({ connection: moved(), id }))).toBe(true);
    });

    it('offers nothing to approve when none is kept', async () => {
      const api = await launch();
      const { body: saved } = await api.create(mysql());
      expect((await api.test({ connection: mysql(), id: saved.id })).passwordApproval).toBeUndefined();
    });
  });

  describe('none kept, as after pulling a Project', () => {
    const unkept = async () => {
      const api = await launch();
      const { body: saved } = await api.create(mysql());
      return { api, id: saved.id as string };
    };

    it('asks once, keeps what signs in, and does not ask again', async () => {
      const { api, id } = await unkept();
      expect(await api.test({ connection: mysql(), id })).toEqual({
        steps: [],
        passwordNeeded: expect.stringContaining('No password is kept'),
      });

      const answered = await api.test({ connection: mysql(), id, password: password(), keep: true });
      expect(signedIn(answered)).toBe(true);
      expect(answered.passwordProblem).toBeUndefined();
      expect(signedIn(await api.test({ connection: mysql(), id }))).toBe(true);
      expect(written()).not.toContain(`"password"`);
    });

    it('keeps no password that does not sign in', async () => {
      const { api, id } = await unkept();
      expect(signedIn(await api.test({ connection: mysql(), id, password: 'wrong', keep: true }))).toBe(false);
      expect(secrets.held.size).toBe(0);
    });

    it('keeps nothing that was only typed to try, or for a connection not saved', async () => {
      const { api, id } = await unkept();
      await api.test({ connection: mysql(), id, password: password() });
      await api.test({ connection: mysql(), password: password(), keep: true });
      expect(secrets.held.size).toBe(0);
    });

    it('does not replace the password saved for another address', async () => {
      const api = await launch();
      const { body: saved } = await api.create({ ...mysql(), password: password() });
      const before = [...secrets.held.values()];
      const moved = { ...mysql(), host: 'localhost' };
      await api.test({ connection: moved, id: saved.id, password: password(), keep: true });
      expect([...secrets.held.values()]).toEqual(before);
    });

    it('says why it was not kept', async () => {
      const full: SecretStore = { ...memorySecrets(), set: () => Promise.reject(new Error('keychain is full')) };
      const api = await launch(full);
      const { body: saved } = await api.create(mysql());
      const answered = await api.test({ connection: mysql(), id: saved.id, password: password(), keep: true });
      expect(signedIn(answered)).toBe(true);
      expect(answered.passwordProblem).toContain('keychain is full');
    });
  });

  describe('asked every time', () => {
    const asking = () => ({ ...mysql(), askPassword: true });

    it('stores nothing, and asks on each connect', async () => {
      const api = await launch();
      const { body: saved } = await api.create({ ...asking(), password: password() });
      expect(saved.askPassword).toBe(true);
      expect(secrets.held.size).toBe(0);

      for (let connect = 0; connect < 2; connect++) {
        const asked = await api.test({ connection: asking(), id: saved.id });
        expect(asked).toEqual({ steps: [], passwordNeeded: expect.stringContaining('every time') });
        expect(signedIn(await api.test({ connection: asking(), id: saved.id, password: password() }))).toBe(true);
      }
      expect(secrets.held.size).toBe(0);
    });

    it('removes the password saved before', async () => {
      const api = await launch();
      const { body: saved } = await api.create({ ...mysql(), password: password() });
      await api.update(saved.id, asking());
      expect(secrets.held.size).toBe(0);

      const { body: back } = await api.update(saved.id, mysql());
      expect(back.askPassword).toBeUndefined();
    });
  });

  describe('where there is no keychain', () => {
    const refuse = async () => {
      throw new Error('no secret service');
    };
    const none: SecretStore = { get: refuse, set: refuse, delete: refuse };

    it('saves the connection, writes no password, and says why it was not kept', async () => {
      const api = await launch(none);
      const { status, body } = await api.create({ ...mysql(), password: 'typed-pa55-77b1' });
      expect(status).toBe(200);
      expect(body.passwordProblem).toContain('no secret service');
      expect((await api.list()).body.connections).toHaveLength(1);
      expect(written()).not.toContain('typed-pa55-77b1');
      expect(written()).not.toContain('passwordProblem');
    });

    it('asks on each connect of a saved connection, and says why', async () => {
      const api = await launch(none);
      const { body: saved } = await api.create(mysql());
      expect(saved.passwordProblem).toBeUndefined();

      const asked = await api.test({ connection: mysql(), id: saved.id });
      expect(asked.steps).toEqual([]);
      expect(asked.passwordNeeded).toMatch(/keychain.*no secret service/);
      expect(signedIn(await api.test({ connection: mysql(), id: saved.id, password: password() }))).toBe(true);
    });

    it('still duplicates and deletes', async () => {
      const api = await launch(none);
      const { body: saved } = await api.create(mysql());
      expect((await api.duplicate(saved.id)).status).toBe(200);
      const removed = await api.remove(saved.id);
      expect(removed.status).toBe(200);
      expect(removed.body.passwordProblem).toContain('no secret service');
      expect((await api.list()).body.connections).toHaveLength(1);
    });
  });

  it('deletes the password with the connection', async () => {
    const api = await launch();
    const { body: saved } = await api.create({ ...mysql(), password: password() });
    expect(secrets.held.size).toBe(1);
    expect((await api.remove(saved.id)).body).toEqual({});
    expect(secrets.held.size).toBe(0);
  });

  it('gives a duplicate its own copy of the password, which outlives the original', async () => {
    const api = await launch();
    const { body: saved } = await api.create({ ...mysql(), password: password() });
    const { body: copy } = await api.duplicate(saved.id);
    expect(secrets.held.size).toBe(2);

    await api.remove(saved.id);
    expect(signedIn(await api.test({ connection: mysql(), id: copy.id }))).toBe(true);
    expect(api.answered.join()).not.toContain(`"password"`);
  });

  it('refuses a password that is not text, and saves nothing', async () => {
    const api = await launch();
    expect(await api.create({ ...mysql(), password: 7 })).toMatchObject({ status: 400 });
    expect((await api.list()).body.connections).toEqual([]);
    expect(await api.test({ connection: mysql(), id: 7 })).toMatchObject({ message: expect.stringContaining('id') });
  });
});
