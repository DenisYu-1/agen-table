/** Comparing this install's Store with the others in `stores.json`, and doing what the user chose (ADR 0002). */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  CONFIRM_WRITES,
  isBelow,
  KEY_FILE_FIELDS,
  safetyOf,
  TIERS,
  TLS_MODES,
  type Connection,
  type ConnectionInput,
  type CrossCheck,
  type CrossCheckChoice,
  type CrossCheckOutcome,
  type CrossCheckRequest,
  type CrossCheckSettings,
  type Difference,
  type QueryDifference,
  type SafetySettings,
  type SshSettings,
  type TlsSettings,
  type Engine,
} from '@agentable/shared';
import type { FastifyInstance } from 'fastify';
import { toAllow, type allowedFilesIn } from './allowedFiles.ts';
import { connectionsFile, inputOf } from './connections.ts';
import { httpError, versionedFile } from './jsonFile.ts';
import { passwordsIn, secretsKeptBy, type SecretKind } from './passwords.ts';
import type { projectsIn } from './projects.ts';
import { queriesFolder } from './savedQueries.ts';
import type { SecretStore } from './secrets.ts';
import { stepsOf, type StoreEntry, type storesFile } from './stores.ts';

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
  /**
   * Each id that was in both Stores, as `[store, project, id]`: one that is gone from a side was deleted. A
   * Saved query is `[store, project, { query: name }]`, here and in the two below.
   */
  seen: string[];
  /** The content hashes, here and there, of what the user chose to keep different. */
  kept: Record<string, string[]>;
  takeNewest?: boolean;
  /** How safe each side was when the user chose never to be asked about the two. */
  never?: Record<string, { here?: Guarded; there?: Guarded }>;
}

/** What of a Connection says how safe it is. */
type Guarded = SafetySettings & TlsSettings & { engine: Engine };

function guardedOf(connection: Connection | undefined): Guarded | undefined {
  return connection && { engine: connection.engine, ...safetyOf(inputOf(connection)) };
}

const memoryFile = (path: string) =>
  versionedFile<Memory>(
    path,
    () => ({ version: VERSION, seen: [], kept: {} }),
    ({ seen, kept }) => Array.isArray(seen) && typeof kept === 'object',
  );

const hashOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url');

/** What two Connections are compared by: what they are in effect, so a Tier's default written out is no change. */
function contentOf(connection: Connection): string {
  const input = inputOf(connection);
  const { tlsMode, ...safety } = safetyOf(input);
  const effective = { ...input, ...safety, ...(input.engine !== 'sqlite' && { tlsMode }) };
  return hashOf(Object.entries(effective).sort(([a], [b]) => a.localeCompare(b)));
}

/** Whether a Connection that is like `from` is less safe once it is like `to`. */
function loosens(from: Guarded, to: Guarded): boolean {
  const [was, is] = [safetyOf(from), safetyOf(to)];
  return (
    (was.readOnly && !is.readOnly) ||
    isBelow(CONFIRM_WRITES, is.confirmWrites, was.confirmWrites) ||
    isBelow(TIERS, is.tier, was.tier) ||
    (from.engine !== 'sqlite' && to.engine !== 'sqlite' && isBelow(TLS_MODES, is.tlsMode, was.tlsMode))
  );
}

/** The key and certificate files it names, field by field. */
function keyFilesOf(connection: ConnectionInput | undefined): (string | undefined)[] {
  const named: TlsSettings & SshSettings = connection && connection.engine !== 'sqlite' ? connection : {};
  return KEY_FILE_FIELDS.map((field) => named[field]);
}

/** Where a Connection's passwords would go, and as whom. */
const goesTo = (connection: ConnectionInput) => {
  if (connection.engine === 'sqlite') return connection.engine;
  const { engine, host, port, user, sshHost, sshPort, sshUser } = connection;
  return JSON.stringify([engine, host, port, user, sshHost, sshPort, sshUser]);
};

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

type Folder = ReturnType<typeof queriesFolder>;

/** A difference of a Saved query, and all it takes to act on it. */
interface QueryItem {
  difference: QueryDifference;
  folders: { here: Folder; there: Folder };
  about: string;
  hashes: string[];
}

const seenKey = (store: string, project: string | undefined, id: string) => JSON.stringify([store, project ?? '', id]);
/** A name can be used again, so what is remembered of a Saved query goes once neither Store has it. */
const queryKey = (store: string, project: string | undefined, name: string) =>
  JSON.stringify([store, project ?? '', { query: name }]);

