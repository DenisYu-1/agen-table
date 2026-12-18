import type { Duplex } from 'node:stream';
import type { ConnectAnswers, ConnectionInput, ConnectionRef, ConnectQuestions } from '@agentable/shared';
import type { allowedFilesIn } from './allowedFiles.ts';
import { inputOf, isTimeZoneName, type connectionsFile } from './connections.ts';
import type { Session } from './drivers/driver.ts';
import { DRIVERS } from './drivers/index.ts';
import { httpError } from './jsonFile.ts';
import type { KnownHosts } from './knownHosts.ts';
import { boundAlike, sshSecretOf, type passwordsIn, type SecretKind } from './passwords.ts';
import type { SshPrompts } from './sshPrompts.ts';
import { HostKeyError, needsPassphrase, openTunnel, type Tunnel } from './ssh.ts';

/** How long signing in may take: to the SSH server, and to the database. */
export const SIGN_IN_TIMEOUT_MS = 10_000;

export async function inTime<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(reject, ms)));
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Why something failed. A host with several addresses fails with one error for all of them, and no message. */
export function reason(error: unknown): string {
  if (error instanceof AggregateError) return error.errors.map(reason).join('; ');
  const { message, code } = (error ?? {}) as NodeJS.ErrnoException;
  return message || code || String(error);
}

const statementTimeoutOf = ({ statementTimeout }: ConnectionInput) =>
  statementTimeout === undefined ? undefined : statementTimeout * 1000;

/** What each session on the Connection starts with: its time zone, then what the user wants run on connect. */
async function startSession(target: ConnectionInput, session: Session) {
  // SQLite has no time zone of a session.
  const { timeZone, runOnConnect } = target;
  // Written into the SQL below: what is not a time zone's name, such as a quote, never gets there.
  if (timeZone && !isTimeZoneName(timeZone)) throw httpError(400, 'timeZone must be the name or offset of a time zone');
  if (timeZone && target.engine === 'postgresql') await session.query(`SET TIME ZONE '${timeZone}'`);
  else if (timeZone && target.engine !== 'sqlite') await session.query(`SET time_zone = '${timeZone}'`);
  if (runOnConnect) await session.run(runOnConnect);
}

/** A way to one database, with all that the user had to give for it. Nothing is open until it is asked to be. */
export interface Link {
  /** With an SSH tunnel: signs in to the SSH server. Needed before `through` and `signIn`. */
  openTunnel?: () => Promise<void>;
  /** With a tunnel: a new stream to the database. */
  through?: () => Promise<Duplex>;
  /** `queryTimeoutMs`: how long each question of the session may take; left out, there is no limit. */
  signIn(queryTimeoutMs?: number): Promise<Session>;
  /** Closes the session and then the tunnel, whatever of them is open or still on its way. */
  close(): Promise<void>;
}

/** The target on `database` of its server in place of its own, if one is named. */
export const onDatabase = (target: ConnectionInput, database: string | undefined): ConnectionInput =>
  database && target.engine !== 'sqlite' ? { ...target, database } : target;

/** What is to be connected to. */
export interface Wanted {
  target: ConnectionInput;
  /** The saved Connection it is, or was made from: whose secrets are meant. */
  id?: string;
  /** The Project that wrote it, if one did. */
  project?: string;
  /** With `id`: that Connection as it is saved. */
  saved?: ConnectionInput;
  /** The database to sign in to, if not the target's own. Secrets are still those of the target. */
  database?: string;
}

/** Either what the user has to be asked for, or the way there with all they had to give. */
export type Prepared =
  | { asked: ConnectQuestions; link?: never }
  | {
      asked?: never;
      link: Link;
      /** Told what passed, keeps what the user typed to be kept; answers why something was not. */
      keep: (passed: { tunnel: boolean; signIn: boolean }) => Promise<string | undefined>;
    };

/** An open session, or what the user has to be asked for. */
export type Opened =
  | { asked: ConnectQuestions; session?: never }
  | { asked?: never; session: Session; passwordProblem?: string };

