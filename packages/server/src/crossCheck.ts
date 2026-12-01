/** Comparing this install's Store with the others in `stores.json`, and doing what the user chose (ADR 0002). */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  safetyOf,
  type Connection,
  type ConnectionInput,
  type CrossCheck,
  type CrossCheckChoice,
  type CrossCheckOutcome,
  type CrossCheckRequest,
  type Difference,
} from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import type { allowedFilesIn } from './allowedFiles.ts';
import { connectionsFile, inputOf } from './connections.ts';
import { httpError, newerVersionError, readText, writeJson } from './jsonFile.ts';
import { passwordsIn, secretsKeptBy, type SecretKind } from './passwords.ts';
import type { projectsIn } from './projects.ts';
import type { SecretStore } from './secrets.ts';
import type { StoreEntry, storesFile } from './stores.ts';

const VERSION = 1;

type File = ReturnType<typeof connectionsFile>;

interface Deps {
  /** This install's entry in `stores.json`. */
  own: StoreEntry;
  dataDir: string;
  stores: ReturnType<typeof storesFile>;
  personal: File;
  projects: ReturnType<typeof projectsIn>;
  secrets: SecretStore;
  /** The secrets of a keychain service. */
  keychain: (service: string) => SecretStore;
  allowedFiles: ReturnType<typeof allowedFilesIn>;
  /** Runs keychain changes one after the other, and answers the first problem. */
  inTurn: (changes: (() => Promise<string | undefined>)[]) => Promise<string | undefined>;
}

/** `<dataDir>/cross-check.json`: what this install remembers of the comparisons. It is not part of the Store. */
interface Memory {
  version: number;
  /** Each id that was in both Stores, as `[store, project, id]`: one that is gone from a side was deleted. */
  seen: string[];
  /** The content hashes, here and there, of what the user chose to keep different. */
  kept: Record<string, string[]>;
}

function memoryFile(path: string) {
  return {
    read(): Memory {
      const text = readText(path);
      if (text === undefined) return { version: VERSION, seen: [], kept: {} };
      let data: Partial<Memory> | null = null;
      try {
        data = JSON.parse(text) as Partial<Memory> | null;
      } catch {
        // Reported below.
      }
      if (typeof data?.version !== 'number' || !Array.isArray(data.seen) || typeof data.kept !== 'object') {
        throw httpError(409, `${path} is not valid and was left as it is`);
      }
      return data as Memory;
    },
    save(memory: Memory) {
      if (memory.version > VERSION) throw newerVersionError(path);
      writeJson(path, memory);
    },
  };
}

const hashOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url');

/** What two Connections are compared by: what they are in effect, so a Tier's default written out is no change. */
function contentOf(connection: Connection): string {
  const input = inputOf(connection);
  const { tlsMode, ...safety } = safetyOf(input);
  const effective = { ...input, ...safety, ...(input.engine !== 'sqlite' && { tlsMode }) };
  return hashOf(Object.entries(effective).sort(([a], [b]) => a.localeCompare(b)));
}

/** Each Connection with its counterpart in the other list, if it has one: the same id, or else the same name. */
function matched(mine: Connection[], theirs: Connection[]): [Connection | undefined, Connection | undefined][] {
  const left = new Set(theirs);
  const take = (test: (other: Connection) => boolean) => {
    const found = [...left].find(test);
    if (found) left.delete(found);
    return found;
  };
  const byId = new Map(mine.map((one) => [one, take(({ id }) => id === one.id)]));
  return [
    ...mine.map((one): [Connection, Connection | undefined] => [
      one,
      byId.get(one) ?? take(({ name }) => name === one.name),
    ]),
    ...[...left].map((other): [undefined, Connection] => [undefined, other]),
  ];
}

/** A difference, and all it takes to act on it. */
interface Item {
  difference: Difference;
  store: StoreEntry;
  files: { here: File; there: File };
  mine?: Connection;
  theirs?: Connection;
  /** Which two Connections it is about, whatever they say. */
  about: string;
  hashes: string[];
}

const seenKey = (store: string, project: string | undefined, id: string) => JSON.stringify([store, project ?? '', id]);

