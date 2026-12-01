import {
  API_PATHS,
  type ConnectionInput,
  type TestConnectionRequest,
  type TestConnectionResult,
  type TestStep,
} from '@agentable/shared';
import { Check, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { FilesDialog } from './FilesDialog.tsx';
import { HostKeyDialog } from './HostKeyDialog.tsx';
import { PasswordDialog } from './PasswordDialog.tsx';

/** What was typed or accepted for a test. */
export type Answers = Pick<
  TestConnectionRequest,
  | 'password'
  | 'sshSecret'
  | 'trustHostKey'
  | 'keep'
  | 'keepSshSecret'
  | 'allowFiles'
  | 'sendSaved'
  | 'sendSavedSshSecret'
>;

/** The server's answer, but for the steps of a test that did not run. */
type Tried = Partial<TestConnectionResult> & {
  target: ConnectionInput;
  /** Sent with it, and sent again with the next answer the user is asked for. */
  answers: Answers;
  /** Why the test could not run at all. */
  error?: string;
};

export function useConnectionTest(fetchJson: FetchJson) {
  const [tried, setTried] = useState<Tried>();
  // The latest test asked for; the answer to any other is out of date.
  const latest = useRef(0);
  return {
    tried,
    reset() {
      latest.current++;
      setTried(undefined);
    },
    /** The user would not accept the host key: the steps stay. */
    dismissHostKey() {
      setTried((current) => current && { ...current, hostKey: undefined });
    },
    /** `saved`: which saved Connection this is, and in which Project. */
    run(target: ConnectionInput, answers: Answers, saved?: Pick<TestConnectionRequest, 'id' | 'project'>) {
      const mine = ++latest.current;
      const settle = (outcome: Omit<Tried, 'target' | 'answers'>) => {
        if (mine === latest.current) setTried({ target, answers, ...outcome });
      };
      setTried({ target, answers });
      fetchJson(API_PATHS.testConnection, { method: 'POST', body: { connection: target, ...answers, ...saved } }).then(
        (result) => {
          const { steps, ...rest } = result as TestConnectionResult;
          // A question about a secret or a file comes with no steps: nothing was tried.
          settle(rest.passwordNeeded || rest.sshSecretNeeded || rest.filesToAllow ? rest : { steps, ...rest });
        },
        (reason) => settle({ error: `Not tested: ${errorText(reason)}` }),
      );
    },
  };
}

/** What each step is about, for this target. */
function labelOf(id: TestStep['id'], target: ConnectionInput) {
  if (target.engine === 'sqlite') return id === 'open' ? `Open ${target.file}` : 'SQLite version';
  if (id === 'resolve') return `Resolve ${target.sshHost ?? target.host}`;
  if (id === 'tunnel') return `SSH tunnel as ${target.sshUser}`;
  if (id === 'reach') return `Reach ${target.host}:${target.port}`;
  if (id === 'signIn') return target.user ? `Sign in as ${target.user}` : 'Sign in';
  return 'Server version';
}

const SAID = { ok: 'passed', failed: 'failed', skipped: 'not run' };
const MARKS = {
  ok: <Check size={13} strokeWidth={2} />,
  failed: <X size={13} strokeWidth={2} />,
  skipped: '·',
};

/** The design's Test aside: the button, and how each step went. */
export function TestPane({
  test,
  onTest,
}: {
  test: ReturnType<typeof useConnectionTest>;
  /** `answers`: what the user was just asked for, with what was sent before. */
  onTest: (answers?: Answers) => void;
}) {
  const { tried } = test;
  const asking = tried?.passwordNeeded ?? tried?.sshSecretNeeded ?? tried?.filesToAllow;
  const running = tried !== undefined && !tried.steps && !tried.error && !asking;
  const answer = (more: Answers) => onTest({ ...tried!.answers, ...more });
  const server = tried && tried.target.engine !== 'sqlite' ? tried.target : undefined;
  const failed = tried?.steps?.find((step) => step.status === 'failed');
  let outcome = '';
  if (running) outcome = 'Testing…';
  else if (failed) outcome = `The test failed at: ${labelOf(failed.id, tried!.target)}.`;
  else if (tried?.steps) outcome = 'The connection works.';

  return (
    <aside aria-label="Connection test" className="testpane">
      <span className="cap">Test</span>
      <button type="button" className="btn self-start" disabled={running} onClick={() => onTest()}>
        {running ? 'Testing…' : tried ? 'Test again' : 'Test connection'}
      </button>
      {tried?.steps && (
        <ol aria-label="Test steps" className="m-0 flex list-none flex-col gap-2 p-0">
          {tried.steps.map(({ id, status, detail }) => (
            <li key={id} className="flex items-start gap-2">
              <span className={`stepmark ${status}`} aria-hidden>
                {MARKS[status]}
              </span>
              <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
                <span>
                  {labelOf(id, tried.target)}
                  <span className="sr-only">: {SAID[status]}</span>
                </span>
                <span className="help font-mono">{detail ?? (status === 'skipped' && SAID.skipped)}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {/* Always there, so that what appears in it is announced. */}
      <p role="status" className="help m-0">
        {outcome}
      </p>
      {tried?.passwordProblem && (
        <p role="alert" className="banner-warn m-0">
          {tried.passwordProblem}
        </p>
      )}
      {tried?.error && (
        <p role="alert" className="banner-danger m-0">
          {tried.error}
        </p>
      )}
      {tried?.filesToAllow && server && (
        <FilesDialog
          filesToAllow={tried.filesToAllow}
          connection={server}
          onAllow={() => answer({ allowFiles: tried.filesToAllow!.approval })}
          onCancel={test.reset}
        />
      )}
      {tried?.passwordNeeded && server && (
        <PasswordDialog
          // One dialog after the other: neither starts with what was typed into the one before.
          key="password"
          title={`Password for ${server.user ? `${server.user}@` : ''}${server.host}`}
          why={tried.passwordNeeded}
          // Empty is an answer too: not every account has a password.
          // What was asked for is to be asked for once: the server keeps it, if none is kept yet.
          onSubmit={(password) => answer({ password, keep: true })}
          saved={
            tried.passwordApproval === undefined
              ? undefined
              : {
                  label: 'Send the saved password',
                  onUse: () => answer({ sendSaved: tried.passwordApproval, keep: true }),
                }
          }
          onCancel={test.reset}
        />
      )}
      {tried?.sshSecretNeeded && server && (
        <PasswordDialog
          key="sshSecret"
          title={
            server.sshAuth === 'key'
              ? `Passphrase for ${server.sshKey}`
              : `SSH password for ${server.sshUser}@${server.sshHost}`
          }
          label={server.sshAuth === 'key' ? 'Passphrase' : 'Password'}
          why={tried.sshSecretNeeded}
          onSubmit={(sshSecret) => answer({ sshSecret, keepSshSecret: true })}
          saved={
            tried.sshSecretApproval === undefined
              ? undefined
              : {
                  label: server.sshAuth === 'key' ? 'Use the saved passphrase' : 'Send the saved password',
                  onUse: () => answer({ sendSavedSshSecret: tried.sshSecretApproval, keepSshSecret: true }),
                }
          }
          onCancel={test.reset}
        />
      )}
      {tried?.hostKey && (
        <HostKeyDialog
          hostKey={tried.hostKey}
          onTrust={() => answer({ trustHostKey: tried.hostKey!.fingerprint })}
          onCancel={test.dismissHostKey}
        />
      )}
    </aside>
  );
}
