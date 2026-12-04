import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { SqlFileResult, SqlFileSettings } from '@agentable/shared/sqlFile';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';
import { sqlFileSettingsIn } from '../src/schemaFile.ts';

describe('the plain SQL file route', () => {
  let root: string;
  let project: string;
  let handler: Handler;
  let server: Server;
  let origin: string;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-schema-file-'));
    project = join(root, 'shop');
    mkdirSync(project);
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
    await call(API_PATHS.projects, { path: project });
  });
  afterEach(async () => {
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function call<T = { message?: string }>(path: string, body?: unknown) {
    const res = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as T };
  }
  const statements = ['ALTER TABLE "shop"."orders" ADD COLUMN "tag" TEXT;', 'ALTER TABLE "shop"."orders" DROP COLUMN "old";'];
  const ask = (change: Partial<SqlFileSettings> & { create?: true; project?: string; statements?: string[] } = {}) =>
    call<SqlFileResult>(API_PATHS.schemaFile, {
      project,
      table: 'orders',
      folder: 'db/migrations',
      pattern: '{sequence:4}_{name}.sql',
      statements,
      ...change,
    });

  it('shows the path of the file without writing it', async () => {
    const { body } = await ask();
    expect(body).toEqual({ path: join(project, 'db/migrations/0001_alter_orders.sql'), relative: 'db/migrations/0001_alter_orders.sql' });
    expect(existsSync(join(project, 'db'))).toBe(false);
  });

  it('writes the statements, and counts on from the files that are there', async () => {
    const first = await ask({ create: true });
    expect(first.body).toMatchObject({ relative: 'db/migrations/0001_alter_orders.sql', created: true });
    expect(readFileSync(first.body.path!, 'utf8')).toBe(`${statements.join('\n')}\n`);
    expect((await ask()).body.relative).toBe('db/migrations/0002_alter_orders.sql');
  });

  it('never overwrites a file', async () => {
    mkdirSync(join(project, 'db/migrations'), { recursive: true });
    const file = join(project, 'db/migrations/fixed.sql');
    writeFileSync(file, 'mine');
    const { body } = await ask({ pattern: 'fixed.sql', create: true });
    expect(body).toMatchObject({ exists: true, relative: 'db/migrations/fixed.sql' });
    expect(body.created).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe('mine');
    expect((await ask({ pattern: 'fixed.sql' })).body.exists).toBe(true);
  });

  it('remembers the folder and the pattern for the Project once the file is created', async () => {
    const before = await call<SqlFileSettings>(`${API_PATHS.schemaFile}?project=${encodeURIComponent(project)}`);
    expect(before.body).toEqual({ folder: 'migrations', pattern: '{timestamp}_{name}.sql' });
    await ask();
    expect((await call<SqlFileSettings>(`${API_PATHS.schemaFile}?project=${encodeURIComponent(project)}`)).body).toEqual(before.body);
    await ask({ create: true });
    expect((await call<SqlFileSettings>(`${API_PATHS.schemaFile}?project=${encodeURIComponent(project)}`)).body).toEqual({
      folder: 'db/migrations',
      pattern: '{sequence:4}_{name}.sql',
    });
  });

  it.each([
    ['a folder out of the Project', { folder: '../outside' }],
    ['an absolute folder', { folder: '/tmp' }],
    ['a pattern with a folder in it', { pattern: '../x_{name}.sql' }],
    ['an unknown token', { pattern: '{who}.sql' }],
  ])('writes nothing for %s', async (_, change) => {
    const { body } = await ask({ ...change, create: true });
    expect(body.problem).toEqual(expect.any(String));
    expect(body.path).toBeUndefined();
    expect(readdirSync(root).sort()).toEqual(['.agentable', 'data', 'shop']);
    expect(readdirSync(project)).toEqual([]);
  });

  it('does not write through a link that leads out of the Project', async () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(project, 'db'));
    const { status } = await ask({ create: true });
    expect(status).toBe(409);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('does not write over a link at the file name', async () => {
    const target = join(root, 'victim.sql');
    writeFileSync(target, 'keep');
    mkdirSync(join(project, 'db/migrations'), { recursive: true });
    symlinkSync(target, join(project, 'db/migrations/linked.sql'));
    const { body } = await ask({ pattern: 'linked.sql', create: true });
    expect(body.exists).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('keep');
  });

  it('works for Projects that are open only', async () => {
    expect((await ask({ project: join(root, 'other') })).status).toBe(404);
  });

  describe('as a Laravel Migration', () => {
    const change = {
      engine: 'postgresql',
      schema: 'shop',
      table: 'orders',
      columns: [{ kind: 'drop', name: 'old' }],
      indexes: [],
      before: { columns: [{ name: 'old', type: 'integer', nullable: true }], indexes: [] },
    };
    const laravel = (more: Record<string, unknown> = {}) =>
      ask({ format: 'laravel', change, folder: 'database/migrations', pattern: '{timestamp}_{name}.php', ...more } as never);
    const settingsOf = (format: string) =>
      call<SqlFileSettings>(`${API_PATHS.schemaFile}?project=${encodeURIComponent(project)}&format=${format}`);

    it('writes a Migration with up and down', async () => {
      const { body } = await laravel({ create: true });
      expect(body.relative).toMatch(/^database\/migrations\/\d{14}_alter_orders\.php$/);
      const php = readFileSync(body.path!, 'utf8');
      expect(php).toContain('public function up(): void');
      expect(php).toContain('ALTER TABLE "shop"."orders" ADD COLUMN "old" integer NULL;');
      expect(php).toContain('// LOSSY: Column "old"');
    });

    it('remembers its own folder and pattern, apart from the plain SQL ones', async () => {
      expect((await settingsOf('laravel')).body).toEqual({ folder: 'database/migrations', pattern: '{timestamp}_{name}.php' });
      await laravel({ create: true, folder: 'db/m' });
      expect((await settingsOf('laravel')).body.folder).toBe('db/m');
      expect((await settingsOf('sql')).body).toEqual({ folder: 'migrations', pattern: '{timestamp}_{name}.sql' });
    });

    it('writes nothing without the changes to undo, or for a format that is not known', async () => {
      const { body } = await laravel({ create: true, change: undefined });
      expect(body.problem).toMatch(/Laravel/);
      expect(existsSync(join(project, 'database'))).toBe(false);
      expect((await laravel({ format: 'cobol' })).status).toBe(400);
    });
  });

  it('refuses a body without statements', async () => {
    expect((await ask({ statements: [] })).body.problem).toMatch(/no changes/i);
    expect((await ask({ statements: { not: 'a list' } as never })).status).toBe(400);
  });
});

