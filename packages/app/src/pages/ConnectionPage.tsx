import {
  API_PATHS,
  ENGINES,
  SSH_AUTHS,
  safetyOf,
  sshTakesSecret,
  TIER_DEFAULTS,
  TLS_MODES,
  type Connection,
  type ConnectionInput,
  type Engine,
  type ProjectConnections,
  type SavedConnection,
  type SshAuth,
  type SshSettings,
  type Tier,
  type TlsMode,
} from '@agentable/shared';
import type { ParsedConnectionUrl } from '@agentable/shared/connectionUrl';
import { FolderOpen, X } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { connectionPath, errorText, recordTest, type FetchJson } from '../api.ts';
import { AccessSection, TierFields, TierTag, withTier, withUrlTls, type Safety } from '../components/Safety.tsx';
import { PasteUrl } from '../components/PasteUrl.tsx';
import { TestPane, useConnectionTest } from '../components/TestPane.tsx';
import { Brand, ThemeButton } from '../components/TopBar.tsx';
import { ENGINE_INFO } from '../engines.ts';
import { projectName, type PickPath } from '../paths.ts';

const TLS_MODE_NAMES: Record<TlsMode, string> = {
  disable: 'Disable',
  prefer: 'Prefer',
  require: 'Require',
  'verify-ca': 'Verify CA',
  'verify-full': 'Verify full',
};

interface Props {
  /** The host's native file picker. Left out, paths are typed. */
  pickFile?: PickPath;
  fetchJson: FetchJson;
  /** The one being edited. Left out, a new one is made. */
  connection?: Connection;
  /** For a new one: its Engine, picked already, so that the details show first. */
  engine?: Engine;
  /** The Project it is in; left out, it is a Personal connection. */
  project?: string;
  /** The opened Projects, any of which it can be stored in. */
  projects: ProjectConnections[];
  onToggleTheme: () => void;
  /** Back to the home page without saving. */
  onClose: () => void;
  /** Saved, and back to the home page. `notice` is what the user still has to know. */
  onSaved: (notice?: string) => void;
}

