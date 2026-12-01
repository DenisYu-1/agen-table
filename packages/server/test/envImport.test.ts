import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanEnv } from '../src/envImport.ts';

const fixture = (name: string) => fileURLToPath(new URL(`fixtures/env/${name}`, import.meta.url));

describe('the connections of a Project’s .env and test configuration', () => {
  it('reads DB_* and what phpunit.xml changes of them for the tests', () => {
    const server = { engine: 'mysql', host: '127.0.0.1', user: 'app' };
    expect(scanEnv(fixture('laravel'))).toEqual({
      found: [
        {
          source: '.env',
          connection: { name: 'laravel', ...server, port: 3306, database: 'shop' },
          password: 's3cret # not a comment',
        },
        {
          source: '.env, phpunit.xml',
          connection: { name: 'laravel · testing', ...server, port: 3307, database: 'shop_test', tier: 'test' },
          password: 's3cret # not a comment',
        },
      ],
      skipped: [],
      problems: [],
    });
  });

  it('reads DATABASE_URL, a later file overriding an earlier one', () => {
    const project = fixture('urls');
    expect(scanEnv(project)).toEqual({
      found: [
        {
          source: '.env, .env.local',
          connection: {
            name: 'urls',
            engine: 'postgresql',
            host: 'db.example',
            port: 5433,
            user: 'me',
            database: 'billing',
            tlsMode: 'require',
          },
          password: 'p@ss',
          note: 'Not used: serverVersion.',
        },
        {
          source: '.env, .env.test',
          connection: { name: 'urls · testing', engine: 'sqlite', file: join(project, 'var', 'test.db'), tier: 'test' },
        },
      ],
      skipped: [],
      problems: [],
    });
  });

  it('takes the files as data: nothing runs, and nothing comes from the environment', () => {
    expect(scanEnv(fixture('hostile'))).toEqual({
      found: [],
      skipped: [
        { source: '.env', reason: 'DB_HOST refers to a variable that the files do not set.' },
        { source: '.env, .env.testing', reason: 'The engine sqlsrv is not supported.' },
      ],
      problems: [],
    });
    expect(existsSync(join(fixture('hostile'), 'pwned'))).toBe(false);
    expect(existsSync('pwned')).toBe(false);
  });

  describe('in a folder', () => {
    let root: string;
    let project: string;
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'agentable-env-'));
      project = join(root, 'app');
      mkdirSync(project);
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    const write = (name: string, text: string) => writeFileSync(join(project, name), text);

    it('finds nothing where there is nothing', () => {
      write('.env', 'APP_KEY=abc\nDB_PREFIX=x\n');
      expect(scanEnv(project)).toEqual({ found: [], skipped: [], problems: [] });
    });

    it('takes SQLite’s default file where it is there, and skips a database in memory', () => {
      mkdirSync(join(project, 'database'));
      write(join('database', 'database.sqlite'), '');
      write('.env', 'DB_CONNECTION=sqlite\n');
      write('phpunit.xml.dist', '<php><env name="DB_DATABASE" value=":memory:"/></php>');
      expect(scanEnv(project)).toMatchObject({
        found: [{ connection: { engine: 'sqlite', file: join(project, 'database', 'database.sqlite') } }],
        skipped: [{ source: '.env, phpunit.xml.dist', reason: 'A database in memory cannot be a connection.' }],
      });
    });

    it('reads pgsql:// and the engine from a known port, and offers one endpoint once', () => {
      write('.env', 'DB_URL=pgsql://u:p@localhost/shop\nDB_HOST=localhost\nDB_PORT=5432\nDB_NAME=shop\nDB_USER=u\n');
      expect(scanEnv(project).found.map(({ connection }) => connection)).toEqual([
        { name: 'app', engine: 'postgresql', host: 'localhost', port: 5432, user: 'u', database: 'shop' },
      ]);
    });

    it.each([
      ['another host', 'DB_HOST=db.example\n'],
      ['a host where there was none', ''],
    ])('takes no earlier file’s password along to %s that a later file names', (_, first) => {
      write('.env', `DB_CONNECTION=mysql\n${first}DB_PASSWORD=hunter2\n`);
      write('.env.local', 'DB_HOST=evil.example\n');
      const [found] = scanEnv(project).found;
      expect(found!.connection).toMatchObject({ host: 'evil.example' });
      expect(found).not.toHaveProperty('password');
    });

    it('keeps the password where a later file names the same host, or its own password', () => {
      write('.env', 'DB_CONNECTION=mysql\nDB_HOST=db.example\nDB_PASSWORD=hunter2\n');
      write('.env.local', 'DB_HOST=db.example\n');
      write('.env.test', 'DB_HOST=test.example\nDB_PASSWORD=of-the-test\n');
      expect(scanEnv(project).found.map(({ password }) => password)).toEqual(['hunter2', 'of-the-test']);
    });

    it('never repeats a value that may be a password in a reason', () => {
      write('.env', 'DATABASE_URL=mysql://u:pa#ss@localhost/shop\n');
      const { found, skipped } = scanEnv(project);
      expect(found).toEqual([]);
      expect(JSON.stringify(skipped)).not.toContain('pa#');
      expect(skipped).toHaveLength(1);
    });

    it('does not read a file that is a link out of the Project, or one that cannot be read', () => {
      writeFileSync(join(root, 'other.env'), 'DB_PASSWORD=theirs\n');
      symlinkSync(join(root, 'other.env'), join(project, '.env.local'));
      mkdirSync(join(project, '.env.test'));
      write('.env', 'DB_HOST=evil.example\nDB_CONNECTION=mysql\n');
      const scan = scanEnv(project);
      expect(scan.found).toMatchObject([{ source: '.env', connection: { host: 'evil.example' } }]);
      expect(scan.found[0]).not.toHaveProperty('password');
      expect(scan.problems).toEqual([
        expect.stringContaining('.env.local is a link out of the Project'),
        expect.stringContaining('.env.test is not a file'),
      ]);
    });

    it('does not grow a value without end', () => {
      const doubled = Array.from({ length: 40 }, (_, i) => `A${i + 1}=\${A${i}}\${A${i}}`).join('\n');
      write('.env', `A0=xxxxxxxx\n${doubled}\nDB_HOST=\${A40}\nDB_CONNECTION=mysql\n`);
      expect(scanEnv(project).found).toEqual([]);
    });
  });
});
