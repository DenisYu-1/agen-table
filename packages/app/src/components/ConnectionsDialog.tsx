/**
 * The Connections dialog: a modal over the host's window that lists the Connections in view on the left and edits
 * one at a time. Each keeps its draft until Apply or OK saves them all; Cancel, Esc or a click beside it drops them.
 */
import {
  API_PATHS,
  ENGINES,
  safetyOf,
  TIER_DEFAULTS,
  type Connection,
  type ConnectionInput,
  type ConnectionList,
  type Engine,
  type EnvFileScan,
  type SavedConnection,
  type SshAuth,
  type SshSettings,
  type TestStep,
} from '@agentable/shared';
import { Copy, Minus, Plus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { connectionPath, errorText, recordTest, type FetchJson } from '../api.ts';
import { ENGINE_INFO } from '../engines.ts';
import { urlOf } from '../home.ts';
import { Field, SshSection, TlsSection } from '../pages/ConnectionPage.tsx';
import { projectName } from '../paths.ts';
import { AccessSection, TierFields, withTier, type Safety } from './Safety.tsx';
import { TestPane, useConnectionTest } from './TestPane.tsx';

/** The Connection the host's access section is about. */
export interface AccessTarget {
  /** Left out for a new one, until it is saved. */
  id?: string;
  name: string;
  engine: Engine;
  /** The Project folder it is saved in, as the server knows it; left out, it is a Personal connection. */
  project?: string;
  /** What the section last set with `setDraft` for this Connection: kept while another Connection is shown. */
  draft?: AccessDraft;
  /**
   * The section's own unsaved change of this Connection, or `undefined` for none. It counts as an unsaved change
   * of the Connection: Apply and OK save it with `apply`, Cancel drops it with the dialog's other drafts.
   */
  setDraft: (draft: AccessDraft | undefined) => void;
}

/** What a host's access section changed for one Connection and has not saved. */
export interface AccessDraft {
  /** The host's own: the dialog only hands it back as `AccessTarget.draft`. */
  value: unknown;
  /**
   * Saves it, on Apply or OK, once the Connection itself is saved: a new one has its id by then. A rejection is
   * shown, and the draft stays.
   */
  apply: (connection: { id: string; project?: string }) => Promise<void>;
}

/** What the dialog shows first. */
export type DialogStart =
  | { connectionId: string; project?: string }
  | { engine: Engine }
  /** A new one from what the `.env` file says. */
  | { envFile: string };

/** Every field as the text in its input. */
interface Values {
  name: string;
  comment: string;
  host: string;
  port: string;
  user: string;
  database: string;
  file: string;
  tlsCa: string;
  tlsCert: string;
  tlsKey: string;
  sshHost: string;
  sshPort: string;
  sshUser: string;
  sshAuth: SshAuth;
  sshKey: string;
  sshPath: string;
  timeZone: string;
  rowsPerPage: string;
  statementTimeout: string;
  runOnConnect: string;
}

/** One Connection as the dialog holds it until it is saved. */
interface Draft {
  key: string;
  /** Where it is saved, as it was read. Left out, it is new. */
  saved?: { connection: Connection; project?: string };
  /** A new one copied from this saved one: its secrets are copied too. */
  copyOf?: { id: string; project?: string };
  engine: Engine;
  values: Values;
  /** Typed here: it goes to the keychain. Empty keeps the saved one. */
  password: string;
  askPassword: boolean;
  tunnel: boolean;
  sshSecret: string;
  sshAskSecret: boolean;
  safety: Safety;
  /** The settings someone decided: a Tier loosens none of them. */
  decided: (keyof Safety)[];
  /** A Project's path, or '' for this machine. */
  storedIn: string;
  /** What it was when last saved; left out for a new one, which is unsaved. */
  pristine?: string;
  /** The host's access section's unsaved change. */
  access?: AccessDraft;
}

const text = (value: unknown) => (value === undefined ? '' : String(value));

/** What decides whether a draft differs from what is saved. */
const snapshotOf = ({ engine, values, password, askPassword, tunnel, sshSecret, sshAskSecret, safety, storedIn }: Draft) =>
  JSON.stringify({ engine, values, password, askPassword, tunnel, sshSecret, sshAskSecret, safety, storedIn });

/** Whether the Connection itself differs from what is saved. */
const connectionDirty = (draft: Draft) => draft.pristine === undefined || snapshotOf(draft) !== draft.pristine;

const isDirty = (draft: Draft) => connectionDirty(draft) || draft.access !== undefined;

let counter = 0;
const newKey = () => `draft-${++counter}`;

/** A draft of a Connection, as it is saved or as `start` says. */
function draftOf(engine: Engine, start: Partial<ConnectionInput> & { name: string }, storedIn: string): Draft {
  type ServerInput = Exclude<ConnectionInput, { engine: 'sqlite' }>;
  const server = start.engine !== undefined && start.engine !== 'sqlite' ? (start as Partial<ServerInput>) : undefined;
  const any = start as Partial<{ file: string }>;
  const values: Values = {
    name: start.name,
    comment: text(start.comment),
    host: server?.host ?? 'localhost',
    port: text(server?.port ?? ENGINE_INFO[engine].port),
    user: text(server?.user),
    database: text(server?.database),
    file: text(any.file),
    tlsCa: text(server?.tlsCa),
    tlsCert: text(server?.tlsCert),
    tlsKey: text(server?.tlsKey),
    sshHost: text(server?.sshHost),
    sshPort: text(server?.sshPort ?? 22),
    sshUser: text(server?.sshUser),
    sshAuth: server?.sshAuth ?? 'key',
    sshKey: text(server?.sshKey),
    sshPath: text(server?.sshPath),
    timeZone: text(start.timeZone),
    rowsPerPage: text(start.rowsPerPage),
    statementTimeout: text(start.statementTimeout),
    runOnConnect: text(start.runOnConnect),
  };
  const { tier, readOnly, confirmWrites, tlsMode } = safetyOf({ ...start, tlsMode: server?.tlsMode });
  return {
    key: newKey(),
    engine,
    values,
    password: '',
    askPassword: server?.askPassword === true,
    tunnel: server?.sshHost !== undefined,
    sshSecret: '',
    sshAskSecret: server?.sshAskSecret === true,
    safety: { tier, readOnly, confirmWrites, tlsMode, color: start.color ?? (start.tier ? '' : TIER_DEFAULTS[tier].color) },
    decided: [],
    storedIn,
  };
}

/** A saved Connection's draft, unchanged. */
function savedDraft(connection: Connection, project: string | undefined, key?: string): Draft {
  const draft = draftOf(connection.engine, connection, project ?? '');
  const ready: Draft = {
    ...draft,
    key: key ?? draft.key,
    saved: { connection, project },
    safety: { ...draft.safety, color: connection.color ?? '' },
    decided: ['color', 'readOnly', 'confirmWrites', 'tlsMode'],
  };
  return { ...ready, pristine: snapshotOf(ready) };
}

const newDraft = (engine: Engine, storedIn: string) =>
  draftOf(engine, { name: `New ${ENGINE_INFO[engine].name} connection` }, storedIn);

/** What is sent for the draft, without its secrets. */
function inputOf(draft: Draft): ConnectionInput {
  const { engine, values, safety, tunnel, askPassword, sshAskSecret } = draft;
  const { name, comment, host, port, user, database, file, tlsCa, tlsCert, tlsKey } = values;
  const { color, tlsMode, ...rest } = safety;
  const number = (typed: string) => (typed.trim() === '' ? undefined : Number(typed));
  const settings = {
    comment,
    timeZone: values.timeZone,
    rowsPerPage: number(values.rowsPerPage),
    statementTimeout: number(values.statementTimeout),
    runOnConnect: values.runOnConnect,
  };
  const marked = { ...rest, color: color || undefined, ...settings };
  if (engine === 'sqlite') return { name, engine, file, ...marked };
  const ssh = (): SshSettings => {
    if (!tunnel) return {};
    const { sshHost, sshPort, sshUser, sshAuth, sshKey, sshPath } = values;
    // The alias says port, user and key.
    if (sshAuth === 'system') return { sshHost, sshAuth: 'system', ...(sshPath.trim() && { sshPath }) };
    return {
      sshHost,
      sshPort: Number(sshPort),
      sshUser,
      sshAuth,
      ...(sshAuth === 'key' && { sshKey }),
      ...(sshAskSecret && { sshAskSecret }),
    };
  };
  const server = { host, port: Number(port), user, database, ...(askPassword && { askPassword }) };
  return { name, engine, ...server, tlsMode, tlsCa, tlsCert, tlsKey, ...marked, ...ssh() };
}

const typedSshSecret = (draft: Draft) => (draft.tunnel && draft.values.sshAuth !== 'agent' && draft.values.sshAuth !== 'system' && draft.sshSecret) || undefined;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

const SECTIONS = [
  ['general', 'General'],
  ['ssh', 'SSH tunnel'],
  ['tls', 'SSL / TLS'],
  ['advanced', 'Advanced'],
] as const;
type Section = (typeof SECTIONS)[number][0];

export interface ConnectionsDialogProps {
  fetchJson: FetchJson;
  /** The Connections in view: the Personal ones, and those of the Project. */
  list: ConnectionList;
  /** The Project in view, as the server knows it; left out, only Personal connections. */
  project?: string;
  start?: DialogStart;
  /** In place of the library's own access controls: what Agents may do on the Connection. */
  accessSection?: (connection: AccessTarget) => ReactNode;
  /** Saved: the Connections are to be read again. */
  onSaved: () => void;
  onClose: () => void;
}

export function ConnectionsDialog(props: ConnectionsDialogProps) {
  const { fetchJson, list, project, start, accessSection, onSaved, onClose } = props;
  const inView = list.projects.find(({ path }) => path === project);
  const where = inView ? inView.path : '';
  const [drafts, setDrafts] = useState<Draft[]>(() => {
    const saved = [
      ...(inView?.connections ?? []).map((connection) => savedDraft(connection, inView!.path)),
      ...list.connections.map((connection) => savedDraft(connection, undefined)),
    ];
    if (start && 'engine' in start) return [...saved, newDraft(start.engine, where)];
    return saved;
  });
  const [selected, setSelected] = useState(() => {
    if (start && 'engine' in start) return drafts.at(-1)?.key;
    if (start && 'connectionId' in start) {
      const found = drafts.find(
        ({ saved }) => saved?.connection.id === start.connectionId && saved.project === start.project,
      );
      if (found) return found.key;
    }
    return drafts[0]?.key;
  });
  const [removed, setRemoved] = useState<Draft[]>([]);
  const [section, setSection] = useState<Section>('general');
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [saving, setSaving] = useState(false);
  const test = useConnectionTest(fetchJson);
  const draft = drafts.find(({ key }) => key === selected);

  const add = (next: Draft) => {
    setDrafts((all) => [...all, next]);
    select(next.key);
  };
  const select = (key: string) => {
    setSelected(key);
    test.reset();
  };

  // A new one from the `.env` file arrives once the server has read it.
  const envFile = start && 'envFile' in start ? start.envFile : undefined;
  const asked = useRef(false);
  useEffect(() => {
    if (!envFile || asked.current) return;
    asked.current = true;
    fetchJson(`${API_PATHS.importEnvFile}?${new URLSearchParams({ file: envFile })}`).then(
      (answer) => {
        const { drafts: found, skipped, problems } = answer as EnvFileScan;
        const first = found[0];
        if (!first) {
          const why = [...problems, ...skipped.map(({ reason }) => reason)].join(' ');
          setProblem(`No connection was found in ${envFile}.${why ? ` ${why}` : ''}`);
          return;
        }
        const { connection, password, note } = first;
        const made = draftOf(connection.engine, { ...connection, comment: `Read from ${envFile}` }, where);
        add({ ...made, password: password ?? '' });
        if (note) setNotice(note);
      },
      (reason) => setProblem(`${envFile} was not read: ${errorText(reason)}`),
    );
  });

  const change = (update: (current: Draft) => Draft, untested = true) => {
    if (!draft) return;
    setDrafts((all) => all.map((one) => (one.key === draft.key ? update(one) : one)));
    if (untested) test.reset();
  };
  const setValue = (field: keyof Values, value: string) =>
    // A result is about what was tried; the name and the note were no part of it.
    change((one) => ({ ...one, values: { ...one.values, [field]: value } }), field !== 'name' && field !== 'comment');
  const bind = (field: keyof Values) => ({
    value: draft?.values[field] ?? '',
    onChange: (event: { target: { value: string } }) => setValue(field, event.target.value),
  });

  const duplicate = () => {
    if (!draft) return;
    const copy: Draft = {
      ...draft,
      key: newKey(),
      saved: undefined,
      pristine: undefined,
      values: { ...draft.values, name: `${draft.values.name} (copy)` },
      copyOf: draft.saved ? { id: draft.saved.connection.id, project: draft.saved.project } : draft.copyOf,
    };
    add(copy);
  };
  const remove = () => {
    if (!draft) return;
    const left = drafts.filter(({ key }) => key !== draft.key);
    setDrafts(left);
    if (draft.saved) setRemoved((all) => [...all, draft]);
    const at = drafts.indexOf(draft);
    const next = left[Math.min(at, left.length - 1)];
    if (next) select(next.key);
  };

  const dirty = drafts.filter(isDirty);
  const unsaved = dirty.length > 0 || removed.length > 0;

  /** Saves every change, in turn; answers whether all were saved. */
  const apply = async () => {
    setSaving(true);
    setProblem(undefined);
    let changed = false;
    const notices: string[] = [];
    try {
      for (const gone of removed) {
        const { connection, project: from } = gone.saved!;
        await fetchJson(connectionPath(connection.id, from), { method: 'DELETE' }).catch((reason) => {
          throw new Error(`${connection.name} was not removed: ${errorText(reason)}`, { cause: reason });
        });
        changed = true;
        setRemoved((all) => all.filter(({ key }) => key !== gone.key));
      }
      for (const one of dirty) {
        const body = {
          ...inputOf(one),
          password: one.password || undefined,
          sshSecret: typedSshSecret(one),
          project: one.storedIn || undefined,
        };
        let made: SavedConnection | undefined;
        try {
          if (!connectionDirty(one)) made = undefined;
          else if (one.saved) {
            const path = connectionPath(one.saved.connection.id, one.saved.project);
            made = (await fetchJson(path, { method: 'PUT', body })) as SavedConnection;
          } else if (one.copyOf) {
            // Its secrets come along; then it becomes what the draft says.
            const path = connectionPath(one.copyOf.id, one.copyOf.project, '/duplicate');
            const copy = (await fetchJson(path, { method: 'POST' })) as SavedConnection;
            made = (await fetchJson(connectionPath(copy.id, one.copyOf.project), { method: 'PUT', body })) as SavedConnection;
          } else {
            made = (await fetchJson(API_PATHS.connections, { method: 'POST', body })) as SavedConnection;
          }
        } catch (reason) {
          select(one.key);
          throw new Error(`${one.values.name || 'A connection'} was not saved: ${errorText(reason)}`, { cause: reason });
        }
        let connection: Connection;
        if (made) {
          changed = true;
          const { passwordProblem, ...rest } = made;
          connection = rest;
          if (passwordProblem) notices.push(passwordProblem);
          const steps = test.tried?.steps;
          if (steps && one.key === selected && !one.saved) {
            await recordTest(fetchJson, { id: connection.id, project: one.storedIn || undefined }, steps);
          }
        } else connection = one.saved!.connection;
        const project = made ? one.storedIn || undefined : one.saved!.project;
        // Saved as it is now: what is left to save is the access section's change.
        const fresh = savedDraft(connection, project, one.key);
        if (one.access) {
          setDrafts((all) => all.map((other) => (other.key === one.key ? { ...fresh, access: one.access } : other)));
          try {
            await one.access.apply({ id: connection.id, ...(project !== undefined && { project }) });
          } catch (reason) {
            select(one.key);
            throw new Error(`What Agents may do on ${one.values.name || 'a connection'} was not saved: ${errorText(reason)}`, {
              cause: reason,
            });
          }
        }
        setDrafts((all) => all.map((other) => (other.key === one.key ? fresh : other)));
      }
      setNotice(notices.join(' ') || undefined);
      return true;
    } catch (reason) {
      setProblem(errorText(reason));
      return false;
    } finally {
      setSaving(false);
      if (changed) onSaved();
    }
  };

  // Of a saved Connection, each test that ran counts at once; of a new one, the one it is saved after.
  const steps = test.tried?.steps;
  const tested = useRef<TestStep[]>(undefined);
  useEffect(() => {
    if (!steps || tested.current === steps || !draft?.saved) return;
    tested.current = steps;
    void recordTest(fetchJson, { id: draft.saved.connection.id, project: draft.saved.project }, steps);
  }, [fetchJson, steps, draft]);

  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const headingId = useId();

  const footer = unsaved
    ? [
        dirty.length > 0 && `Unsaved changes in ${plural(dirty.length, 'connection')}`,
        removed.length > 0 && `${plural(removed.length, 'connection')} to remove`,
      ]
        .filter(Boolean)
        .join('; ')
    : inView
      ? `The connections of ${projectName(inView.path)} and of this machine.`
      : 'The connections of this machine.';

  return (
    <dialog
      ref={dialog}
      className="dialog connections"
      aria-labelledby={headingId}
      onClose={(event) => event.target === event.currentTarget && onClose()}
      // A press on the backdrop is one on the dialog itself: its content fills it.
      onMouseDown={(event) => event.target === event.currentTarget && dialog.current?.close()}
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex h-12 flex-none items-center gap-3 border-b border-divider pr-3 pl-5">
          <h2 id={headingId} className="h m-0 text-[22px]">
            Connections
          </h2>
          {inView && <span className="help">{projectName(inView.path)}</span>}
          <span className="flex-1" />
          <button type="button" className="ib" aria-label="Close" title="Close (Esc)" onClick={() => dialog.current?.close()}>
            <X size={16} strokeWidth={1.5} aria-hidden />
          </button>
        </header>
        <div className="flex min-h-0 flex-1">
          <div className="flex w-[220px] flex-none flex-col border-r border-divider">
            <div className="flex flex-none gap-0.5 border-b border-divider p-1">
              <button
                type="button"
                className="ib"
                aria-label="Add connection"
                title="Add connection"
                onClick={() => add(newDraft('mysql', where))}
              >
                <Plus size={15} strokeWidth={1.5} aria-hidden />
              </button>
              <button type="button" className="ib" aria-label="Remove" title="Remove" disabled={!draft} onClick={remove}>
                <Minus size={15} strokeWidth={1.5} aria-hidden />
              </button>
              <button type="button" className="ib" aria-label="Duplicate" title="Duplicate" disabled={!draft} onClick={duplicate}>
                <Copy size={14} strokeWidth={1.5} aria-hidden />
              </button>
            </div>
            <div role="listbox" aria-label="Connections" className="min-h-0 flex-1 overflow-auto p-1">
              {drafts.map((one) => {
                const name = one.values.name || 'Untitled';
                const changed = isDirty(one);
                return (
                  <div
                    key={one.key}
                    role="option"
                    tabIndex={0}
                    aria-selected={one.key === selected}
                    aria-label={changed ? `${name} · unsaved` : name}
                    className="connopt"
                    onClick={() => select(one.key)}
                    onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && select(one.key)}
                  >
                    <span className="sq" data-color={one.safety.color || undefined} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    {changed && <span className="unsaved" title="Unsaved" aria-hidden />}
                  </div>
                );
              })}
              {!drafts.length && <p className="help m-0 p-2">No connections.</p>}
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div role="tablist" aria-label="Sections" className="flex h-10 flex-none gap-4 border-b border-divider px-5">
              {SECTIONS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  className="sectab"
                  aria-selected={section === id}
                  onClick={() => setSection(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div role="tabpanel" className="min-h-0 flex-1 overflow-auto px-5 py-4">
              <div className="flex max-w-[680px] flex-col gap-5">
                {problem && (
                  <p role="alert" className="banner-danger m-0">
                    {problem}
                  </p>
                )}
                {notice && <p className="banner-warn m-0">{notice}</p>}
                {draft && (
                  <Sections
                    key={draft.key}
                    draft={draft}
                    section={section}
                    list={list}
                    inView={inView?.path}
                    bind={bind}
                    change={change}
                    accessSection={accessSection}
                    test={
                      <TestPane
                        test={test}
                        onTest={(answers = { password: draft.password || undefined, sshSecret: typedSshSecret(draft) }) =>
                          test.run(
                            inputOf(draft),
                            answers,
                            draft.saved && { id: draft.saved.connection.id, project: draft.saved.project },
                          )
                        }
                      />
                    }
                  />
                )}
              </div>
            </div>
          </div>
        </div>
        <footer className="flex h-14 flex-none items-center gap-2 border-t border-divider px-5">
          <span className="help flex-1 wrap-anywhere">{footer}</span>
          <button type="button" className="btn btn-ghost" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={!unsaved || saving} onClick={() => void apply()}>
            Apply
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            onClick={() => void apply().then((done) => done && dialog.current?.close())}
          >
            OK
          </button>
        </footer>
      </div>
    </dialog>
  );
}

interface SectionsProps {
  draft: Draft;
  section: Section;
  list: ConnectionList;
  inView?: string;
  bind: (field: keyof Values) => { value: string; onChange: (event: { target: { value: string } }) => void };
  change: (update: (current: Draft) => Draft, untested?: boolean) => void;
  accessSection?: (connection: AccessTarget) => ReactNode;
  test: ReactNode;
}

/** The selected draft's fields, section by section. */
function Sections({ draft, section, list, inView, bind, change, accessSection, test }: SectionsProps) {
  const driverId = useId();
  const { engine, safety } = draft;
  const server = engine !== 'sqlite';
  const decide = <K extends keyof Safety>(field: K, value: Safety[K]) =>
    change(
      (one) => ({
        ...one,
        safety: { ...one.safety, [field]: value },
        decided: one.decided.includes(field) ? one.decided : [...one.decided, field],
      }),
      field !== 'color',
    );
  const bindFile = (field: keyof Values) => bind(field);
  const preview = (() => {
    try {
      return urlOf({ ...inputOf(draft), id: '', updatedAt: '' } as Connection);
    } catch {
      return '';
    }
  })();
  const storedFile = list.projects.find(({ path }) => path === draft.storedIn)?.file;

  if (section === 'ssh') {
    if (!server) return <p className="help m-0">SQLite opens a file on this machine: there is no tunnel.</p>;
    return (
      <SshSection
        bind={bind}
        bindFile={bindFile}
        on={draft.tunnel}
        onToggle={(on) => change((one) => ({ ...one, tunnel: on }))}
        auth={draft.values.sshAuth}
        onAuth={(auth) => change((one) => ({ ...one, sshSecret: '', values: { ...one.values, sshAuth: auth } }))}
        secret={draft.sshSecret}
        onSecret={(secret) => change((one) => ({ ...one, sshSecret: secret }))}
        askSecret={draft.sshAskSecret}
        onAskSecret={(ask) => change((one) => ({ ...one, sshAskSecret: ask, sshSecret: '' }))}
        saved={draft.saved !== undefined}
      />
    );
  }
  if (section === 'tls') {
    if (!server) return <p className="help m-0">SQLite opens a file on this machine: nothing goes over a network.</p>;
    return <TlsSection mode={safety.tlsMode} onMode={(mode) => decide('tlsMode', mode)} bindFile={bindFile} />;
  }
  if (section === 'advanced') {
    return (
      <section className="flex flex-col gap-3">
        <div className="frow">
          <Field
            label="Session time zone"
            mono
            placeholder="The server's"
            disabled={!server}
            help={server ? undefined : 'SQLite has no time zone of a session.'}
            {...bind('timeZone')}
          />
          <Field label="Rows per page" type="number" min={1} placeholder="200" {...bind('rowsPerPage')} />
          <Field
            label="Statement timeout, s"
            type="number"
            min={1}
            placeholder="None"
            help="A statement that takes longer is given up."
            {...bind('statementTimeout')}
          />
          <Field label="Run on connect" mono placeholder="SET SESSION …" help="Runs once each session has signed in." {...bind('runOnConnect')} />
        </div>
      </section>
    );
  }

  const target: AccessTarget = {
    ...(draft.saved && { id: draft.saved.connection.id }),
    name: draft.values.name,
    engine,
    ...(draft.saved?.project !== undefined && { project: draft.saved.project }),
    ...(draft.access && { draft: draft.access }),
    setDraft: (access) => change((one) => ({ ...one, access }), false),
  };
  return (
    <>
      <section className="flex flex-col gap-3">
        <div className="frow">
          <Field label="Name" required {...bind('name')} />
          <Field label="Comment" placeholder="Optional" {...bind('comment')} />
          <TierFields
            safety={safety}
            onTier={(tier) =>
              change((one) => ({ ...one, safety: withTier(one.safety, tier, new Set(one.decided)) }))
            }
            onChange={decide}
          />
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="h m-0 text-[17px]">Connection</h3>
        <div className="frow">
          <label className="lbl" htmlFor={driverId}>
            Driver
          </label>
          <select
            id={driverId}
            className="input max-w-[420px]"
            value={engine}
            onChange={(event) => {
              const next = event.target.value as Engine;
              change((one) => {
                // A port that was the old Engine's own becomes the new one's.
                const usual = one.values.port === text(ENGINE_INFO[one.engine].port) || one.values.port === '';
                const port = usual ? text(ENGINE_INFO[next].port) : one.values.port;
                return { ...one, engine: next, values: { ...one.values, port } };
              });
            }}
          >
            {ENGINES.map((option) => (
              <option key={option} value={option}>
                {ENGINE_INFO[option].name}
              </option>
            ))}
          </select>
          {!server ? (
            <Field label="File" mono required {...bind('file')} />
          ) : (
            <>
              <Field label="Host" mono required {...bind('host')} />
              <Field label="Port" mono required type="text" inputMode="numeric" {...bind('port')} />
              <Field label="User" mono {...bind('user')} />
              <Field
                label="Password"
                type="password"
                autoComplete="new-password"
                disabled={draft.askPassword}
                help={
                  draft.askPassword
                    ? 'Never stored: you are asked on each connect.'
                    : draft.saved
                      ? 'Leave empty to keep the saved one. Kept in the system keychain, never in a file.'
                      : 'Saved to the system keychain, never to a file.'
                }
                value={draft.password}
                onChange={(event) => change((one) => ({ ...one, password: event.target.value }))}
              />
              <label className="check col-start-2">
                <input
                  type="checkbox"
                  checked={draft.askPassword}
                  onChange={(event) => change((one) => ({ ...one, askPassword: event.target.checked, password: '' }))}
                />
                Ask every time
              </label>
              <Field label="Database" mono {...bind('database')} />
            </>
          )}
          <span className="lbl">URL</span>
          <span className="mono help wrap-anywhere">{preview}</span>
        </div>
        {test}
      </section>
      <AccessSection safety={safety} tls={server} onChange={decide} />
      {accessSection && (
        <section aria-label="Agent access" className="flex flex-col gap-3">
          {accessSection(target)}
        </section>
      )}
      <section className="flex flex-col gap-3">
        <div className="frow">
          <span className="lbl" aria-hidden>
            Stored in
          </span>
          {inView ? (
            <div role="group" aria-label="Stored in" className="seg justify-self-start">
              <button
                type="button"
                aria-pressed={draft.storedIn === inView}
                title="Shared through the Project's files; the password stays in your keychain"
                onClick={() => change((one) => ({ ...one, storedIn: inView }), false)}
              >
                Project
              </button>
              <button
                type="button"
                aria-pressed={draft.storedIn !== inView}
                title="Only on this machine"
                onClick={() => change((one) => ({ ...one, storedIn: '' }), false)}
              >
                This machine
              </button>
            </div>
          ) : (
            <span>This machine</span>
          )}
          <span className="help col-start-2 wrap-anywhere">
            {storedFile ? `Saved in ${storedFile}. The password stays on this machine.` : 'Saved on this machine only.'}
          </span>
        </div>
      </section>
    </>
  );
}