/** The design's New connection flow: paste a URL or pick the Engine, then its details. Editing starts at the details. */
export function ConnectionPage(props: Props) {
  const { fetchJson, pickFile, connection, project, projects, onToggleTheme, onClose, onSaved } = props;
  const [engine, setEngine] = useState<Engine | undefined>(connection?.engine ?? props.engine);
  /** What a pasted URL said, to start the details with. */
  const [pasted, setPasted] = useState<ParsedConnectionUrl>();
  const title = connection?.name ?? (engine ? `New ${ENGINE_INFO[engine].name} connection` : 'New connection');
  const [safety, setSafety] = useState<Safety>(() => {
    if (!connection) return { tier: 'local', ...TIER_DEFAULTS.local };
    return { color: connection.color ?? '', ...safetyOf(connection) };
  });
  // What a saved Connection holds was decided by someone; of a new one, only what the user has touched.
  const [decided, setDecided] = useState(
    () => new Set<keyof Safety>(connection ? ['color', 'readOnly', 'confirmWrites', 'tlsMode'] : []),
  );
  const urlTlsOf = (parsed?: ParsedConnectionUrl) =>
    parsed && parsed.connection.engine !== 'sqlite' ? parsed.connection.tlsMode : undefined;
  /** To the details, from a pasted URL or from an Engine's card. */
  const start = (next: Engine, parsed?: ParsedConnectionUrl) => {
    setSafety((current) => withUrlTls(current, urlTlsOf(parsed), decided));
    setPasted(parsed);
    setEngine(next);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="topbar" data-color={(engine && safety.color) || undefined}>
        <Brand onClick={onClose} />
        <span className="vr" />
        <nav aria-label="Breadcrumb" className="flex min-w-0 gap-1.5">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Connections
          </button>
          <span aria-hidden className="self-center">
            /
          </span>
          <span className="self-center truncate font-semibold" aria-current="page">
            {title}
          </span>
        </nav>
        {engine && <TierTag tier={safety.tier} />}
        <span className="flex-1" />
        <ThemeButton onClick={onToggleTheme} />
        <button type="button" className="ib" onClick={onClose} aria-label="Close" title="Close">
          <X size={16} strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      {engine ? (
        <Details
          // Another Engine starts over, with its own port.
          key={engine}
          fetchJson={fetchJson}
          pickFile={pickFile}
          engine={engine}
          connection={connection}
          project={project}
          projects={projects}
          safety={safety}
          // A mode the URL asked for is as much the user's as one picked here: a Tier does not loosen it.
          onTier={(tier) =>
            setSafety((current) =>
              withTier(current, tier, urlTlsOf(pasted) ? new Set(decided).add('tlsMode') : decided),
            )
          }
          onSafety={(field, value) => {
            setSafety((current) => ({ ...current, [field]: value }));
            setDecided((current) => new Set(current).add(field));
          }}
          pasted={pasted}
          onBack={connection ? undefined : () => setEngine(undefined)}
          onClose={onClose}
          onSaved={onSaved}
        />
      ) : (
        <main className="min-h-0 flex-1 overflow-auto px-8 pt-9 pb-12">
          <div className="mx-auto flex max-w-[960px] flex-col gap-6">
            <div className="flex flex-col gap-1">
              <h1 className="h m-0 text-[30px]">New connection</h1>
              <p className="help m-0">Paste a URL, or pick an engine.</p>
            </div>
            <PasteUrl onContinue={(parsed) => start(parsed.connection.engine, parsed)} />
            <ul aria-label="Engines" className="cards">
              {ENGINES.map((option) => (
                <li key={option} className="flex">
                  <button
                    type="button"
                    className="card card-hover w-full items-center gap-3 p-3.5"
                    onClick={() => start(option)}
                  >
                    <span className="abbr font-mono" aria-hidden>
                      {ENGINE_INFO[option].abbr}
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="h text-[17px]">{ENGINE_INFO[option].name}</span>
                      <span className="help">{ENGINE_INFO[option].note}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </main>
      )}
    </div>
  );
}

function Details({
  fetchJson,
  pickFile,
  engine,
  connection,
  project,
  projects,
  safety,
  onTier,
  onSafety,
  pasted,
  onBack,
  onClose,
  onSaved,
}: Pick<Props, 'fetchJson' | 'pickFile' | 'connection' | 'project' | 'projects' | 'onClose' | 'onSaved'> & {
  engine: Engine;
  safety: Safety;
  onTier: (tier: Tier) => void;
  onSafety: <K extends keyof Safety>(field: K, value: Safety[K]) => void;
  pasted?: ParsedConnectionUrl;
  onBack?: () => void;
}) {
  // Every field as the text in its input.
  const [values, setValues] = useState(() => {
    const start = connection ?? pasted?.connection;
    const server = start && start.engine !== 'sqlite' ? start : undefined;
    return {
      name: start?.name ?? '',
      host: server?.host ?? 'localhost',
      port: String(server?.port ?? ENGINE_INFO[engine].port ?? ''),
      user: server?.user ?? '',
      database: server?.database ?? '',
      file: start?.engine === 'sqlite' ? start.file : '',
      tlsCa: server?.tlsCa ?? '',
      tlsCert: server?.tlsCert ?? '',
      tlsKey: server?.tlsKey ?? '',
      sshHost: server?.sshHost ?? '',
      sshPort: String(server?.sshPort ?? 22),
      sshUser: server?.sshUser ?? '',
      sshAuth: server?.sshAuth ?? 'key',
      sshKey: server?.sshKey ?? '',
      sshPath: server?.sshPath ?? '',
    };
  });
  const [tunnel, setTunnel] = useState(
    connection !== undefined && connection.engine !== 'sqlite' && connection.sshHost !== undefined,
  );
  // The key's passphrase or the SSH password; like `password`, never handed back.
  const [sshSecret, setSshSecret] = useState('');
  const [sshAskSecret, setSshAskSecret] = useState(
    connection !== undefined && connection.engine !== 'sqlite' && connection.sshAskSecret === true,
  );
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Where it is to be saved: a Project's path, or '' for this machine.
  const [storedIn, setStoredIn] = useState(project ?? '');
  // A broken or missing one takes nothing.
  const targets = projects.filter(({ path, problem }) => !problem || path === project);
  const target = targets.find(({ path }) => path === storedIn);
  // Apart from the values: it goes to the keychain, and the server never hands one back.
  const [password, setPassword] = useState(pasted?.password ?? '');
  const [askPassword, setAskPassword] = useState(
    connection !== undefined && connection.engine !== 'sqlite' && connection.askPassword === true,
  );
  const test = useConnectionTest(fetchJson);
  // Of a saved Connection, each test that ran counts at once; of a new one, the one it is saved after.
  const steps = test.tried?.steps;
  useEffect(() => {
    if (steps && connection) void recordTest(fetchJson, { id: connection.id, project }, steps);
  }, [fetchJson, connection, project, steps]);
  const change = (field: keyof typeof values, value: string) => {
    // From the latest values: a picked file arrives after other fields may have changed.
    setValues((current) => ({ ...current, [field]: value }));
    // A result is about what was tried; the name was no part of it.
    if (field !== 'name') test.reset();
  };
  const chooseTier = (tier: Tier) => {
    onTier(tier);
    test.reset();
  };
  const changeSafety: typeof onSafety = (field, value) => {
    onSafety(field, value);
    if (field !== 'color') test.reset();
  };
  const bind = (field: keyof typeof values) => ({
    value: values[field],
    onChange: (event: { target: { value: string } }) => change(field, event.target.value),
  });
  /** A field for the path of a file, with a button for the host's picker where there is one. */
  const bindFile = (field: keyof typeof values) => ({
    ...bind(field),
    onBrowse:
      pickFile &&
      (() =>
        void pickFile().then(
          (path) => path !== undefined && change(field, path),
          (reason) => setError(`No file was picked: ${errorText(reason)}`),
        )),
  });
  const input = (): ConnectionInput => {
    const { name, host, port, user, database, file, tlsCa, tlsCert, tlsKey } = values;
    const { color, tlsMode, ...rest } = safety;
    const marked = { ...rest, color: color || undefined };
    if (engine === 'sqlite') return { name, engine, file, ...marked };
    const tls = { tlsMode, tlsCa, tlsCert, tlsKey };
    const server = { host, port: Number(port), user, database, ...(askPassword && { askPassword }) };
    return { name, engine, ...server, ...tls, ...marked, ...sshInput() };
  };
  const sshInput = (): SshSettings => {
    if (!tunnel) return {};
    const { sshHost, sshPort, sshUser, sshAuth, sshKey, sshPath } = values;
    // The alias says port, user and key.
    if (sshAuth === 'system') return { sshHost, sshAuth: 'system', ...(sshPath.trim() && { sshPath }) };
    return {
      sshHost,
      sshPort: Number(sshPort),
      sshUser,
      sshAuth: sshAuth as SshAuth,
      ...(sshAuth === 'key' && { sshKey }),
      ...(sshAskSecret && { sshAskSecret }),
    };
  };
  const typedSshSecret = () => (tunnel && sshTakesSecret(values.sshAuth) && sshSecret) || undefined;

  const save = (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    fetchJson(connection ? connectionPath(connection.id, project) : API_PATHS.connections, {
      method: connection ? 'PUT' : 'POST',
      body: { ...input(), password: password || undefined, sshSecret: typedSshSecret(), project: storedIn || undefined },
    }).then(
      async (saved) => {
        const { id, passwordProblem } = saved as SavedConnection;
        if (steps && !connection) await recordTest(fetchJson, { id, project: storedIn || undefined }, steps);
        onSaved(passwordProblem);
      },
      (reason) => {
        setSaving(false);
        setError(`Not saved: ${errorText(reason)}`);
      },
    );
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={save}>
      {/* The test pane goes below the form where there is no room beside it. */}
      <div className="flex min-h-0 flex-1 flex-wrap overflow-auto">
        <main className="min-w-0 flex-[999_1_460px] px-8 py-6">
          <div className="flex max-w-[760px] flex-col gap-5">
            {onBack && (
              <button type="button" className="btn btn-ghost self-start" onClick={onBack}>
                ← Change engine
              </button>
            )}
            {!!pasted?.unused.length && (
              <p className="banner-warn m-0">Not used from the URL: {pasted.unused.join(', ')}.</p>
            )}
            <section className="flex flex-col gap-3">
              <h2 className="h m-0 text-[22px]">General</h2>
              <div className="frow">
                <Field label="Name" required autoFocus {...bind('name')} />
                <StoredIn projects={targets} value={storedIn} onChange={setStoredIn} />
                <TierFields safety={safety} onTier={chooseTier} onChange={changeSafety} />
              </div>
            </section>
            <section className="flex flex-col gap-3">
              <h2 className="h m-0 text-[22px]">Server</h2>
              <div className="frow">
                {engine === 'sqlite' ? (
                  <Field label="File" mono required {...bindFile('file')} />
                ) : (
                  <>
                    <Field label="Host" mono required {...bind('host')} />
                    <Field label="Port" mono required type="number" min={1} max={65535} {...bind('port')} />
                    <Field label="User" mono {...bind('user')} />
                    <Field
                      label="Password"
                      type="password"
                      // Not this page's own password: the browser must not fill in one it has.
                      autoComplete="new-password"
                      disabled={askPassword}
                      help={
                        askPassword
                          ? 'Never stored: you are asked on each connect.'
                          : connection
                            ? 'Leave empty to keep the saved one. You are asked before it goes anywhere else than it was saved for.'
                            : 'Saved to the system keychain, never to a file.'
                      }
                      value={password}
                      onChange={(event) => {
                        setPassword(event.target.value);
                        test.reset();
                      }}
                    />
                    <label className="check col-start-2">
                      <input
                        type="checkbox"
                        checked={askPassword}
                        onChange={(event) => {
                          setAskPassword(event.target.checked);
                          setPassword('');
                          test.reset();
                        }}
                      />
                      Ask every time
                    </label>
                    <Field label="Database" mono {...bind('database')} />
                  </>
                )}
              </div>
            </section>
            <AccessSection safety={safety} tls={engine !== 'sqlite'} onChange={changeSafety} />
            {engine !== 'sqlite' && (
              <SshSection
                bind={bind}
                bindFile={bindFile}
                on={tunnel}
                onToggle={(on) => {
                  setTunnel(on);
                  test.reset();
                }}
                auth={values.sshAuth as SshAuth}
                onAuth={(auth) => {
                  // What was typed was for the other way of signing in.
                  setSshSecret('');
                  change('sshAuth', auth);
                }}
                secret={sshSecret}
                onSecret={(secret) => {
                  setSshSecret(secret);
                  test.reset();
                }}
                askSecret={sshAskSecret}
                onAskSecret={(ask) => {
                  setSshAskSecret(ask);
                  setSshSecret('');
                  test.reset();
                }}
                saved={connection !== undefined}
              />
            )}
            {engine !== 'sqlite' && (
              <TlsSection
                mode={safety.tlsMode}
                onMode={(mode) => changeSafety('tlsMode', mode)}
                bindFile={bindFile}
              />
            )}
            {error && (
              <p role="alert" className="banner-danger m-0">
                {error}
              </p>
            )}
          </div>
        </main>
        {/* Without a typed password the server uses the saved one, or says to ask for it. */}
        <TestPane
          test={test}
          onTest={(answers = { password: password || undefined, sshSecret: typedSshSecret() }) =>
            test.run(input(), answers, connection && { id: connection.id, project })
          }
        />
      </div>
      <footer className="flex h-14 flex-none items-center gap-2 border-t border-divider px-5">
        <span className="help flex-1 wrap-anywhere">
          {target ? `Saved in ${target.file}. The password stays on this machine.` : 'Saved on this machine only.'}
        </span>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          Save
        </button>
      </footer>
    </form>
  );
}

/** Whether it is shared through a Project's files or stays on this machine. */
function StoredIn({
  projects,
  value,
  onChange,
}: {
  projects: ProjectConnections[];
  value: string;
  onChange: (project: string) => void;
}) {
  const id = useId();
  return (
    <>
      <label className="lbl" htmlFor={id}>
        Stored in
      </label>
      <select id={id} className="input max-w-[420px]" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">This machine</option>
        {projects.map(({ path }) => (
          <option key={path} value={path}>
            {projectName(path)} · {path}
          </option>
        ))}
      </select>
    </>
  );
}

export type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  mono?: boolean;
  help?: string;
  onBrowse?: () => void;
};

const SSH_AUTH_NAMES: Record<SshAuth, string> = { key: 'Key file', agent: 'Agent', password: 'Password', system: 'System ssh' };

/** The design's SSH tunnel section. */
export function SshSection({
  bind,
  bindFile,
  on,
  onToggle,
  auth,
  onAuth,
  secret,
  onSecret,
  askSecret,
  onAskSecret,
  saved,
}: {
  bind: (field: 'sshHost' | 'sshPort' | 'sshUser' | 'sshPath') => Omit<FieldProps, 'label'>;
  bindFile: (field: 'sshKey') => Omit<FieldProps, 'label'>;
  on: boolean;
  onToggle: (on: boolean) => void;
  auth: SshAuth;
  onAuth: (auth: SshAuth) => void;
  secret: string;
  onSecret: (secret: string) => void;
  askSecret: boolean;
  onAskSecret: (ask: boolean) => void;
  /** The Connection exists, and may have a secret saved. */
  saved: boolean;
}) {
  const id = useId();
  return (
    <section className="flex flex-col gap-3">
      <h2 className="h m-0 text-[22px]">SSH tunnel</h2>
      <label className="check self-start">
        <input type="checkbox" checked={on} onChange={(event) => onToggle(event.target.checked)} />
        Use SSH tunnel
      </label>
      <span className="help">
        Connect through a bastion host. The host and port of the server are then as the SSH server sees them.
      </span>
      {on && (
        <div className="frow">
          <Field label={auth === 'system' ? 'SSH alias' : 'SSH host'} mono required {...bind('sshHost')} />
          {auth !== 'system' && (
            <>
              <Field label="SSH port" mono required type="number" min={1} max={65535} {...bind('sshPort')} />
              <Field label="SSH user" mono required {...bind('sshUser')} />
            </>
          )}
          <span id={id} className="lbl">
            Authentication
          </span>
          <div className="seg justify-self-start" role="group" aria-labelledby={id}>
            {SSH_AUTHS.map((option) => (
              <button key={option} type="button" aria-pressed={option === auth} onClick={() => onAuth(option)}>
                {SSH_AUTH_NAMES[option]}
              </button>
            ))}
          </div>
          {auth === 'system' && (
            <Field
              label="ssh program"
              mono
              placeholder="ssh"
              help="Optional: a path, when it is not the ssh on the server's PATH."
              {...bind('sshPath')}
            />
          )}
          {auth === 'key' && <Field label="Private key" mono required {...bindFile('sshKey')} />}
          {sshTakesSecret(auth) && (
            <>
              <Field
                label={auth === 'key' ? 'Passphrase' : 'SSH password'}
                type="password"
                autoComplete="new-password"
                disabled={askSecret}
                help={
                  askSecret
                    ? 'Never stored: you are asked on each connect.'
                    : saved
                      ? 'Leave empty to keep the saved one. You are asked before it is used with another SSH server.'
                      : 'Saved to the system keychain, never to a file.'
                }
                value={secret}
                onChange={(event) => onSecret(event.target.value)}
              />
              <label className="check col-start-2">
                <input type="checkbox" checked={askSecret} onChange={(event) => onAskSecret(event.target.checked)} />
                Ask for it every time
              </label>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** The design's SSL / TLS section. */
export function TlsSection({
  mode,
  onMode,
  bindFile,
}: {
  mode: TlsMode;
  onMode: (mode: TlsMode) => void;
  bindFile: (field: 'tlsCa' | 'tlsCert' | 'tlsKey') => Omit<FieldProps, 'label'>;
}) {
  const id = useId();
  return (
    <section className="flex flex-col gap-3">
      <h2 className="h m-0 text-[22px]">SSL / TLS</h2>
      <div className="frow">
        <label className="lbl" htmlFor={id}>
          Mode
        </label>
        <select
          id={id}
          className="input max-w-[320px]"
          aria-describedby={`${id}-help`}
          value={mode}
          onChange={(event) => onMode(event.target.value as TlsMode)}
        >
          {TLS_MODES.map((option) => (
            <option key={option} value={option}>
              {TLS_MODE_NAMES[option]}
            </option>
          ))}
        </select>
        <span id={`${id}-help`} className="help col-start-2">
          Prefer encrypts if the server can. Require always encrypts, without checking who answers. Verify CA checks the
          server’s certificate; Verify full also checks that it is for this host.
          Staging and production default to Verify full.
        </span>
        <Field label="CA certificate" mono placeholder="Well known authorities" {...bindFile('tlsCa')} />
        <Field label="Client certificate" mono placeholder="Optional" {...bindFile('tlsCert')} />
        <Field label="Client key" mono placeholder="Optional" {...bindFile('tlsKey')} />
      </div>
    </section>
  );
}

/** A label and its input: two cells of a `.frow`. With `onBrowse`, a button beside the input. */
export function Field({ label, mono, help, onBrowse, ...input }: FieldProps) {
  const id = useId();
  const box = (
    <input
      id={id}
      className={`input max-w-[420px]${mono ? ' mono' : ''}`}
      autoComplete="off"
      spellCheck={false}
      aria-describedby={help ? `${id}-help` : undefined}
      {...input}
    />
  );
  return (
    <>
      <label className="lbl" htmlFor={id}>
        {label}
      </label>
      {onBrowse ? (
        <div className="flex gap-2">
          {box}
          <button
            type="button"
            className="ib"
            aria-label={`Browse for ${label}`}
            title="Browse…"
            onClick={onBrowse}
          >
            <FolderOpen size={14} strokeWidth={1.5} aria-hidden />
          </button>
        </div>
      ) : (
        box
      )}
      {help && (
        <span id={`${id}-help`} className="help col-start-2">
          {help}
        </span>
      )}
    </>
  );
}
