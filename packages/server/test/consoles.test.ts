import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type ConsoleExplainResult, type ConsoleRunResult, type SavedConnection } from '@agentable/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createWorkerDatabases, type WorkerDatabases } from '../../../test/engines.ts';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('Consoles', () => {
  let root: string;
  let databases: WorkerDatabases;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    databases = await createWorkerDatabases(Number(process.env.VITEST_POOL_ID));
    await databases.query('sqlite', 'CREATE TABLE orders (id INTEGER)');
    await databases.query('sqlite', 'INSERT INTO orders VALUES (1), (2)');
  });
  afterAll(() => databases.drop());

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-consoles-'));
    handler = createHandler({
      token: 'secret',
      dataDir: join(root, 'data'),
      homeDir: root,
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

  async function call<T = { message?: string }>(path: string, method = 'GET', body?: unknown) {
    const res = await fetch(origin + path, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  const create = async (connection: object) =>
    (await call<SavedConnection>(API_PATHS.connections, 'POST', { name: 'Shop', ...connection })).body.id;
  const lite = (more: object = {}) => create({ engine: 'sqlite', file: databases.sqlite.file, ...more });
  const run = (id: string, console: string, sql: string, answers: object = {}) =>
    call<ConsoleRunResult & { message?: string }>(API_PATHS.consoleRun, 'POST', { id, console, sql, ...answers });
  const close = (console: string) => call(`${API_PATHS.consoles}?console=${console}`, 'DELETE');
  /** A temporary table is seen by the session that made it, and by no other. */
  const mark = (id: string, console: string) => run(id, console, 'CREATE TEMP TABLE mine (id INTEGER)');
  const marked = async (id: string, console: string) =>
    !('error' in (await run(id, console, 'SELECT * FROM mine')).body.outcomes![0]!);

  it('runs SQL on the Connection, with the time it took and the version of the server', async () => {
    const id = await lite();
    const { status, body } = await run(id, 'one', 'SELECT id FROM orders ORDER BY id');
    expect(status).toBe(200);
    expect(body.outcomes).toEqual([
      {
        from: 0,
        to: 33,
        columns: [{ name: 'id', numeric: true }],
        rows: [['1'], ['2']],
        ms: expect.any(Number),
      },
    ]);
    expect(body.serverVersion).toMatch(/^3\.\d+/);
  });

  it("answers the database's message for a statement it refuses", async () => {
    const id = await lite();
    const { status, body } = await run(id, 'one', 'SELECT * FROM nowhere');
    expect(status).toBe(200);
    expect(body.outcomes).toEqual([{ from: 0, to: 21, error: 'no such table: nowhere', ms: expect.any(Number) }]);
  });

  it('runs several statements in order, each with its result and its place', async () => {
    const id = await lite();
    const sql = "CREATE TEMP TABLE n (v TEXT);\n-- then; more\nINSERT INTO n VALUES ('a;b'); SELECT v FROM n;";
    const { body } = await run(id, 'one', sql);
    expect(body.outcomes!.map(({ from, to }) => sql.slice(from, to))).toEqual([
      'CREATE TEMP TABLE n (v TEXT)',
      "INSERT INTO n VALUES ('a;b')",
      'SELECT v FROM n',
    ]);
    expect(body.outcomes![1]).toMatchObject({ affected: 1 });
    expect(body.outcomes![2]).toMatchObject({ rows: [['a;b']] });
    expect(body.notRun).toBeUndefined();
  });

  it('stops at the first error, saying how much it left', async () => {
    const id = await lite();
    await mark(id, 'one');
    const sql = 'INSERT INTO mine VALUES (1); SELECT * FROM nowhere; INSERT INTO mine VALUES (2); SELECT 3';
    const { body } = await run(id, 'one', sql);
    expect(body.outcomes).toMatchObject([{ affected: 1 }, { from: 29, error: 'no such table: nowhere' }]);
    expect(body.notRun).toBe(2);
    expect((await run(id, 'one', 'SELECT id FROM mine')).body.outcomes).toMatchObject([{ rows: [['1']] }]);
  });

  it('says where the database found fault, and splits by the delimiter it is given', async () => {
    const { host, port, user, database, password } = databases.mysql;
    const id = await create({ engine: 'mysql', host, port, user, database, tlsMode: 'prefer' });
    const body = { id, console: 'one', password, sql: 'SELECT 1; SELECT 2$$ SELECT FROM$$', delimiter: '$$' };
    const { outcomes } = (await call<ConsoleRunResult>(API_PATHS.consoleRun, 'POST', body)).body;
    // The first is two statements to the server, which takes one at a time.
    expect(outcomes).toMatchObject([{ from: 0, to: 18, error: expect.stringContaining('SELECT 2'), at: 10 }]);
  });

  it('runs nothing of a text that holds no statement', async () => {
    const id = await lite();
    expect((await run(id, 'one', '-- nothing; at all')).body.outcomes).toEqual([]);
  });

  it('rejects writes on a Read-only connection', async () => {
    const id = await lite({ readOnly: true });
    const { body } = await run(id, 'one', 'DELETE FROM orders');
    expect(body.outcomes?.[0]).toMatchObject({ error: expect.stringMatching(/read only/i) });
    expect(await databases.query('sqlite', 'SELECT id FROM orders')).toHaveLength(2);
  });

  it('gives each Console a session of its own, kept from run to run', async () => {
    const id = await lite();
    await mark(id, 'one');
    expect(await marked(id, 'one')).toBe(true);
    expect(await marked(id, 'two')).toBe(false);
  });

  it('closes the session with its Console', async () => {
    const id = await lite();
    await mark(id, 'one');
    await mark(id, 'two');
    expect((await close('one')).status).toBe(200);
    expect(await marked(id, 'one')).toBe(false);
    expect(await marked(id, 'two')).toBe(true);
    expect((await close('never')).status).toBe(200);
  });

  it('opens one session for runs that arrive together', async () => {
    const id = await lite();
    await Promise.all([mark(id, 'one'), run(id, 'one', 'SELECT 1')]);
    expect(await marked(id, 'one')).toBe(true);
  });

  it('opens a new session once the Connection leads elsewhere, but not for a new name', async () => {
    const id = await lite();
    await mark(id, 'one');
    const change = (more: object) =>
      call(`${API_PATHS.connections}/${id}`, 'PUT', {
        name: 'Shop',
        engine: 'sqlite',
        file: databases.sqlite.file,
        ...more,
      });
    await change({ name: 'Store' });
    expect(await marked(id, 'one')).toBe(true);
    await change({ readOnly: true });
    expect(await marked(id, 'one')).toBe(false);
    expect((await run(id, 'one', 'DELETE FROM orders')).body.outcomes?.[0]).toHaveProperty('error');
  });

  it('answers 404 for a Connection that was deleted', async () => {
    const id = await lite();
    await mark(id, 'one');
    await call(`${API_PATHS.connections}/${id}`, 'DELETE');
    const { status, body } = await run(id, 'one', 'SELECT 1');
    expect(status).toBe(404);
    expect(body.message).toMatch(/no such connection/);
  });

  it('asks for what it takes to connect, and says why it could not', async () => {
    const { host, port, user, database, password } = databases.mariadb;
    const id = await create({ engine: 'mariadb', host, port, user, database });
    const asked = (await run(id, 'one', 'SELECT 1')).body;
    expect(asked.passwordNeeded).toBeTruthy();
    expect(asked.outcomes).toBeUndefined();
    const wrong = await run(id, 'one', 'SELECT 1', { password: 'not it' });
    expect(wrong.status).toBe(500);
    expect(wrong.body.message).toMatch(/Access denied/);
    expect((await run(id, 'one', 'SELECT 1 AS one', { password })).body.outcomes?.[0]).toMatchObject({ rows: [['1']] });
    // The session is there: nothing is asked again.
    expect((await run(id, 'one', 'SELECT 2 AS two')).body.outcomes?.[0]).toMatchObject({ rows: [['2']] });
  });

  it('opens a new session for one that the server ended', async () => {
    const { host, port, user, database, password } = databases.postgresql;
    const id = await create({ engine: 'postgresql', host, port, user, database, tlsMode: 'prefer' });
    const first = (await run(id, 'one', 'SELECT pg_backend_pid()', { password })).body.outcomes![0] as { rows: string[][] };
    await databases.query('postgresql', `SELECT pg_terminate_backend(${first.rows[0]![0]})`);
    await expect
      .poll(async () => (await run(id, 'one', 'SELECT 1 AS one', { password })).body.outcomes?.[0])
      .toMatchObject({ rows: [['1']] });
  });

  it('refuses a request without a Console, a Connection or SQL', async () => {
    const id = await lite();
    for (const body of [{ id, sql: 'SELECT 1' }, { id, console: 'one' }, { console: 'one', sql: 'SELECT 1' }, { id, console: 'one', sql: '', delimiter: '' }]) {
      expect((await call(API_PATHS.consoleRun, 'POST', body)).status).toBe(400);
    }
    expect((await call(API_PATHS.consoles, 'DELETE')).status).toBe(400);
  });

  it('takes more SQL than a megabyte', async () => {
    const id = await lite();
    const { status, body } = await run(id, 'one', `SELECT 1 AS one -- ${'x'.repeat(2_000_000)}`);
    expect(status).toBe(200);
    expect(body.outcomes?.[0]).toHaveProperty('rows');
  });

  /** The numbers from 1 to `count`, as rows. */
  const counting = (count: number) =>
    `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ${count}) SELECT n FROM c`;
  /** Much work before the one row of its answer. */
  const SLOW = `SELECT count(*) FROM (${counting(1_000_000_000)}) AS numbers`;
  type More = { rows: string[][]; more?: true; ms: number; message?: string };
  const more = (console: string) => call<More>(API_PATHS.consoleMore, 'POST', { console });
  const cancel = (console: string) => call(API_PATHS.consoleCancel, 'POST', { console });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** A run is under way by now: nothing says when its statement started. */
  const underWay = () => wait(700);
  const onServer = async (engine: 'mysql' | 'mariadb' | 'postgresql') => {
    const { host, port, user, database, password } = databases[engine];
    return { id: await create({ engine, host, port, user, database, tlsMode: 'prefer' }), password };
  };

  it('answers a huge result a page at a time', async () => {
    const id = await lite();
    const [first] = (await run(id, 'one', counting(1200))).body.outcomes!;
    expect(first).toMatchObject({ more: true });
    expect((first as { rows: string[][] }).rows).toHaveLength(500);
    const second = (await more('one')).body;
    expect(second).toMatchObject({ more: true, ms: expect.any(Number) });
    expect(second.rows[0]).toEqual(['501']);
    const last = (await more('one')).body;
    expect(last.more).toBeUndefined();
    expect(last.rows.at(-1)).toEqual(['1200']);
    const none = await more('one');
    expect(none.status).toBe(500);
    expect(none.body.message).toMatch(/no longer being read/);
    expect((await more('never')).body.message).toMatch(/no longer being read/);
  });

  it('keeps the rest of the last result only', async () => {
    const id = await lite();
    const { outcomes } = (await run(id, 'one', `${counting(600)}; SELECT 2`)).body;
    // The first has more rows, which the second ended the reading of.
    expect(outcomes).toMatchObject([{ more: true }, { rows: [['2']] }]);
    expect((await more('one')).status).toBe(500);
  });

  it('reads all that a write answers: none of it may be left undone', async () => {
    const id = await lite();
    await mark(id, 'one');
    const [written] = (await run(id, 'one', `INSERT INTO mine ${counting(700)} RETURNING id`)).body.outcomes!;
    expect((written as { rows: string[][] }).rows).toHaveLength(700);
    expect(written).not.toHaveProperty('more');
  });

  it('cancels the statement that runs, leaving the rest, and the Console stays usable', async () => {
    const { id, password } = await onServer('postgresql');
    await run(id, 'one', 'CREATE TEMP TABLE mine (id INTEGER)', { password });
    const running = run(id, 'one', 'SELECT pg_sleep(60); SELECT 2; SELECT 3');
    await underWay();
    expect((await cancel('one')).status).toBe(200);
    expect((await running).body).toMatchObject({
      cancelled: true,
      notRun: 2,
      outcomes: [{ error: expect.stringMatching(/cancel/) }],
    });
    // The same session still.
    expect(await marked(id, 'one')).toBe(true);
  });

  it('stops between statements, also when the one that runs ends well', async () => {
    const { id, password } = await onServer('mysql');
    await run(id, 'one', 'CREATE TEMPORARY TABLE mine (id INTEGER)', { password });
    // MySQL answers a SLEEP that is stopped as if it had run out.
    const running = run(id, 'one', 'SELECT SLEEP(60); INSERT INTO mine VALUES (1)');
    await underWay();
    await cancel('one');
    expect((await running).body).toMatchObject({ cancelled: true, notRun: 1 });
    expect((await run(id, 'one', 'SELECT * FROM mine')).body.outcomes).toMatchObject([{ rows: [] }]);
  });

  it('says that the session was ended where SQLite could not stop otherwise, and opens a new one', async () => {
    const id = await lite();
    await mark(id, 'one');
    const running = run(id, 'one', SLOW);
    await underWay();
    await cancel('one');
    expect((await running).body).toMatchObject({
      cancelled: true,
      outcomes: [{ error: expect.stringMatching(/ending the session/) }],
    });
    expect(await marked(id, 'one')).toBe(false);
  });

  it('runs nothing of what is cancelled while it is still connecting', async () => {
    const id = await lite();
    const running = run(id, 'one', 'DELETE FROM orders');
    // Opening a SQLite session starts a process: it is not open this soon.
    await wait(20);
    await cancel('one');
    expect((await running).body).toMatchObject({ cancelled: true, outcomes: [], notRun: 1 });
    expect(await databases.query('sqlite', 'SELECT id FROM orders')).toHaveLength(2);
    expect((await cancel('never')).status).toBe(200);
  });

  it('cancels what runs when its Console is closed', async () => {
    const { id, password } = await onServer('mariadb');
    await run(id, 'one', 'SELECT 1', { password });
    const running = run(id, 'one', 'SELECT SLEEP(61.5)');
    await underWay();
    await close('one');
    await running;
    const asking = "SELECT id FROM information_schema.processlist WHERE info = 'SELECT SLEEP(61.5)'";
    await expect.poll(() => databases.query('mariadb', asking)).toEqual([]);
  });

  it('ends the reading of a result before another Console writes to the same Connection', async () => {
    const id = await lite();
    await run(id, 'one', `SELECT c.n FROM orders, (${counting(600)}) AS c`);
    // SQLite locks the file for as long as a result of it is being read.
    const { body } = await run(id, 'two', 'INSERT INTO orders VALUES (3)');
    expect(body.outcomes).toMatchObject([{ affected: 1 }]);
    expect((await more('one')).body.message).toMatch(/no longer being read/);
    await run(id, 'two', 'DELETE FROM orders WHERE id = 3');
  });

  it('ends the reading of a result that is left alone for long', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const id = await lite();
    await run(id, 'one', counting(5000));
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect((await more('one')).body.rows).toHaveLength(500);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000);
    expect((await more('one')).body.message).toMatch(/no longer being read/);
  });

  it('refuses to read on or to cancel without a Console', async () => {
    expect((await call(API_PATHS.consoleMore, 'POST', {})).status).toBe(400);
    expect((await call(API_PATHS.consoleCancel, 'POST', { console: 1 })).status).toBe(400);
  });

  const explain = (id: string, console: string, sql: string, more: object = {}) =>
    call<ConsoleExplainResult>(API_PATHS.consoleExplain, 'POST', { id, console, sql, ...more });

  it("explains a statement in the Console's session, without running it", async () => {
    const id = await lite();
    await run(id, 'one', 'CREATE TEMP TABLE mine (id INTEGER)');
    const { status, body } = await explain(id, 'one', 'DELETE FROM mine WHERE id = 1');
    expect(status).toBe(200);
    expect(body).toMatchObject({ plan: [{ type: 'SCAN', object: 'mine' }], ms: expect.any(Number) });
    expect(body.serverVersion).toMatch(/^3\.\d+/);
    expect((await explain(id, 'one', 'DELETE FROM orders')).status).toBe(200);
    expect((await run(id, 'one', 'SELECT id FROM orders')).body.outcomes![0]).toMatchObject({ rows: [['1'], ['2']] });
  });

  it('says why there is no plan', async () => {
    const id = await lite();
    expect((await explain(id, 'one', 'SELECT * FROM nowhere')).body.failure?.error).toMatch(/nowhere/);
    expect((await explain(id, 'one', 'SELECT 1; SELECT 2')).body.failure?.error).toBe('Explain takes one statement');
    expect((await explain(id, 'one', '-- nothing')).body.failure?.error).toBe('Explain takes one statement');
    expect((await explain(id, 'one', 'SELECT 1$$', { delimiter: '$$' })).body.plan).toBeDefined();
  });

  it('asks for what explaining needs to connect', async () => {
    const { host, port, user, database, password } = databases.postgresql;
    const id = await create({ engine: 'postgresql', host, port, user, database, tlsMode: 'prefer' });
    expect((await explain(id, 'one', 'SELECT 1')).body).toHaveProperty('passwordNeeded');
    expect((await explain(id, 'one', 'SELECT 1', { password })).body.plan).toMatchObject([{ type: 'Result' }]);
    expect((await explain(id, 'one', 'SELECT 1\n  FROM FROM x')).body.failure?.at).toBe(16);
  });
});
