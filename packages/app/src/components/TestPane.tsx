import { API_PATHS, type ConnectionInput, type TestConnectionResult, type TestStep } from '@agentable/shared';
import { Check, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { PasswordDialog } from './PasswordDialog.tsx';

interface Tried {
  target: ConnectionInput;
  /** Left out while the server is still at it. */
  steps?: TestStep[];
  /** Why the password has to be typed before anything is tried. */
  passwordNeeded?: string;
  /** Why the test could not run at all. */
  error?: string;
}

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
    run(target: ConnectionInput, password?: string, id?: string) {
      const mine = ++latest.current;
      const settle = (outcome: Omit<Tried, 'target'>) => {
        if (mine === latest.current) setTried({ target, ...outcome });
      };
      setTried({ target });
      fetchJson(API_PATHS.testConnection, { method: 'POST', body: { connection: target, password, id } }).then(
        (result) => {
          const { steps, passwordNeeded } = result as TestConnectionResult;
          settle(passwordNeeded ? { passwordNeeded } : { steps });
        },
        (reason) => settle({ error: `Not tested: ${errorText(reason)}` }),
      );
    },
  };
}

/** What each step is about, for this target. */
function labelOf(id: TestStep['id'], target: ConnectionInput) {
  if (target.engine === 'sqlite') return id === 'open' ? `Open ${target.file}` : 'SQLite version';
  if (id === 'resolve') return `Resolve ${target.host}`;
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
  /** `password`: the one the user was just asked for. */
  onTest: (password?: string) => void;
}) {
  const { tried } = test;
  const running = tried !== undefined && !tried.steps && !tried.error && !tried.passwordNeeded;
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
      {tried?.error && (
        <p role="alert" className="banner-danger m-0">
          {tried.error}
        </p>
      )}
      {tried?.passwordNeeded && tried.target.engine !== 'sqlite' && (
        <PasswordDialog
          title={`Password for ${tried.target.user ? `${tried.target.user}@` : ''}${tried.target.host}`}
          why={tried.passwordNeeded}
          // Empty is an answer too: not every account has a password.
          onSubmit={onTest}
          onCancel={test.reset}
        />
      )}
    </aside>
  );
}