/** What opening takes from the handler it is part of. */
export interface SessionDependencies {
  /** The file of a Project's Connections, or with none named the Personal one. */
  fileOf: (project: string | undefined) => ReturnType<typeof connectionsFile>;
  passwords: ReturnType<typeof passwordsIn>;
  knownHosts: KnownHosts;
  allowedFiles: ReturnType<typeof allowedFilesIn>;
  /** Aborted, it closes every session and tunnel, open or still on its way. */
  signal: AbortSignal;
  signInTimeoutMs?: number;
  /** Where the system `ssh`'s questions go. */
  prompts?: SshPrompts;
}

/** The one way from a saved Connection to an open session. */
export function sessionsFor(dependencies: SessionDependencies) {
  const { fileOf, passwords, knownHosts, allowedFiles, signal, signInTimeoutMs = SIGN_IN_TIMEOUT_MS, prompts } =
    dependencies;

  function linkTo(target: ConnectionInput, { password, sshSecret, trustHostKey }: ConnectAnswers): Link {
    const server = target.engine === 'sqlite' ? undefined : target;
    let tunnel: Tunnel | undefined;
    let session: Session | undefined;
    let closed: Promise<void> | undefined;
    // The goodbye goes through the tunnel, so that closes after it, or after a moment if the server never answers.
    const close = () =>
      (closed ??= inTime(Promise.resolve(session?.close()), 2000)
        .catch(() => {})
        .finally(() => {
          tunnel?.close();
          signal.removeEventListener('abort', close);
        }));
    signal.addEventListener('abort', close);
    /** What arrives after the link was closed is closed too. */
    const unlessClosed = <T extends { close(): unknown }>(arrived: T): T => {
      if (!closed && !signal.aborted) return arrived;
      void arrived.close();
      throw new Error('the session was closed');
    };
    const through = server?.sshHost ? () => tunnel!.open(server.host, server.port) : undefined;
    return {
      ...(server?.sshHost && {
        openTunnel: async () => {
          const options = { secret: sshSecret, timeoutMs: signInTimeoutMs, knownHosts, trustHostKey, signal, prompts };
          tunnel = unlessClosed(await openTunnel(server, options));
        },
      }),
      through,
      async signIn(queryTimeoutMs = statementTimeoutOf(target)) {
        const options = { password, timeoutMs: signInTimeoutMs, queryTimeoutMs, stream: through };
        session = unlessClosed(await DRIVERS[target.engine].connect(target, options));
        await startSession(target, session);
        return session;
      },
      close,
    };
  }

  /**
   * Gets what it takes to connect: the files a Project names allowed, the password and the SSH secret. Nothing
   * is reached yet.
   */
  async function prepare({ target, id, project, saved, database }: Wanted, answers: ConnectAnswers): Promise<Prepared> {
    const asked = (questions: ConnectQuestions) => ({ asked: questions });
    // Only a Connection that is saved has anything of its own.
    const owner = id === undefined ? undefined : { id, project };
    // A Project file is somebody else's: ahead of anything that reads a file it names, or goes anywhere.
    const filesToAllow = project === undefined ? undefined : allowedFiles.ask(project, id, target, answers.allowFiles);
    if (filesToAllow) return asked({ filesToAllow });
    let { password, sshSecret } = answers;
    if (password === undefined && target.engine !== 'sqlite') {
      const found = await passwords.find(owner, target, 'password', answers.sendSaved);
      if (found.needed) {
        const { needed: passwordNeeded, approval: passwordApproval } = found;
        return asked({ passwordNeeded, ...(passwordApproval && { passwordApproval }) });
      }
      password = found.password;
    }
    const kind = sshSecretOf(target);
    // A key without a passphrase needs nothing, whatever the keychain says.
    const wanted =
      kind === 'ssh-password' ||
      (kind === 'ssh-passphrase' && target.engine !== 'sqlite' && needsPassphrase(target.sshKey!));
    if (sshSecret === undefined && wanted) {
      const found = await passwords.find(owner, target, kind, answers.sendSavedSshSecret);
      sshSecret = found.password;
      if (sshSecret === undefined) {
        const none =
          kind === 'ssh-password'
            ? 'No SSH password is saved.'
            : 'The private key is protected by a passphrase, and none is saved.';
        const { approval: sshSecretApproval } = found;
        return asked({ sshSecretNeeded: found.needed ?? none, ...(sshSecretApproval && { sshSecretApproval }) });
      }
    }
    /**
     * Asked for once: what the user answered with is kept, if it turned out to be right. One kept for elsewhere
     * is replaced only where the Connection is saved: what is merely being tried out must not take its place.
     * Answers why something was not kept.
     */
    const keep = async (passed: { tunnel: boolean; signIn: boolean }): Promise<string | undefined> => {
      if (owner === undefined || target.engine === 'sqlite') return undefined;
      const toKeep: [boolean | undefined, boolean, string | undefined, SecretKind | undefined][] = [
        [answers.keep, passed.signIn, password, 'password'],
        [answers.keepSshSecret, passed.tunnel, sshSecret, kind],
      ];
      let problem: string | undefined;
      for (const [asked, right, sent, secret] of toKeep) {
        if (!asked || !right || sent === undefined || !secret) continue;
        const { missing, approval } = await passwords.find(owner, target, secret);
        if (!missing && !(approval && boundAlike(saved!, target, secret))) continue;
        const failed = await passwords.save(owner, target, sent, secret);
        problem ??= failed;
      }
      return problem;
    };
    return { link: linkTo(onDatabase(target, database), { password, sshSecret, trustHostKey: answers.trustHostKey }), keep };
  }

  /**
   * Opens a session for the saved Connection, or answers what the user has to be asked for. The session stays
   * open until it is closed or `signal` is aborted, and its tunnel with it. A failure to connect throws.
   */
  async function open(
    { id, project }: ConnectionRef,
    answers: ConnectAnswers = {},
    database?: string,
    /** How this session is to differ from the saved Connection; what it signs in with stays that Connection's. */
    change?: Partial<ConnectionInput>,
    /** Told the Connection as it was just read, ahead of anything that uses it: throws to refuse it. */
    check?: (saved: ConnectionInput) => void,
  ): Promise<Opened> {
    const found = fileOf(project)
      .list()
      .find((connection) => connection.id === id);
    if (!found) throw httpError(404, 'There is no such connection; it may have been deleted');
    const target = inputOf(found);
    check?.(target);
    const wanted = { ...target, ...change } as ConnectionInput;
    const prepared = await prepare({ target: wanted, id, project, saved: target, database }, answers);
    if (!prepared.link) return { asked: prepared.asked };
    const { link, keep } = prepared;
    const passed = { tunnel: false, signIn: false };
    // The Drivers and the tunnel give up by themselves; this is for what has no timeout of its own.
    const limit = signInTimeoutMs + 1000;
    const started = Date.now();
    let session: Session;
    let problem: string | undefined;
    try {
      if (link.openTunnel) {
        // The system `ssh` waits for the user, whose time is not part of it; it limits itself otherwise.
        await (target.engine !== 'sqlite' && target.sshAuth === 'system' ? link.openTunnel() : inTime(link.openTunnel(), limit));
        passed.tunnel = true;
      }
      session = await inTime(link.signIn(), limit);
      passed.signIn = true;
    } catch (error) {
      void link.close();
      if (error instanceof HostKeyError) return { asked: { hostKey: error.hostKey } };
      // Each library words its timeout its own way.
      const timedOut = Date.now() - started >= signInTimeoutMs - 100;
      const why = timedOut ? `no answer within ${signInTimeoutMs / 1000} seconds` : reason(error);
      throw new Error(why, { cause: error });
    } finally {
      // Also after a failure: an SSH secret that opened the tunnel was right.
      problem = await keep(passed);
    }
    return { session: { ...session, close: link.close }, ...(problem && { passwordProblem: problem }) };
  }

  return { prepare, open };
}
