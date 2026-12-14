/**
 * The Connections that a Project's `.env` files and test configuration describe. The files are untrusted: they
 * are read as data, nothing in them is run, and nothing is taken from this process's environment.
 */
import { existsSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { ConnectionInput, EnvFileScan, ImportSkipped, Tier } from '@agentable/shared';
import { DEFAULT_PORTS, parseConnectionUrl } from '@agentable/shared/connectionUrl';
import { inputOf, mapPaths } from './connections.ts';
import { httpError } from './jsonFile.ts';
import { projectReader, sameDatabase, type Found, type Scan } from './importing.ts';

/** Each file overrides those before it. */
const APP_FILES = ['.env', '.env.local'];
const TEST_FILES = ['.env.test', '.env.testing', '.env.test.local'];
/** PHPUnit reads the first of these that is there. */
const PHPUNIT_FILES = ['phpunit.xml', 'phpunit.dist.xml', 'phpunit.xml.dist'];

const DB_VARIABLE = /^(DB_|DATABASE_URL$)/;
/** References that double a value would otherwise fill the memory. */
const MAX_VALUE = 4096;

/** A value of null refers to a variable that the files do not set. */
type Variables = Map<string, string | null>;
type Assignment = [name: string, value: string, expand: boolean];

const ASSIGNMENT =
  /^[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.]*)[ \t]*=[ \t]*(?:'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|([^\r\n]*))/gm;

const dotenv = (text: string): Assignment[] =>
  Array.from(text.replace(/^\uFEFF/, '').matchAll(ASSIGNMENT), ([, name = '', single, double, bare]) => {
    if (single !== undefined) return [name, single, false];
    return [name, double ?? (bare ?? '').replace(/(^|\s)#.*$/, '').trim(), true];
  });

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

const unescapeXml = (text: string) =>
  text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(lt|gt|quot|apos|amp));/gi, (whole, hex, decimal, named) => {
    if (named) return ENTITIES[named] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** The `<env>` and `<server>` elements. No XML parser: so no entity, DTD or include is ever followed. */
function phpunit(text: string): Assignment[] {
  const elements = text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .matchAll(/<(?:env|server)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))+)\s*\/?>/g);
  return Array.from(elements, ([, attributes = '']) => {
    const found = new Map(
      Array.from(attributes.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g), ([, name, double, single]) => [
        name,
        unescapeXml(double ?? single ?? ''),
      ]),
    );
    return [found.get('name') ?? '', found.get('value') ?? '', false];
  });
}

/** `${NAME}` stands for what the files set before; `\` escapes, as in a double-quoted value. */
function expanded(value: string, variables: Variables): string | null {
  let missing = false;
  const result = value.replace(/\\([\\"$nrt])|\$\{([A-Za-z_]\w*)\}/g, (_, escaped: string, name: string) => {
    if (escaped) return { n: '\n', r: '\r', t: '\t' }[escaped] ?? escaped;
    const found = variables.get(name);
    if (typeof found !== 'string') missing = true;
    return found ?? '';
  });
  return missing || result.length > MAX_VALUE ? null : result;
}

/** What is wrong with what the files say. Its message is shown, so it repeats nothing that may be secret. */
class Skip extends Error {}

const ENGINE_NAMES = new Map<string, ConnectionInput['engine']>([
  ['mysql', 'mysql'],
  ['mysqli', 'mysql'],
  ['mysql2', 'mysql'],
  ['pdo_mysql', 'mysql'],
  ['mariadb', 'mariadb'],
  ['pgsql', 'postgresql'],
  ['pdo_pgsql', 'postgresql'],
  ['postgres', 'postgresql'],
  ['postgresql', 'postgresql'],
  ['sqlite', 'sqlite'],
  ['sqlite3', 'sqlite'],
  ['pdo_sqlite', 'sqlite'],
]);

type Draft = Pick<Found, 'password' | 'note'> & { connection: object };

/** The first of these variables that says something. */
function first(variables: Variables, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = variables.get(name);
    if (value === null) throw new Skip(`${name} refers to a variable that the files do not set.`);
    if (value) return value;
  }
  return undefined;
}

const PASSWORDS = ['DB_PASSWORD', 'DB_PASS'];

/** A password that cannot be told is asked for later, like one the files do not hold. */
const passwordOf = (variables: Variables) =>
  PASSWORDS.map((name) => variables.get(name)).find((value) => value != null) ?? undefined;

const DEFAULT_HOST = '127.0.0.1';

/** Where the `DB_*` variables point. A null, which cannot be told, is somewhere else than any host. */
const hostOf = (variables: Variables) => {
  const host = variables.get('DB_HOST');
  return host === null ? null : host || DEFAULT_HOST;
};

function fromUrl(project: string, text: string): Draft {
  // Symfony's placeholder for the Project's folder, and Laravel's name for PostgreSQL.
  const folder = project.split(/[/\\]/).map(encodeURIComponent).join('/');
  const url = text.replaceAll('%kernel.project_dir%', () => folder).replace(/^pgsql:/i, 'postgres:');
  let parsed;
  try {
    parsed = parseConnectionUrl(url);
  } catch (error) {
    throw new Skip((error as Error).message);
  }
  const { connection, password, unused } = parsed;
  return { connection, password, note: unused.length ? `Not used: ${unused.join(', ')}.` : undefined };
}

