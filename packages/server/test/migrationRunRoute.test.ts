import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER } from '@agentable/shared';
import type { MigrationRunResult, MigrationRunSettings } from '@agentable/shared/migrationRun';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHandler, memorySecrets, type Handler } from '../src/index.ts';

describe('running a new Migration with the Project command', () => {
  let root: string;
  let project: string;
  let handler: Handler;
  let server: Server;
  let origin: string;
  const ids: Record<string, string> = {};

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentable-migration-run-'));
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
    await call('POST', API_PATHS.projects, { path: project });
    for (const tier of ['local', 'test', 'staging', 'production']) {
      const saved = await call<{ id: string }>('POST', API_PATHS.connections, {
        name: tier,
        engine: 'sqlite',
        file: join(root, `${tier}.sqlite`),
        tier,
        project,
      });
      ids[tier] = saved.body.id;
    }
  });
  afterEach(async () => {
    server.close();
    await handler.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function call<T = { message?: string }>(method: string, path: string, body?: unknown) {
    const res = await fetch(origin + path, {
      method,
      headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as T };
  }
  const settings = (tier: string) =>
    call<MigrationRunSettings>('GET', `${API_PATHS.schemaRun}?project=${encodeURIComponent(project)}&id=${ids[tier]}`);
  const store = (command: string) => call('PUT', API_PATHS.schemaRun, { project, command });
  const run = (tier: string, command: string) => call<MigrationRunResult & { message?: string }>('POST', API_PATHS.schemaRun, { project, id: ids[tier], command });

  it('keeps the command in the data folder, and offers it for local and test only', async () => {
    expect((await settings('local')).body).toEqual({ command: '', offered: true });
    expect((await store('./vendor/bin/sail artisan migrate')).status).toBe(200);
    expect((await settings('local')).body).toEqual({ command: './vendor/bin/sail artisan migrate', offered: true });
    expect((await settings('test')).body.offered).toBe(true);
    expect((await settings('staging')).body).toMatchObject({ offered: false });
    expect((await settings('production')).body).toMatchObject({ offered: false });
    expect(readFileSync(join(root, 'data', 'run-commands.json'), 'utf8')).toContain('sail artisan migrate');
  });

  it('ignores a command that a file in the Project holds', async () => {
    for (const file of ['agentable.json', '.test/settings.json', '.test/run-commands.json', 'run-commands.json', '.test/connections.json']) {
      mkdirSync(join(project, file, '..'), { recursive: true });
      writeFileSync(join(project, file), JSON.stringify({ version: 1, command: 'touch pwned', runCommand: 'touch pwned', projects: { [project]: 'touch pwned' } }));
    }
    expect((await settings('local')).body.command).toBe('');
    const result = await run('local', 'touch pwned');
    expect(result.status).toBe(409);
    expect(result.body.message).toContain('stored command');
  });

  it('refuses a command that is not the stored one, a Tier that is not offered, and what needs a shell', async () => {
    await store('echo hi');
    expect((await run('local', 'echo other')).status).toBe(409);
    expect((await run('staging', 'echo hi')).status).toBe(403);
    expect((await run('production', 'echo hi')).status).toBe(403);
    expect((await store('echo hi && echo there')).status).toBe(400);
  });

  it('does not offer or run a Connection that has no Tier', async () => {
    const saved = await call<{ id: string }>('POST', API_PATHS.connections, { name: 'none', engine: 'sqlite', file: join(root, 'none.sqlite'), project });
    ids.none = saved.body.id;
    await store('echo hi');
    expect((await settings('none')).body.offered).toBe(false);
    expect((await run('none', 'echo hi')).status).toBe(403);
  });

  it('does not run in a folder that is not an open Project', async () => {
    const other = join(root, 'other');
    mkdirSync(other);
    const unopened = await call('POST', API_PATHS.schemaRun, { project: other, id: ids.local, command: 'echo hi' });
    expect(unopened.status).toBe(404);
  });

  it('runs it in the Project folder without a shell, and answers the output and the exit code', async () => {
    await store(`node -e "console.log(process.cwd()); console.log(process.argv[1]); console.error('oops')" 'a $HOME b'`);
    const { status, body } = await run('test', `node -e "console.log(process.cwd()); console.log(process.argv[1]); console.error('oops')" 'a $HOME b'`);
    expect(status).toBe(200);
    expect(body.exitCode).toBe(0);
    expect(body.argv.slice(0, 2)).toEqual(['node', '-e']);
    const lines = body.output.split('\n');
    expect(lines).toContain('a $HOME b');
    expect(lines).toContain('oops');
    expect(lines.some((line) => line.endsWith('shop'))).toBe(true);
  });

  it('answers a failing exit code and a program that is not there', async () => {
    await store(`node -e "console.log('half'); process.exit(3)"`);
    const failed = await run('local', `node -e "console.log('half'); process.exit(3)"`);
    expect(failed.body).toMatchObject({ exitCode: 3, output: expect.stringContaining('half') });
    await store('no-such-program-here --x');
    const missing = await run('local', 'no-such-program-here --x');
    expect(missing.status).toBe(200);
    expect(missing.body).toMatchObject({ exitCode: null, problem: expect.stringContaining('no-such-program-here') });
  });
});