export function crossCheckRoutes(app: FastifyInstance, path: string, deps: Deps) {
  const { own, dataDir, stores, personal, projects, secrets, keychain, allowedFiles, inTurn } = deps;
  const memory = memoryFile(join(dataDir, 'cross-check.json'));

  function compare(): { items: Item[]; notices: string[] } {
    const notices = new Set<string>();
    const attempt = <T>(about: string, run: () => T): T | undefined => {
      try {
        return run();
      } catch (error) {
        notices.add(`${about}${(error as Error).message}`);
        return undefined;
      }
    };
    attempt('', () => stores.record(own));
    const others = attempt('', () => stores.others(own));
    others?.notices.forEach((notice) => notices.add(notice));
    const opened = attempt('', projects.list) ?? [];
    const remembered = memory.read();
    const seen = new Set(remembered.seen);
    const items: Item[] = [];

    for (const store of others?.stores ?? []) {
      const skipped = `The Store “${store.label}” was skipped: `;
      const theirPersonal = connectionsFile(join(store.dataDir, 'connections.json'));
      const scopes = [
        { project: undefined as string | undefined, here: () => personal, there: () => theirPersonal },
        // With one folder name, both read the same Project file.
        ...(store.projectFolder === own.projectFolder ? [] : opened).map((project) => ({
          project,
          here: () => projects.file(project),
          there: () => projects.file(project, store.projectFolder),
        })),
      ];
      for (const { project, here, there } of scopes) {
        const mine = attempt('', () => ({ file: here(), list: here().list() }));
        const theirs = mine && attempt(skipped, () => ({ file: there(), list: there().list() }));
        if (!mine || !theirs) continue;
        for (const [one, other] of matched(mine.list, theirs.list)) {
          const ids = [one?.id, other?.id].filter((id) => id !== undefined);
          const keys = ids.map((id) => seenKey(store.id, project, id));
          if (one && other) keys.forEach((key) => seen.add(key));
          const hashes = [one ? contentOf(one) : '', other ? contentOf(other) : ''];
          if (hashes[0] === hashes[1]) continue;
          const about = JSON.stringify([store.id, project ?? '', one?.id ?? '', other?.id ?? '']);
          if (JSON.stringify(remembered.kept[about]) === JSON.stringify(hashes)) continue;
          const deleted =
            !(one && other) && keys.some((key) => seen.has(key)) ? (one ? 'there' : ('here' as const)) : undefined;
          const side = (connection: Connection) => ({
            connection: inputOf(connection),
            updatedAt: connection.updatedAt,
          });
          items.push({
            difference: {
              key: hashOf([about, hashes, deleted]),
              store: store.label,
              ...(project !== undefined && { project }),
              ...(one && { here: side(one) }),
              ...(other && { there: side(other) }),
              ...(deleted && { deleted }),
            },
            store,
            files: { here: mine.file, there: theirs.file },
            mine: one,
            theirs: other,
            about,
            hashes,
          });
        }
      }
    }
    if (seen.size > remembered.seen.length) {
      attempt('', () => memory.save({ ...remembered, seen: [...seen] }));
    }
    return { items, notices: [...notices] };
  }

  /** Makes one side like the other: the Connection, then its secrets. */
  async function apply(item: Item, choice: 'here' | 'there', allowFiles?: string): Promise<CrossCheckOutcome> {
    const { store, files, difference } = item;
    const { project } = difference;
    const [source, target] = choice === 'here' ? [item.theirs, item.mine] : [item.mine, item.theirs];
    const [from, into] =
      choice === 'here' ? [keychain(store.keychainService), secrets] : [secrets, keychain(store.keychainService)];
    if (!source && !difference.deleted) {
      throw httpError(400, 'It was never in both Stores, so it is not deleted');
    }
    const id = (target ?? source)!.id;
    const wanted: ConnectionInput | undefined = source && inputOf(source);
    if (choice === 'here' && wanted) {
      // Somebody else wrote it: the files it names are shown before they can be read. The same source as a
      // test of a Project connection has, so it does not ask a second time.
      const filesToAllow = allowedFiles.ask(project ?? `store:${store.id}`, id, wanted, allowFiles);
      if (filesToAllow) return { filesToAllow };
    }
    if (source) files[choice].put(id, wanted!, source.updatedAt);
    else files[choice].remove(id);

    const had: SecretKind[] = target ? secretsKeptBy(target) : [];
    const kept: SecretKind[] = wanted ? secretsKeptBy(wanted) : [];
    const targetPasswords = passwordsIn(into);
    const passwordProblem = await inTurn([
      ...had.filter((kind) => !kept.includes(kind)).map((kind) => () => targetPasswords.remove({ id, project }, kind)),
      ...kept.map(
        (kind) => () => passwordsIn(from).copy({ id: source!.id, project }, { id, project }, kind, into),
      ),
    ]);
    if (source) {
      const remembered = memory.read();
      const seen = new Set([...remembered.seen, ...[id, source.id].map((one) => seenKey(store.id, project, one))]);
      memory.save({ ...remembered, seen: [...seen] });
    }
    return passwordProblem ? { passwordProblem } : {};
  }

  app.get(path, async (): Promise<CrossCheck> => {
    const { items, notices } = compare();
    return { differences: items.map(({ difference }) => difference), notices };
  });

  const text = { type: 'string' };
  const choices: CrossCheckChoice[] = ['here', 'there', 'keep'];
  const body = {
    type: 'object',
    required: ['key', 'choice'],
    properties: { key: text, choice: { enum: choices }, allowFiles: text },
  };
  app.post<{ Body: CrossCheckRequest }>(path, { schema: { body } }, async (req): Promise<CrossCheckOutcome> => {
    const { key, choice, allowFiles } = req.body;
    // Compared anew: what is done is what was reviewed, or nothing.
    const item = compare().items.find(({ difference }) => difference.key === key);
    if (!item) throw httpError(409, 'The connections have changed. Look at the differences again.');
    if (choice !== 'keep') return apply(item, choice, allowFiles);
    const remembered = memory.read();
    memory.save({ ...remembered, kept: { ...remembered.kept, [item.about]: item.hashes } });
    return {};
  });
}
