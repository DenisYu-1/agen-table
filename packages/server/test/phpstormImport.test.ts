import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanPhpStorm } from '../src/phpstormImport.ts';

const fixture = (name: string) => fileURLToPath(new URL(`fixtures/phpstorm/${name}`, import.meta.url));
const HOME = '/home/me';
const BOTH = '.idea/dataSources.xml, .idea/dataSources.local.xml';

describe('the data sources of a PhpStorm project', () => {
  const project = fixture('shop');
  const scan = () => scanPhpStorm(project, HOME);

  it('reads each one, with the user of the local file and no password', () => {
    expect(scan().found[0]).toEqual({
      source: BOTH,
      connection: {
        name: 'shop@localhost',
        engine: 'mysql',
        host: 'localhost',
        port: 3307,
        user: 'app',
        database: 'shop',
      },
      note: 'Not used: serverTimezone.',
    });
    expect(scan().found[2]).toEqual({
      source: '.idea/dataSources.xml',
      connection: { name: 'fixtures', engine: 'sqlite', file: join(project, 'var', 'data.db') },
    });
    expect(JSON.stringify(scan())).not.toContain('hunter2');
  });

  it('reads the SSH tunnel and the TLS settings, with the IDE’s names for folders', () => {
    expect(scan().found[1]).toEqual({
      source: `${BOTH}, .idea/sshConfigs.xml`,
      connection: {
        name: 'reports',
        engine: 'postgresql',
        host: 'db.internal',
        port: 5432,
        user: 'analyst',
        database: 'reports',
        tlsMode: 'verify-full',
        tlsCa: join(project, 'certs', 'ca.pem'),
        tlsCert: '/home/me/certs/client.pem',
        tlsKey: join(project, 'certs', 'client.key'),
        sshHost: 'bastion.example',
        sshPort: 2222,
        sshUser: 'jump',
        sshAuth: 'key',
        sshKey: '/home/me/.ssh/id_ed25519',
      },
    });
  });

  it('lists the unsupported engines as skipped, with the reason', () => {
    expect(scan()).toMatchObject({
      skipped: [
        { source: '.idea/dataSources.xml', reason: 'cache: The engine redis is not supported.' },
        { source: '.idea/dataSources.xml', reason: 'events: The engine mongodb is not supported.' },
      ],
      problems: [],
    });
  });
});

describe('a PhpStorm project that cannot be trusted or fully read', () => {
  let root: string;
  let project: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-phpstorm-'));
    project = join(root, 'app');
    mkdirSync(join(project, '.idea'), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, body: string, prolog = '') =>
    writeFileSync(join(project, '.idea', file), `${prolog}<project>${body}</project>`);
  const source = (url: string, name = 'db', uuid = '1') =>
    `<data-source name="${name}" uuid="${uuid}"><jdbc-url>${url}</jdbc-url></data-source>`;
  const scan = () => scanPhpStorm(project, HOME);

  it('finds nothing where there is nothing', () => {
    expect(scan()).toEqual({ found: [], skipped: [], problems: [] });
  });

  it('follows no external entity, and expands none a DTD declares', () => {
    writeFileSync(join(root, 'secret'), 'stolen.example');
    for (const declared of [`SYSTEM "file://${join(root, 'secret')}"`, '"declared.example"']) {
      write('dataSources.xml', source('jdbc:mysql://&xxe;/shop'), `<!DOCTYPE project [<!ENTITY xxe ${declared}>]>`);
      expect(scan()).toEqual({
        found: [],
        skipped: [],
        problems: ['.idea/dataSources.xml is not valid XML and was not read.'],
      });
    }
  });

  it('does not repeat what a broken file or URL says, which may be a password', () => {
    write('dataSources.xml', source('jdbc:mysql://u:hunter2#x@localhost/shop'));
    write('dataSources.local.xml', '<data-source uuid="1"><user-name>hunter2</wrong>');
    const result = scan();
    expect(result.skipped).toHaveLength(1);
    expect(result.problems).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });

  it('does not read a file that is a link out of the Project', () => {
    writeFileSync(join(root, 'theirs.xml'), `<project>${source('jdbc:mysql://theirs/shop')}</project>`);
    symlinkSync(join(root, 'theirs.xml'), join(project, '.idea', 'dataSources.xml'));
    expect(scan()).toMatchObject({ found: [], problems: [expect.stringContaining('link out of the Project')] });
  });

  it('says when an SSH tunnel or a path is known to the IDE only', () => {
    write(
      'dataSources.xml',
      source('jdbc:postgresql://localhost/shop') + source('jdbc:sqlite:$APPLICATION_CONFIG_DIR$/a.db', 'console', '2'),
    );
    write(
      'dataSources.local.xml',
      `<data-source uuid="1">
        <ssh-properties><enabled>true</enabled><ssh-config-id>global</ssh-config-id></ssh-properties>
        <ssl-config><enabled>true</enabled><ca-cert>$APPLICATION_CONFIG_DIR$/ca.pem</ca-cert></ssl-config>
      </data-source>`,
    );
    const { found, skipped } = scan();
    expect(found).toHaveLength(1);
    expect(found[0]!.connection).toMatchObject({ host: 'localhost', tlsMode: 'require' });
    expect(found[0]!.connection).not.toHaveProperty('sshHost');
    expect(found[0]!.connection).not.toHaveProperty('tlsCa');
    expect(found[0]!.note).toContain('SSH tunnel that could not be read');
    expect(found[0]!.note).toContain('Not used: ca-cert');
    expect(skipped).toMatchObject([{ reason: 'console: A path in it names a folder that only the IDE knows.' }]);
  });

  it('offers and skips each thing once', () => {
    const twice = source('jdbc:mysql://localhost/shop') + source('jdbc:redis://localhost', 'cache');
    write('dataSources.xml', twice + twice);
    expect(scan().found).toHaveLength(1);
    expect(scan().skipped).toHaveLength(1);
  });
});