/** From the separate `DB_*` variables, if they describe a database at all. */
function fromParts(project: string, variables: Variables, besideUrl: boolean): Draft | undefined {
  const named = first(variables, 'DB_CONNECTION', 'DB_DRIVER', 'DB_TYPE')?.toLowerCase();
  const host = first(variables, 'DB_HOST');
  // Beside a URL, only a host makes them a database of their own rather than details of the URL's.
  if (besideUrl && !host) return undefined;
  const port = first(variables, 'DB_PORT');
  const database = first(variables, 'DB_DATABASE', 'DB_NAME');
  if (!named && !host && !port && !database) return undefined;
  const engine = named
    ? ENGINE_NAMES.get(named)
    : ({ '3306': 'mysql', '5432': 'postgresql' } as const)[port as '3306' | '5432'];
  if (!engine) {
    if (!named) throw new Skip('Nothing says which engine the DB_ variables are for.');
    throw new Skip(/^[\w-]{1,20}$/.test(named) ? `The engine ${named} is not supported.` : 'The engine is not known.');
  }
  if (engine === 'sqlite') {
    // Laravel's file when none is named.
    const usual = join('database', 'database.sqlite');
    const file = database ?? (existsSync(join(project, usual)) ? usual : undefined);
    if (!file) throw new Skip('No SQLite file is named.');
    if (file === ':memory:') throw new Skip('A database in memory cannot be a connection.');
    return { connection: { engine, file } };
  }
  return {
    connection: {
      engine,
      host: host ?? DEFAULT_HOST,
      port: port ? Number(port) : DEFAULT_PORTS[engine],
      user: first(variables, 'DB_USERNAME', 'DB_USER'),
      database,
    },
    password: passwordOf(variables),
  };
}

/** The Connections one `.env` file describes by itself, each with its password: for a new one to start from. */
export function scanEnvFile(file: unknown): EnvFileScan {
  if (typeof file !== 'string' || !isAbsolute(file)) throw httpError(400, 'file must be an absolute path');
  if (!existsSync(file)) return { drafts: [], skipped: [], problems: [`${file} is not there.`] };
  const { found, skipped, problems } = scanEnv(dirname(file), basename(file));
  return { drafts: found, skipped, problems };
}

/** With `only`, that one file in the folder, and no test configuration. */
export function scanEnv(project: string, only?: string): Scan {
  const scan: Scan = { found: [], skipped: [], problems: [] };
  const read = projectReader(project, scan.problems);

  const files = (names: string[]) =>
    names.flatMap((name) => {
      const assignments = read(name, dotenv);
      return assignments ? [{ name, assignments }] : [];
    });

  const app = files(only ? [only] : APP_FILES);
  const tests = only ? [] : files(TEST_FILES);
  for (const name of only ? [] : PHPUNIT_FILES) {
    const assignments = read(name, phpunit);
    if (assignments) {
      tests.push({ name, assignments });
      break;
    }
  }

  const skip = (skipped: ImportSkipped) => {
    if (!scan.skipped.some(({ reason }) => reason === skipped.reason)) scan.skipped.push(skipped);
  };

  /** The Connections the files describe together. */
  const collect = (layers: typeof app, name: string, tier?: Tier) => {
    const variables: Variables = new Map();
    const sources: string[] = [];
    for (const { name: file, assignments } of layers) {
      const host = hostOf(variables);
      const earlier = PASSWORDS.filter((name) => variables.has(name));
      for (const [variable, value, expand] of assignments) {
        variables.set(variable, expand ? expanded(value, variables) : value);
      }
      // A password is for the host it was written beside: it does not follow a later file to another one.
      if (hostOf(variables) !== host) {
        for (const name of earlier) {
          if (!assignments.some(([variable]) => variable === name)) variables.delete(name);
        }
      }
      if (assignments.some(([variable]) => DB_VARIABLE.test(variable))) sources.push(file);
    }
    const source = sources.join(', ');

    const add = (draft: () => Draft | undefined) => {
      try {
        const drafted = draft();
        if (!drafted) return;
        const { password, note } = drafted;
        let connection;
        try {
          const input = inputOf({ ...drafted.connection, name, ...(tier && { tier }) });
          connection = mapPaths(input, (path) => resolve(project, path));
        } catch (error) {
          throw new Skip((error as Error).message);
        }
        if (scan.found.some((other) => sameDatabase(other.connection, connection))) return;
        scan.found.push({
          source,
          connection,
          ...(password && connection.engine !== 'sqlite' && { password }),
          ...(note && { note }),
        });
      } catch (error) {
        if (!(error instanceof Skip)) throw error;
        skip({ source, reason: error.message });
      }
    };

    let urls = 0;
    for (const variable of ['DATABASE_URL', 'DB_URL']) {
      add(() => {
        const url = first(variables, variable);
        if (url === undefined) return undefined;
        urls++;
        return fromUrl(project, url);
      });
    }
    add(() => fromParts(project, variables, urls > 0));
  };

  collect(app, basename(project));
  // Only where the test configuration says something about the database.
  if (tests.some(({ assignments }) => assignments.some(([variable]) => DB_VARIABLE.test(variable)))) {
    collect([...app.filter(({ name }) => name === '.env'), ...tests], `${basename(project)} · testing`, 'test');
  }
  return scan;
}