export function crossCheckRoutes(app: FastifyInstance, path: string, deps: Deps) {
  const { own, dataDir, stores, personal, projects, secrets, keychain, allowedFiles, inTurn } = deps;
  const memory = memoryFile(join(dataDir, 'cross-check.json'));

  /** Another Store's passwords. For one that does not keep them in the keychain, every use says so. */
  function secretsOf({ label, keychainService }: StoreEntry): SecretStore {
    if (keychainService !== undefined) return keychain(keychainService);
    const none = async () => {
      throw new Error(`${label} does not keep its passwords in the system keychain`);
    };
    return { get: none, set: none, delete: none };
  }

  function compare(): { items: Item[]; queries: QueryItem[]; notices: string[] } {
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
    let forgotten = false;
    const items: Item[] = [];
    const queries: QueryItem[] = [];

    /** Drops what is remembered of the queries of one scope that neither Store has. */
    function forget(store: string, project: string | undefined, names: Set<string>) {
      const gone = (key: string) => {
        const [at, of, query] = JSON.parse(key) as [string, string, string | { query: string }];
        return at === store && of === (project ?? '') && typeof query === 'object' && !names.has(query.query);
      };
      const drop = (key: string) => {
        if (!gone(key)) return;
        seen.delete(key);
        delete remembered.kept[key];
        delete remembered.never?.[key];
        forgotten = true;
      };
      [...seen, ...Object.keys(remembered.kept), ...Object.keys(remembered.never ?? {})].forEach(drop);
    }

    /** The Saved queries of one scope: the user's own, or with `project` those of a Project. */
    function compareQueries(store: StoreEntry, project: string | undefined) {
      const skipped = `The Store “${store.label}” was skipped: `;
      const folderOf = (own: boolean, projectFolder: string, root: string) => {
        if (project === undefined) return queriesFolder(root, ['queries'], false);
        // Refuses a Project that is gone: writing would make its folder again.
        if (own) projects.file(project);
        return queriesFolder(project, [...stepsOf(projectFolder), 'queries'], true);
      };
      const side = (about: string, folder: () => Folder) =>
        attempt(about, () => ({ folder: folder(), names: new Set(folder().names()) }));
      const mine = side('', () => folderOf(true, own.projectFolder, dataDir));
      const theirs = mine && side(skipped, () => folderOf(false, store.projectFolder, store.dataDir));
      if (!mine || !theirs) return;
      forget(store.id, project, new Set([...mine.names, ...theirs.names]));
      const names = [...new Set([...mine.names, ...theirs.names])].sort((one, other) => one.localeCompare(other));
      for (const name of names) {
        // Only by its exact name: some file systems would also find one that differs in case.
        const textIn = (of: typeof mine) => (of.names.has(name) ? of.folder.read(name) : undefined);
        const texts = attempt('', () => ({ here: textIn(mine), there: textIn(theirs) }));
        if (!texts) continue;
        const { here, there } = texts;
        const about = queryKey(store.id, project, name);
        if (here !== undefined && there !== undefined) seen.add(about);
        const hashes = [here, there].map((text) => (text === undefined ? '' : hashOf(text)));
        if (hashes[0] === hashes[1]) continue;
        if (JSON.stringify(remembered.kept[about]) === JSON.stringify(hashes)) continue;
        if (remembered.never?.[about]) continue;
        const deleted =
          (here === undefined || there === undefined) && seen.has(about)
            ? here === undefined
              ? 'here'
              : ('there' as const)
            : undefined;
        queries.push({
          difference: {
            key: hashOf([about, hashes, deleted]),
            store: store.label,
            ...(project !== undefined && { project }),
            name,
            ...(here !== undefined && { here: { text: here } }),
            ...(there !== undefined && { there: { text: there } }),
            ...(deleted && { deleted }),
          },
          folders: { here: mine.folder, there: theirs.folder },
          about,
          hashes,
        });
      }
    }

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
        compareQueries(store, project);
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
          const quiet = remembered.never?.[about];
          const lessSafe = (was?: Guarded, is?: Connection) => !!was && !!is && loosens(was, inputOf(is));
          if (quiet && !lessSafe(quiet.here, one) && !lessSafe(quiet.there, other)) continue;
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
    if (forgotten || seen.size > remembered.seen.length) {
      attempt('', () => memory.write({ ...remembered, seen: [...seen] }));
    }
    return { items, queries, notices: [...notices] };
  }

  /** Remembers that these are in both Stores now. */
  function see(keys: string[]) {
    const remembered = memory.read();
    memory.write({ ...remembered, seen: [...new Set([...remembered.seen, ...keys])] });
  }

  /** Makes one side like the other: the Connection, then its secrets. */
  async function apply(item: Item, choice: 'here' | 'there', allowFiles?: string): Promise<CrossCheckOutcome> {
    const { store, files, difference } = item;
    const { project } = difference;
    const [source, target] = choice === 'here' ? [item.theirs, item.mine] : [item.mine, item.theirs];
    const [from, into] = choice === 'here' ? [secretsOf(store), secrets] : [secrets, secretsOf(store)];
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
    const there = keyFilesOf(target && inputOf(target));
    if (choice === 'there' && keyFilesOf(wanted).some((path, index) => path && path !== there[index])) {
      // Other files than the other Store has are shown before they are written into it. Not remembered: each
      // time is asked about.
      const filesToAllow = toAllow(JSON.stringify(['there', store.id, project]), id, wanted!);
      if (filesToAllow && filesToAllow.approval !== allowFiles) return { filesToAllow };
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
    if (source) see([id, source.id].map((one) => seenKey(store.id, project, one)));
    return passwordProblem ? { passwordProblem } : {};
  }

  /** Makes one side's Saved query like the other's. */
  function applyToQuery({ difference, folders, about }: QueryItem, choice: 'here' | 'there') {
    const { name, deleted } = difference;
    const [source, target] =
      choice === 'here' ? [difference.there, difference.here] : [difference.here, difference.there];
    const into = folders[choice];
    if (!source) {
      if (!deleted) throw httpError(400, 'It was never in both Stores, so it is not deleted');
      into.remove(name);
      // Neither has it now.
      const remembered = memory.read();
      memory.write({ ...remembered, seen: remembered.seen.filter((key) => key !== about) });
      return;
    }
    if (target) into.replace(name, source.text);
    // Something has the name after all: on some file systems, a query whose name differs only in case.
    else if (into.write(name, source.text, false).exists) {
      throw httpError(409, `There is already a file for ${JSON.stringify(name)} there; rename one of them first`);
    }
    see([about]);
  }

  /** The side to take over the other without asking, if that was chosen and is safe for this difference. */
  function newest({ mine, theirs }: Item): 'here' | 'there' | undefined {
    if (!mine || !theirs) return undefined;
    const newer = Date.parse(theirs.updatedAt) - Date.parse(mine.updatedAt);
    if (!newer) return undefined;
    const [source, target] = newer > 0 ? [theirs, mine] : [mine, theirs];
    const [from, to] = [inputOf(target), inputOf(source)];
    const otherFiles = JSON.stringify(keyFilesOf(from)) !== JSON.stringify(keyFilesOf(to));
    if (loosens(from, to) || goesTo(from) !== goesTo(to) || otherFiles) return undefined;
    return newer > 0 ? 'here' : 'there';
  }

  app.get(path, async (): Promise<CrossCheck> => {
    const { takeNewest = false, never = {} } = memory.read();
    const taken: string[] = [];
    const tried = new Set<string>();
    let { items, queries, notices } = compare();
    const failed: string[] = [];
    while (takeNewest) {
      // One the user wants no part in is only asked about, if it is there at all.
      const item = items.find((item) => !tried.has(item.about) && !never[item.about] && newest(item));
      if (!item) break;
      tried.add(item.about);
      const choice = newest(item)!;
      const { name } = (choice === 'here' ? item.theirs : item.mine)!;
      try {
        const { filesToAllow, passwordProblem } = await apply(item, choice);
        // Nothing was written: the files are shown when the user copies it.
        if (!filesToAllow) {
          const done = `“${name}” was ${choice === 'here' ? 'taken from' : 'copied to'} ${item.store.label}.`;
          taken.push(passwordProblem ? `${done} ${passwordProblem}` : done);
        }
      } catch (error) {
        failed.push(`“${name}” was not taken: ${(error as Error).message}`);
      }
      // Anew each time: nothing is done on what has changed in the meantime.
      ({ items, queries, notices } = compare());
    }
    const { kept, never: quiet = {} } = memory.read();
    return {
      differences: items.map(({ difference }) => difference),
      queries: queries.map(({ difference }) => difference),
      notices: [...notices, ...failed],
      takeNewest,
      remembered: takeNewest || Object.keys({ ...kept, ...quiet }).length > 0,
      taken,
    };
  });

  const settings = { type: 'object', required: ['takeNewest'], properties: { takeNewest: { type: 'boolean' } } };
  app.put<{ Body: CrossCheckSettings }>(path, { schema: { body: settings } }, async (req) => {
    memory.write({ ...memory.read(), takeNewest: req.body.takeNewest });
    return {};
  });

  const text = { type: 'string' };
  app.delete(path, async () => {
    // What was seen in both stays: it is no choice, and without it a deletion would pass for an addition.
    memory.write({ ...memory.read(), takeNewest: false, kept: {}, never: {} });
    return {};
  });

  const choices: CrossCheckChoice[] = ['here', 'there', 'keep', 'never'];
  const body = {
    type: 'object',
    required: ['key', 'choice'],
    properties: { key: text, choice: { enum: choices }, allowFiles: text },
  };
  app.post<{ Body: CrossCheckRequest }>(path, { schema: { body } }, async (req): Promise<CrossCheckOutcome> => {
    const { key, choice, allowFiles } = req.body;
    // Compared anew: what is done is what was reviewed, or nothing.
    const { items, queries } = compare();
    const item = items.find(({ difference }) => difference.key === key);
    const query = queries.find(({ difference }) => difference.key === key);
    const found = item ?? query;
    if (!found) throw httpError(409, 'The Stores have changed. Look at the differences again.');
    if (choice === 'here' || choice === 'there') {
      if (item) return apply(item, choice, allowFiles);
      applyToQuery(query!, choice);
      return {};
    }
    const remembered = memory.read();
    const sides = { here: guardedOf(item?.mine), there: guardedOf(item?.theirs) };
    memory.write(
      choice === 'keep'
        ? { ...remembered, kept: { ...remembered.kept, [found.about]: found.hashes } }
        : { ...remembered, never: { ...remembered.never, [found.about]: sides } },
    );
    return {};
  });
}