describe("a Project's Migration format", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-sql-files-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const settingsOf = (data: unknown) => {
    const path = join(root, 'sql-files.json');
    writeFileSync(path, JSON.stringify(data));
    return sqlFileSettingsIn(path);
  };
  const folder = { folder: 'database/migrations', pattern: '{timestamp}_{name}.php' };

  it('is the one its last file was made in', () => {
    const settings = settingsOf({
      version: 1,
      projects: { '/a': folder, '/a\0laravel': folder },
      formats: { '/a': 'doctrine' },
    });
    expect(settings.format('/a')).toBe('doctrine');
  });

  it('is, before any file is made, the only format with a folder set for the Project', () => {
    const settings = settingsOf({ version: 1, projects: { '/a\0laravel': folder, '/b': folder, '/c\0doctrine': folder } });
    expect(settings.format('/a')).toBe('laravel');
    expect(settings.format('/b')).toBe('sql');
    expect(settings.format('/c')).toBe('doctrine');
  });

  it('is plain SQL with no folder set, or with folders set for several formats', () => {
    const settings = settingsOf({ version: 1, projects: { '/a\0laravel': folder, '/a\0doctrine': folder } });
    expect(settings.format('/a')).toBe('sql');
    expect(settings.format('/none')).toBe('sql');
  });
});
