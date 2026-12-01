import {
  API_PATHS,
  ENGINES,
  TLS_MODES,
  type Connection,
  type ConnectionInput,
  type Engine,
  type SavedConnection,
  type TlsMode,
} from '@agentable/shared';
import type { ParsedConnectionUrl } from '@agentable/shared/connectionUrl';
import { X } from 'lucide-react';
import { useId, useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { connectionPath, errorText, type FetchJson } from '../api.ts';
import { PasteUrl } from '../components/PasteUrl.tsx';
import { TestPane, useConnectionTest } from '../components/TestPane.tsx';
import { Brand, ThemeButton } from '../components/TopBar.tsx';
import { ENGINE_INFO } from '../engines.ts';

const TLS_MODE_NAMES: Record<TlsMode, string> = {
  disable: 'Disable',
  prefer: 'Prefer',
  require: 'Require',
  'verify-ca': 'Verify CA',
  'verify-full': 'Verify full',
};

/** Asks for one of this machine's files and answers its absolute path, or nothing if the user gave up. */
export type PickFile = () => Promise<string | undefined>;

interface Props {
  /** The host's native file picker. Left out, paths are typed. */
  pickFile?: PickFile;
  fetchJson: FetchJson;
  /** The one being edited. Left out, a new one is made. */
  connection?: Connection;
  onToggleTheme: () => void;
  /** Back to the home page without saving. */
  onClose: () => void;
  /** Saved, and back to the home page. `notice` is what the user still has to know. */
  onSaved: (notice?: string) => void;
}

/** The design's New connection flow: paste a URL or pick the Engine, then its details. Editing starts at the details. */
export function ConnectionPage({ fetchJson, pickFile, connection, onToggleTheme, onClose, onSaved }: Props) {
  const [engine, setEngine] = useState<Engine | undefined>(connection?.engine);
  /** What a pasted URL said, to start the details with. */
  const [pasted, setPasted] = useState<ParsedConnectionUrl>();
  const title = connection?.name ?? (engine ? `New ${ENGINE_INFO[engine].name} connection` : 'New connection');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="topbar">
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
              <p className="help m-0">Paste a URL, or pick a driver.</p>
            </div>
            <PasteUrl
              onContinue={(parsed) => {
                setPasted(parsed);
                setEngine(parsed.connection.engine);
              }}
            />
            <ul aria-label="Engines" className="cards">
              {ENGINES.map((option) => (
                <li key={option} className="flex">
                  <button
                    type="button"
                    className="card card-hover w-full items-center gap-3 p-3.5"
                    onClick={() => {
                      setPasted(undefined);
                      setEngine(option);
                    }}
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
  pasted,
  onBack,
  onClose,
  onSaved,
}: Pick<Props, 'fetchJson' | 'pickFile' | 'connection' | 'onClose' | 'onSaved'> & {
  engine: Engine;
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
      tlsMode: server?.tlsMode ?? 'prefer',
      tlsCa: server?.tlsCa ?? '',
      tlsCert: server?.tlsCert ?? '',
      tlsKey: server?.tlsKey ?? '',
    };
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Apart from the values: it goes to the keychain, and the server never hands one back.
  const [password, setPassword] = useState(pasted?.password ?? '');
  const [askPassword, setAskPassword] = useState(
    connection !== undefined && connection.engine !== 'sqlite' && connection.askPassword === true,
  );
  const test = useConnectionTest(fetchJson);
  const change = (field: keyof typeof values, value: string) => {
    // From the latest values: a picked file arrives after other fields may have changed.
    setValues((current) => ({ ...current, [field]: value }));
    // A result is about what was tried; the name was no part of it.
    if (field !== 'name') test.reset();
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
    const { name, host, port, user, database, file, tlsMode, tlsCa, tlsCert, tlsKey } = values;
    if (engine === 'sqlite') return { name, engine, file };
    const tls = { tlsMode: tlsMode as TlsMode, tlsCa, tlsCert, tlsKey };
    return { name, engine, host, port: Number(port), user, database, ...tls, ...(askPassword && { askPassword }) };
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    fetchJson(connection ? connectionPath(connection.id) : API_PATHS.connections, {
      method: connection ? 'PUT' : 'POST',
      body: { ...input(), password: password || undefined },
    }).then(
      (saved) => onSaved((saved as SavedConnection).passwordProblem),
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
                ← Change driver
              </button>
            )}
            {!!pasted?.unused.length && (
              <p className="banner-warn m-0">Not used from the URL: {pasted.unused.join(', ')}.</p>
            )}
            <section className="flex flex-col gap-3">
              <h2 className="h m-0 text-[22px]">General</h2>
              <div className="frow">
                <Field label="Name" required autoFocus {...bind('name')} />
              </div>
            </section>
            <section className="flex flex-col gap-3">
              <h2 className="h m-0 text-[22px]">Server</h2>
              <div className="frow">
                {engine === 'sqlite' ? (
                  <Field label="File" mono required {...bind('file')} />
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
                            ? 'Leave empty to keep the saved one. It is sent only to the host and port it was saved for.'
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
            {engine !== 'sqlite' && <TlsSection bind={bind} bindFile={bindFile} />}
            {error && (
              <p role="alert" className="banner-danger m-0">
                {error}
              </p>
            )}
          </div>
        </main>
        {/* Without a typed password the server uses the saved one, or says to ask for it. */}
        <TestPane test={test} onTest={(typed = password || undefined) => test.run(input(), typed, connection?.id)} />
      </div>
      <footer className="flex h-14 flex-none items-center gap-2 border-t border-divider px-5">
        <span className="help flex-1">Saved on this machine only.</span>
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

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  mono?: boolean;
  help?: string;
  onBrowse?: () => void;
};

/** The design's SSL / TLS section. */
function TlsSection({
  bind,
  bindFile,
}: {
  bind: (field: 'tlsMode') => { value: string; onChange: (event: { target: { value: string } }) => void };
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
        <select id={id} className="input max-w-[320px]" aria-describedby={`${id}-help`} {...bind('tlsMode')}>
          {TLS_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {TLS_MODE_NAMES[mode]}
            </option>
          ))}
        </select>
        <span id={`${id}-help`} className="help col-start-2">
          Prefer encrypts if the server can. Require always encrypts, without checking who answers. Verify CA checks the
          server’s certificate; Verify full also checks that it is for this host.
        </span>
        <Field label="CA certificate" mono placeholder="Well known authorities" {...bindFile('tlsCa')} />
        <Field label="Client certificate" mono placeholder="Optional" {...bindFile('tlsCert')} />
        <Field label="Client key" mono placeholder="Optional" {...bindFile('tlsKey')} />
      </div>
    </section>
  );
}

/** A label and its input: two cells of a `.frow`. With `onBrowse`, a button beside the input. */
function Field({ label, mono, help, onBrowse, ...input }: FieldProps) {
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
          <button type="button" className="btn" aria-label={`Browse for ${label}`} onClick={onBrowse}>
            Browse…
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
