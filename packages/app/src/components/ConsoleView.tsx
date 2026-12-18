import {
  API_PATHS,
  safetyOf,
  type ConnectAnswers,
  type ConnectQuestions,
  type ConsoleDatabasesResult,
  type ConsoleMoreResult,
  type ConsoleExplainResult,
  type ConsoleRunRequest,
  type ConsoleRunResult,
  type ConsoleTransaction,
  type ConsoleTransactionRequest,
  type ConsoleTransactionResult,
  type Engine,
  type RunOutcome,
  type TransactionState,
  type WritesToConfirm,
} from '@agentable/shared';
import { ChevronDown, Play, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import type { ConsoleTab } from '../consoles.ts';
import { databaseOf, type Item } from '../home.ts';
import { ConfirmWritesDialog } from './ConfirmWritesDialog.tsx';
import { ConnectQuestionDialogs } from './ConnectQuestionDialogs.tsx';
import { Dialog } from './Dialog.tsx';
import { ResultPane, summary, type Message } from './ResultPane.tsx';
import { RowMenu } from './RowMenu.tsx';
import { SaveQuery } from './SaveQuery.tsx';
import { TierTag } from './Safety.tsx';
import { isNotConnected, LOST_TRANSACTION } from '../reconnect.ts';
import { NotConnected, useReconnect } from './useReconnect.tsx';
import { SqlEditor, type SqlEditorHandle, type ToRun } from './SqlEditor.tsx';

interface Props {
  fetchJson: FetchJson;
  tab: ConsoleTab;
  /** Its Connection as it is saved; left out when it is not, or not read yet. */
  item?: Item;
  /** It is the Console on screen. The others stay mounted, so that nothing in them is lost. */
  shown: boolean;
  /** The editor's text is now this. */
  onChange: (text: string) => void;
  /** The server said which version the Console is connected to. */
  onConnected: (serverVersion: string) => void;
  /** The opened Projects' paths, where a query may be saved. */
  projects: string[];
  onSaved: () => void;
  /** The user picked a transaction mode. */
  onManual: (manual: boolean) => void;
  /** The user picked a database; left out, the Connection's own. */
  onDatabase: (database?: string) => void;
  /**
   * What the Console has open changed: what the server last said, and while something runs in manual mode, a
   * transaction for sure. Also told when the Console goes.
   */
  onTransaction: (transaction?: TransactionState) => void;
  /**
   * The session outlives the component: whoever mounted it closes it. A host may unmount a Console while
   * another tab shows. `used`: it has run something; `transaction`: what it has open.
   */
  session?: { used: boolean; transaction?: TransactionState };
  /** The Console connected its Connection again: the host reads what is connected. */
  onReconnected?: () => void;
}

/** What was sent, and the editor's whole text then. `explain`: for its plan, not to be run. */
type Sent = ToRun & { text: string; explain?: true };

interface Run {
  running?: boolean;
  /** More rows of the last result are being read. */
  loading?: boolean;
  moreFailure?: string;
  cancelled?: boolean;
  /** What is being run, to be sent again with an answer. */
  sent?: Sent;
  outcomes?: RunOutcome[];
  /** Each outcome's statement. */
  statements?: string[];
  /** Where in the editor the failed statement went wrong. */
  place?: string;
  failure?: string;
  warning?: string;
  questions?: ConnectQuestions;
  confirm?: WritesToConfirm;
  explained?: { plan?: ConsoleExplainResult['plan']; ms?: number };
}

const LOST = 'The transaction was lost: its session ended, or the connection changed. What was not committed is gone.';

/** The messages list holds no more than this, the oldest going first. */
const MESSAGES = 500;
/** Of a statement, no more than this is listed. */
const LISTED = 2000;

function lineAndColumn(text: string, position: number) {
  const lines = text.slice(0, position).split('\n');
  return `Line ${lines.length}, column ${lines.at(-1)!.length + 1}`;
}

/** One Console: its toolbar, its editor and what the last run answered. */
export function ConsoleView(props: Props) {
  const { fetchJson, tab, item, shown, onChange, onConnected, projects, onSaved, onManual, onDatabase, onTransaction, session, onReconnected } = props;
  const [run, setRun] = useState<Run>({});
  const [transaction, setTransaction] = useState<TransactionState | undefined>(session?.transaction);
  /** The server has no session of the Connection; `transaction`: one was open when that was found out. */
  const [lost, setLost] = useState<{ transaction: boolean }>();
  /** Commit or Rollback is on its way. */
  const [ending, setEnding] = useState(false);
  /** The list of databases is on its way, or the Console is leaving one. */
  const [moving, setMoving] = useState(false);
  /** The database picker: where it opens, and what is to show there. */
  const [picker, setPicker] = useState<{
    at: { x: number; y: number };
    databases?: string[];
    questions?: ConnectQuestions;
  }>();
  /** Picked while a transaction is open: the user is asked first. */
  const [switching, setSwitching] = useState<{ database?: string }>();
  const safety = item && safetyOf(item.connection);
  /** A Read-only connection has no transaction mode. */
  const manual = !!tab.manual && !safety?.readOnly;
  /** How often something was sent: the output starts afresh each time. */
  const [runs, setRuns] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const editor = useRef<SqlEditorHandle>(null);
  /** What the user gave for connecting so far, sent again with the next answer. */
  const answers = useRef<ConnectAnswers>({});
  /** What showed before what is being sent, to show again if the user does not confirm it. */
  const before = useRef<Run>({});
  /** The server may have a session of this Console. */
  const used = useRef(session?.used ?? false);
  const busy = useRef(false);
  // The dialect stays as it was if the Connection goes.
  const [engine, setEngine] = useState<Engine>(item?.connection.engine ?? 'sqlite');
  if (item && item.connection.engine !== engine) setEngine(item.connection.engine);

  // The session goes with the Console.
  useEffect(
    () => () => {
      if (!used.current || session) return;
      const path = `${API_PATHS.consoles}?${new URLSearchParams({ console: tab.id })}`;
      // Nobody is left to tell.
      fetchJson(path, { method: 'DELETE' }).catch(() => {});
    },
    [fetchJson, tab.id, session],
  );

  const open = transaction ?? (manual && (run.running || ending) ? 'open' : undefined);
  const report = useRef(onTransaction);
  useEffect(() => {
    report.current = onTransaction;
  });
  useEffect(() => report.current(open), [open]);
  useEffect(() => () => void (!session && report.current(undefined)), [session]);

  const say = (text: string, failed?: boolean) => {
    const time = new Date().toLocaleTimeString('en-GB');
    setMessages((before) => [...before, { text: `[${time}] ${text}`, failed }].slice(-MESSAGES));
  };
  /** Takes what an answer says of the transaction; answers what the user is to be warned of. */
  const noted = ({ transaction, transactionLost }: ConsoleTransaction) => {
    setTransaction(transaction);
    if (!transactionLost) return undefined;
    say(LOST, true);
    return LOST;
  };

  /** What a run did, to be shown; it is listed on the way. */
  const ran = (sent: Sent, outcomes: RunOutcome[], notRun = 0, cancelled = false): Run => {
    const time = new Date().toLocaleTimeString('en-GB');
    const where = item && (tab.database ?? (databaseOf(item) || item.connection.name));
    const said: Message[] = [];
    let place: string | undefined;
    const statements = outcomes.map((outcome) => {
      const statement = sent.sql.slice(outcome.from, outcome.to);
      const listed = statement.length > LISTED ? `${statement.slice(0, LISTED)}…` : statement;
      said.push({ text: `[${time}] ${where}> ${listed}` });
      if (!('error' in outcome)) {
        said.push({ text: `[${time}] ${summary(outcome)}` });
        return statement;
      }
      const position = sent.from + outcome.from + (outcome.at ?? 0);
      place = lineAndColumn(sent.text, position);
      said.push({ text: `[${time}] ${place}: ${outcome.error}`, failed: true });
      // Not under the hands of someone who has typed since.
      if (editor.current!.text() === sent.text) editor.current!.goTo(position);
      return statement;
    });
    if (cancelled) said.push({ text: `[${time}] Cancelled` });
    if (notRun) said.push({ text: `[${time}] ${notRun} ${notRun === 1 ? 'statement' : 'statements'} not run` });
    setMessages((before) => [...before, ...said].slice(-MESSAGES));
    return { outcomes, statements, place, cancelled };
  };

  /** What explaining answered, to be shown. */
  const planned = (sent: Sent, result: ConsoleExplainResult): Run => {
    const { serverVersion, plan, failure, ms, passwordProblem, transaction, transactionLost, ...questions } = result;
    const lost = noted({ transaction, transactionLost });
    if (lost) return { warning: `${lost} Nothing was explained.`, explained: {} };
    if (!plan && !failure) return Object.keys(questions).length ? { sent, questions, explained: {} } : {};
    answers.current = {};
    if (serverVersion) onConnected(serverVersion);
    const shown = { explained: { plan, ms }, warning: passwordProblem };
    if (!failure) return shown;
    if (failure.at === undefined) return { ...shown, failure: failure.error };
    const position = sent.from + failure.at;
    if (editor.current!.text() === sent.text) editor.current!.goTo(position);
    return { ...shown, failure: `${lineAndColumn(sent.text, position)}: ${failure.error}` };
  };

  const send = (sent: Sent, more: ConnectAnswers = {}, confirmed?: string) => {
    if (busy.current || !item) return;
    busy.current = true;
    used.current = true;
    if (session) session.used = true;
    answers.current = { ...answers.current, ...more };
    // Not what only asked something about it.
    if (!run.questions && !run.confirm) before.current = run;
    const explained = sent.explain && {};
    setRun({ running: true, sent, explained });
    setRuns((before) => before + 1);
    const { sql, delimiter } = sent;
    const body: ConsoleRunRequest = {
      ...tab.connection,
      ...answers.current,
      console: tab.id,
      sql,
      delimiter,
      ...(manual && { manual }),
      ...(tab.database !== undefined && { database: tab.database }),
      ...(confirmed && { confirmed }),
    };
    fetchJson(sent.explain ? API_PATHS.consoleExplain : API_PATHS.consoleRun, { method: 'POST', body })
      .then(
        (result) => {
          if (sent.explain) return setRun(planned(sent, result as ConsoleExplainResult));
          const { transaction, transactionLost, ...answered } = result as ConsoleRunResult;
          const { serverVersion, outcomes, notRun, cancelled, confirm, passwordProblem, ...questions } = answered;
          const lost = noted({ transaction, transactionLost });
          if (confirm && !lost) {
            answers.current = {};
            if (serverVersion) onConnected(serverVersion);
            // Said once, and what is shown now goes with the run.
            if (passwordProblem) say(passwordProblem, true);
            setRun({ sent, confirm });
            return;
          }
          if (!outcomes) {
            if (lost) setRun({ warning: `${lost} Nothing was run.` });
            else setRun(Object.keys(questions).length ? { sent, questions } : {});
            return;
          }
          // Connected: what was given has served, and is not held on to.
          answers.current = {};
          if (serverVersion) onConnected(serverVersion);
          const warning = [lost, passwordProblem].filter(Boolean).join(' ') || undefined;
          setRun({ ...ran(sent, outcomes, notRun, cancelled), warning });
        },
        (reason) => {
          answers.current = {};
          if (isNotConnected(reason)) return setLost({ transaction: !!transaction });
          setRun({ failure: errorText(reason), explained });
        },
      )
      .finally(() => (busy.current = false));
  };
  const runNow = (explain?: true) => {
    const toRun = editor.current!.toRun();
    if (toRun) send({ ...toRun, text: editor.current!.text(), explain });
  };
  /** The next rows of the last statement's result, added to those shown. */
  const loadMore = () => {
    if (busy.current) return;
    busy.current = true;
    setRun((before) => ({ ...before, loading: true }));
    fetchJson(API_PATHS.consoleMore, { method: 'POST', body: { console: tab.id } })
      .then(
        (result) => {
          const { rows, more, ...state } = result as ConsoleMoreResult;
          noted(state);
          setRun((before) => {
            const outcomes = before.outcomes!.map((outcome, at) =>
              at === before.outcomes!.length - 1 && 'rows' in outcome
                ? { ...outcome, rows: outcome.rows.concat(rows), more }
                : outcome,
            );
            return { ...before, loading: false, outcomes };
          });
        },
        (reason) =>
          isNotConnected(reason)
            ? (setRun((before) => ({ ...before, loading: false })), setLost({ transaction: !!transaction }))
            : setRun((before) => ({ ...before, loading: false, moreFailure: errorText(reason) })),
      )
      .finally(() => (busy.current = false));
  };
  const end = (action: ConsoleTransactionRequest['action']) => {
    if (busy.current) return;
    busy.current = true;
    setEnding(true);
    const body: ConsoleTransactionRequest = { console: tab.id, action };
    fetchJson(API_PATHS.consoleTransaction, { method: 'POST', body })
      .then(
        (result) => {
          const { failure, ...state } = result as ConsoleTransactionResult;
          const lost = noted(state);
          const problem = failure === undefined ? lost : `Could not ${action}: ${failure}`;
          if (failure !== undefined) say(problem!, true);
          else if (!lost) say(action === 'commit' ? 'Committed' : 'Rolled back');
          setRun((before) => ({ ...before, warning: problem }));
        },
        (reason) =>
          isNotConnected(reason)
            ? setLost({ transaction: !!transaction })
            : setRun((before) => ({ ...before, warning: `Could not ${action}: ${errorText(reason)}` })),
      )
      .finally(() => {
        busy.current = false;
        setEnding(false);
      });
  };
  const listDatabases = (at: { x: number; y: number }, more: ConnectAnswers = {}) => {
    if (busy.current) return;
    busy.current = true;
    setMoving(true);
    setPicker(undefined);
    answers.current = { ...answers.current, ...more };
    fetchJson(API_PATHS.consoleDatabases, { method: 'POST', body: { ...tab.connection, ...answers.current } })
      .then(
        (result) => {
          const { databases, passwordProblem, ...questions } = result as ConsoleDatabasesResult;
          if (passwordProblem) say(passwordProblem, true);
          if (databases) {
            // Not held on to: by the next run the Connection may lead elsewhere.
            answers.current = {};
            setPicker({ at, databases });
          } else if (Object.keys(questions).length) setPicker({ at, questions });
        },
        (reason) => {
          answers.current = {};
          setRun((before) => ({ ...before, warning: `Could not list the databases: ${errorText(reason)}` }));
        },
      )
      .finally(() => {
        busy.current = false;
        setMoving(false);
      });
  };
  /** Closes the session, and with it an open transaction: the next run opens one on the other database. */
  const switchTo = (database?: string) => {
    setSwitching(undefined);
    busy.current = true;
    setMoving(true);
    const path = `${API_PATHS.consoles}?${new URLSearchParams({ console: tab.id })}`;
    (used.current ? fetchJson(path, { method: 'DELETE' }) : Promise.resolve())
      .then(
        () => {
          setTransaction(undefined);
          // What shows is of the database that is left.
          setRun({});
          onDatabase(database);
        },
        (reason) => setRun((before) => ({ ...before, warning: `Could not switch: ${errorText(reason)}` })),
      )
      .finally(() => {
        busy.current = false;
        setMoving(false);
      });
  };
  const dropPicker = () => {
    answers.current = {};
    setPicker(undefined);
  };
  /** Left out: none, which only a MySQL or MariaDB Connection that names none goes back to. */
  const pick = (name?: string) => {
    setPicker(undefined);
    const database = name === databaseOf(item!) ? undefined : name;
    if (database === tab.database) return;
    if (transaction) setSwitching({ database });
    else switchTo(database);
  };
  const cancel = () => {
    fetchJson(API_PATHS.consoleCancel, { method: 'POST', body: { console: tab.id } }).catch((reason) =>
      setRun((before) => ({ ...before, warning: `Could not cancel: ${errorText(reason)}` })),
    );
  };
  const giveUp = () => {
    answers.current = {};
    setRun({});
  };
  /** Nothing was run: what showed before shows again. */
  const decline = () => setRun(before.current);
  const again = useReconnect(fetchJson, item, shown, () => {
    // The transaction went with the connection; what the Console says of it is said once.
    if (lost?.transaction) {
      setTransaction(undefined);
      say(LOST_TRANSACTION, true);
      setRun((before) => ({ ...before, warning: LOST_TRANSACTION }));
    }
    setLost(undefined);
    onReconnected?.();
  });
  // While the user is asked, the earlier result stays in view.
  const output = run.confirm ? before.current : run;
  const working = run.running || run.loading || ending || moving;
  const database = tab.database ?? (item && databaseOf(item));

  return (
    <div className={shown ? 'flex min-h-0 flex-1 flex-col' : undefined} hidden={!shown}>
      {lost && item && <NotConnected name={item.connection.name} {...again} />}
      {/* Kept mounted, hidden: the editor's text and what the last run answered stay. */}
      <div className={lost ? undefined : 'flex min-h-0 flex-1 flex-col'} hidden={!!lost}>
      <div
        role="toolbar"
        aria-label="Console"
        className="flex min-h-9 flex-none flex-wrap items-center gap-2 border-b border-divider px-2 py-1"
      >
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => runNow()}
          disabled={!item || working}
          title="Run statement (⌘↵)"
          aria-label="Run"
        >
          <Play size={11} fill="currentColor" aria-hidden />
          Run
        </button>
        {(run.running || run.loading) && (
          <button type="button" className="btn btn-sm" onClick={cancel} aria-label="Cancel" title="Cancel the query">
            <Square size={10} fill="currentColor" aria-hidden />
            Cancel
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => runNow(true)}
          disabled={!item || working}
          title="Show the plan of the statement, without running it"
        >
          Explain
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => editor.current!.format()}
          title="Format the selected statements, or all of them (⌥⌘L)"
        >
          Format
        </button>
        <SaveQuery
          fetchJson={fetchJson}
          text={() => editor.current!.text()}
          projects={projects}
          from={tab.saved}
          project={tab.connection.project}
          onSaved={onSaved}
        />
        <span className="kbd">⌘↵</span>
        <span className="flex-1" />
        {open && (
          <span role="status" aria-label="Transaction" className="tag warn">
            {open === 'failed' ? 'Transaction failed' : 'Transaction open'}
          </span>
        )}
        {(manual || open) && (
          <>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => end('commit')}
              disabled={transaction !== 'open' || working}
              title={transaction === 'failed' ? 'A failed transaction can only be rolled back' : undefined}
            >
              Commit
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => end('rollback')}
              disabled={!transaction || working}
            >
              Rollback
            </button>
          </>
        )}
        {item && !safety?.readOnly && (
          <div role="group" aria-label="Transaction mode" className="seg">
            <button
              type="button"
              aria-pressed={!manual}
              onClick={() => onManual(false)}
              // What is open would otherwise stay open in a mode that has no end to it.
              disabled={working || (manual && !!open)}
              title={manual && open ? 'Commit or roll back first' : 'Each statement is committed by itself'}
            >
              Auto-commit
            </button>
            <button
              type="button"
              aria-pressed={manual}
              onClick={() => onManual(true)}
              disabled={working}
              title="Nothing is committed until you say so"
            >
              Manual
            </button>
          </div>
        )}
        {item ? (
          <>
            {safety?.tier === 'production' && <TierTag tier={safety.tier} />}
            {item.connection.engine === 'sqlite' ? (
              <span className="chip" data-color={item.connection.color}>
                <span className="sq" aria-hidden />
                <span className="font-mono">
                  {item.connection.name}
                  {databaseOf(item) && ` · ${databaseOf(item)}`}
                </span>
              </span>
            ) : (
              <button
                type="button"
                className="chip cursor-pointer bg-transparent"
                data-color={item.connection.color}
                aria-label={database ? `Database ${database}` : 'Database'}
                aria-haspopup="menu"
                title="Switch database"
                disabled={working}
                onClick={(event) => {
                  const { left, bottom } = event.currentTarget.getBoundingClientRect();
                  // 290: the width of a menu.
                  listDatabases({ x: Math.max(0, Math.min(left, window.innerWidth - 300)), y: bottom + 4 });
                }}
              >
                <span className="sq" aria-hidden />
                <span className="font-mono">
                  {item.connection.name}
                  {database && ` · ${database}`}
                </span>
                <ChevronDown size={11} aria-hidden />
              </button>
            )}
          </>
        ) : (
          <span className="help">Its connection is gone.</span>
        )}
      </div>
      <SqlEditor
        ref={editor}
        engine={engine}
        fetchJson={fetchJson}
        connection={tab.connection}
        initialText={tab.text}
        onRun={() => runNow()}
        onChange={onChange}
      />
      <ResultPane
        key={runs}
        // Export reads over the explorer's session, which is on the Connection's own database.
        exporting={item && tab.database === undefined ? { fetchJson, connection: tab.connection } : undefined}
        running={!!output.running}
        loading={!!output.loading}
        onMore={loadMore}
        moreFailure={output.moreFailure}
        cancelled={output.cancelled}
        outcomes={output.outcomes}
        statements={output.statements}
        place={output.place}
        failure={output.failure}
        warning={output.warning}
        explained={output.explained}
        messages={messages}
      />
      </div>
      {again.dialogs}
      {/* A modal dialog in a hidden page would show nothing and block everything. */}
      {shown && item && run.questions && (
        <ConnectQuestionDialogs
          questions={run.questions}
          connection={item.connection}
          onAnswer={(more) => send(run.sent!, more)}
          onCancel={giveUp}
          onDismissHostKey={giveUp}
        />
      )}
      {shown && picker?.databases && (
        <RowMenu aria-label="Databases" x={picker.at.x} y={picker.at.y} onClose={() => setPicker(undefined)}>
          {[...(item && !databaseOf(item) ? [undefined] : []), ...picker.databases].map((name) => (
            <button
              key={name ?? ''}
              type="button"
              role="menuitemradio"
              aria-checked={name === database}
              aria-current={name === database}
              autoFocus={name === database}
              className="mi"
              onClick={() => pick(name)}
            >
              {name ?? 'No database'}
            </button>
          ))}
        </RowMenu>
      )}
      {shown && item && picker?.questions && (
        <ConnectQuestionDialogs
          questions={picker.questions}
          connection={item.connection}
          onAnswer={(more) => listDatabases(picker.at, more)}
          onCancel={dropPicker}
          onDismissHostKey={dropPicker}
        />
      )}
      {shown && switching && (
        <Dialog aria-label={`Switch to ${switching.database ?? databaseOf(item!) ?? 'no database'}?`} onClose={() => setSwitching(undefined)}>
          <div className="flex flex-col gap-3">
            <h2 className="h m-0 text-[20px] wrap-anywhere">Switch to {switching.database ?? databaseOf(item!) ?? 'no database'}?</h2>
            <p className="m-0">It has a transaction open. Switching rolls it back: what was not committed is gone.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn" onClick={() => setSwitching(undefined)}>
                Keep database
              </button>
              <button type="button" className="btn btn-primary" onClick={() => switchTo(switching.database)}>
                Roll back and switch
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {shown && run.confirm && (
        <ConfirmWritesDialog
          confirm={run.confirm}
          database={tab.database}
          engine={engine}
          sql={run.sent!.sql}
          onRun={() => send(run.sent!, {}, run.confirm!.approval)}
          onCancel={decline}
        />
      )}
    </div>
  );
}
