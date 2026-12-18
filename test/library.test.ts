import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';

const repo = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

/** A child as a host would start it, without what Vitest sets for its own processes. */
function run(command: string, args: string[], cwd: string) {
  const env = { ...process.env };
  delete env.NODE_ENV;
  return execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Every file below a folder, as text. */
const files = (dir: string): { path: string; text: string }[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((path) => statSync(join(dir, path)).isFile())
    .map((path) => ({ path, text: readFileSync(join(dir, path), 'utf8') }));

describe('the library tarball', () => {
  const root = mkdtempSync(join(tmpdir(), 'agentable-library-'));
  const host = join(root, 'host');
  const installed = join(host, 'node_modules/agentable');

  beforeAll(() => {
    run('pnpm', ['build:library', join(root, 'out')], repo);
    // An empty folder: what the tarball needs comes with it, apart from React, which the host brings.
    mkdirSync(host);
    writeFileSync(join(host, 'package.json'), '{ "private": true, "type": "module" }');
    const tarball = join(root, 'out', `agentable-${version}.tgz`);
    const hostOwn = ['react@19', 'react-dom@19', '@types/react@19', '@types/node@24'];
    run('npm', ['install', '--no-audit', '--no-fund', tarball, ...hostOwn], host);
  }, 180_000);

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const inHost = (script: string) => run('node', ['--input-type=module', '-e', script], host);

  it('has a server entry that answers inside a plain node:http server', () => {
    const answer = inHost(`
      import { createServer } from 'node:http';
      import { createHandler, memorySecrets } from 'agentable/server';
      const handler = createHandler({ token: 't', dataDir: 'data', homeDir: '.', secrets: memorySecrets(),
        store: { id: 'host', label: 'Host', projectFolder: '.host' } });
      const server = createServer(handler).listen(0, '127.0.0.1', async () => {
        const url = 'http://127.0.0.1:' + server.address().port + '/api/info';
        console.log(await (await fetch(url, { headers: { 'x-agentable-token': 't' } })).text());
        server.close();
        await handler.close();
      });
    `);
    expect(JSON.parse(answer)).toEqual({ name: 'Agentable', version });
  });

  // The host is run with --input-type=module, which a worker started from source text inherits.
  it('tests a SQLite connection from its bundled server, in a worker', () => {
    const answer = inHost(`
      import { createServer } from 'node:http';
      import { resolve } from 'node:path';
      import { DatabaseSync } from 'node:sqlite';
      import { createHandler } from 'agentable/server';
      const file = resolve('probe.sqlite');
      new DatabaseSync(file).exec('CREATE TABLE t (id INTEGER)');
      const handler = createHandler({ token: 't', dataDir: 'data', homeDir: '.',
        store: { id: 'host', label: 'Host', projectFolder: '.host' } });
      const server = createServer(handler).listen(0, '127.0.0.1', async () => {
        const url = 'http://127.0.0.1:' + server.address().port + '/api/test-connection';
        const res = await fetch(url, { method: 'POST', body: JSON.stringify({ connection: { engine: 'sqlite', file } }),
          headers: { 'x-agentable-token': 't', 'content-type': 'application/json' } });
        console.log(await res.text());
        server.close();
        await handler.close();
      });
    `);
    expect(JSON.parse(answer).steps).toMatchObject([
      { id: 'open', status: 'ok' },
      { id: 'version', status: 'ok' },
    ]);
  });

  it('makes the sample database from its bundled server', () => {
    const answer = inHost(`
      import { createServer } from 'node:http';
      import { existsSync } from 'node:fs';
      import { createHandler, memorySecrets } from 'agentable/server';
      const handler = createHandler({ token: 't', dataDir: 'sample-data', homeDir: '.', secrets: memorySecrets(),
        store: { id: 'host', label: 'Host', projectFolder: '.host' } });
      const server = createServer(handler).listen(0, '127.0.0.1', async () => {
        const url = 'http://127.0.0.1:' + server.address().port + '/api/sample';
        const { file } = await (await fetch(url, { method: 'POST', headers: { 'x-agentable-token': 't' } })).json();
        console.log(existsSync(file));
        server.close();
        await handler.close();
      });
    `);
    expect(answer.trim()).toBe('true');
  });

  // One copy of zod: a host reads the schemas with its own.
  it("lends its tools with schemas of the host's zod", () => {
    expect(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).peerDependencies).toHaveProperty('zod');
    expect(existsSync(join(installed, 'node_modules/zod'))).toBe(false);
    const names = inHost(`
      import { z } from 'zod';
      import { createHandler, memorySecrets } from 'agentable/server';
      const handler = createHandler({ token: 't', dataDir: 'data', homeDir: '.', secrets: memorySecrets(),
        store: { id: 'host', label: 'Host', projectFolder: '.host' } });
      console.log(handler.mcp.tools.map((tool) => z.object(tool.inputSchema) && tool.name).join());
      await handler.close();
    `);
    expect(names.trim()).toBe('db_connections,db_describe,db_query,db_execute');
  });

  it('has a component entry and a stylesheet that load', () => {
    const out = inHost(`
      import { createElement } from 'react';
      import { renderToString } from 'react-dom/server';
      import { Agentable, createFetchJson } from 'agentable/react';
      const props = { fetchJson: createFetchJson('t', '/embedded'), theme: 'dark', onThemeChange() {} };
      console.log(renderToString(createElement(Agentable, props)));
      console.log(import.meta.resolve('agentable/style.css'));
    `);
    expect(out).toContain('class="agentable dark"');
    expect(out).toContain('node_modules/agentable/style.css');
  });

  it('leaves React to the host', () => {
    const bundle = readFileSync(join(installed, 'react.js'), 'utf8');
    expect(bundle).toMatch(/from ["']react["']/);
    expect(bundle).toMatch(/from ["']react\/jsx-runtime["']/);
    expect(bundle).not.toContain('__CLIENT_INTERNALS_DO_NOT_USE');
    expect(bundle).not.toContain('react.transitional.element');
  });

  it('has types for a TypeScript host', () => {
    writeFileSync(
      join(host, 'host.ts'),
      `import { createHandler, type Handler, type HandlerOptions, type McpTool } from 'agentable/server';
       import { Agentable, createFetchJson, type AgentableProps, type Theme } from 'agentable/react';
       const options: HandlerOptions = { token: 't', dataDir: 'd', homeDir: 'h',
         store: { id: 'host', label: 'Host', projectFolder: '.host' }, origin: 'https://host.example' };
       const handler: Handler = createHandler(options);
       const theme: Theme = 'dark';
       const props: AgentableProps = { fetchJson: createFetchJson('t'), theme, onThemeChange: (next: Theme) => next };
       // @ts-expect-error a theme the host drives needs somewhere to send the user's choice
       const stuck: AgentableProps = { fetchJson: createFetchJson('t'), theme };
       // @ts-expect-error the store identity is not optional
       const nameless: HandlerOptions = { token: 't', dataDir: 'd', homeDir: 'h' };
       const tools: readonly McpTool[] = handler.mcp.tools;
       export { Agentable, handler, props, stuck, nameless, tools };
      `,
    );
    const options = ['--noEmit', '--strict', '--module', 'esnext', '--moduleResolution', 'bundler', '--target', 'es2023'];
    expect(run('node', [tsc, ...options, '--lib', 'es2023,dom', '--types', 'node', 'host.ts'], host)).toBe('');
  }, 60_000);

  it('carries its own license and the one of each bundled font', () => {
    expect(readFileSync(join(installed, 'LICENSE'), 'utf8')).toMatch(/Apache License\s+Version 2\.0/);
    for (const font of ['barlow', 'barlow-condensed', 'jetbrains-mono']) {
      const text = readFileSync(join(installed, `licenses/${font}-OFL.txt`), 'utf8');
      expect(text).toContain('SIL OPEN FONT LICENSE Version 1.1');
    }
  });

  it('never names UpsIDE', () => {
    const sources = ['shared', 'server', 'app'].flatMap((name) => files(join(repo, 'packages', name, 'src')));
    for (const { path, text } of [...files(installed), ...sources]) expect(`${path}\n${text}`).not.toMatch(/upside/i);
  });
});

describe('the output folder of pnpm build:library', () => {
  it('is refused, and nothing in it deleted, when it holds anything a build did not leave', () => {
    const out = mkdtempSync(join(tmpdir(), 'agentable-library-out-'));
    onTestFinished(() => rmSync(out, { recursive: true, force: true }));
    writeFileSync(join(out, 'keep.txt'), 'mine');
    expect(() => run('pnpm', ['build:library', out], repo)).toThrow('did not write');
    expect(existsSync(join(out, 'keep.txt'))).toBe(true);
  }, 60_000);
});
