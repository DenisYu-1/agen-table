import {
  API_PATHS,
  safetyOf,
  type ConnectAnswers,
  type ConnectQuestions,
  type ConsoleMoreResult,
  type ConsoleExplainResult,
  type ConsoleRunRequest,
  type ConsoleRunResult,
  type Engine,
  type RunOutcome,
} from '@agentable/shared';
import { Play, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import type { ConsoleTab } from '../consoles.ts';
import type { Item } from '../home.ts';
import { ConnectQuestionDialogs } from './ConnectQuestionDialogs.tsx';
import { ResultPane, summary, type Message } from './ResultPane.tsx';
import { SaveQuery } from './SaveQuery.tsx';
import { TierTag } from './Safety.tsx';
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
  explained?: { plan?: ConsoleExplainResult['plan']; ms?: number };
}

/** The messages list holds no more than this, the oldest going first. */
const MESSAGES = 500;
/** Of a statement, no more than this is listed. */
const LISTED = 2000;

function lineAndColumn(text: string, position: number) {
  const lines = text.slice(0, position).split('\n');
  return `Line ${lines.length}, column ${lines.at(-1)!.length + 1}`;
}

/** Where the database is, as a Console is labelled with it. */
const databaseOf = ({ connection }: Item) =>
  connection.engine === 'sqlite' ? connection.file.split(/[/\\]/).at(-1) : connection.database;

/** One Console: its toolbar, its editor and what the last run answered. */
export function ConsoleView({ fetchJson, tab, item, shown, onChange, onConnected, projects, onSaved }: Props) {
  const [run, setRun] = useState<Run>({});
  /** How often something was sent: the output starts afresh each time. */
  const [runs, setRuns] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const editor = useRef<SqlEditorHandle>(null);
  /** What the user gave for connecting so far, sent again with the next answer. */
  const answers = useRef<ConnectAnswers>({});
  /** The server may have a session of this Console. */
  const used = useRef(false);
  const busy = useRef(false);
  // The dialect stays as it was if the Connection goes.
  const [engine, setEngine] = useState<Engine>(item?.connection.engine ?? 'sqlite');
  if (item && item.connection.engine !== engine) setEngine(item.connection.engine);

  // The session goes with the Console.
  useEffect(
    () => () => {
      if (!used.current) return;
      const path = `${API_PATHS.consoles}?${new URLSearchParams({ console: tab.id })}`;
      // Nobody is left to tell.
      fetchJson(path, { method: 'DELETE' }).catch(() => {});
    },
    [fetchJson, tab.id],
  );

  /** What a run did, to be shown; it is listed on the way. */
  const ran = (sent: Sent, outcomes: RunOutcome[], notRun = 0, cancelled = false): Run => {
    const time = new Date().toLocaleTimeString('en-GB');
    const where = item && (databaseOf(item) || item.connection.name);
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
    const { serverVersion, plan, failure, ms, passwordProblem, ...questions } = result;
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

  const send = (sent: Sent, more: ConnectAnswers = {}) => {
    if (busy.current || !item) return;
    busy.current = true;
    used.current = true;
    answers.current = { ...answers.current, ...more };
    const explained = sent.explain && {};
    setRun({ running: true, sent, explained });
    setRuns((before) => before + 1);
    const { sql, delimiter } = sent;
    const body: ConsoleRunRequest = { ...tab.connection, ...answers.current, console: tab.id, sql, delimiter };
    fetchJson(sent.explain ? API_PATHS.consoleExplain : API_PATHS.consoleRun, { method: 'POST', body })
      .then(
        (result) => {
          if (sent.explain) return setRun(planned(sent, result as ConsoleExplainResult));
          const { serverVersion, outcomes, notRun, cancelled, passwordProblem, ...questions } =
            result as ConsoleRunResult;
          if (!outcomes) {
            setRun(Object.keys(questions).length ? { sent, questions } : {});
            return;
          }
          // Connected: what was given has served, and is not held on to.
          answers.current = {};
          if (serverVersion) onConnected(serverVersion);
          setRun({ ...ran(sent, outcomes, notRun, cancelled), warning: passwordProblem });
        },
        (reason) => {
          answers.current = {};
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
          const { rows, more } = result as ConsoleMoreResult;
          setRun((before) => {
            const outcomes = before.outcomes!.map((outcome, at) =>
              at === before.outcomes!.length - 1 && 'rows' in outcome
                ? { ...outcome, rows: outcome.rows.concat(rows), more }
                : outcome,
            );
            return { ...before, loading: false, outcomes };
          });
        },
        (reason) => setRun((before) => ({ ...before, loading: false, moreFailure: errorText(reason) })),
      )
      .finally(() => (busy.current = false));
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
  const safety = item && safetyOf(item.connection);

  return (
    <div className={shown ? 'flex min-h-0 flex-1 flex-col' : undefined} hidden={!shown}>
      <div
        role="toolbar"
        aria-label="Console"
        className="flex h-9 flex-none items-center gap-2 border-b border-divider px-2"
      >
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => runNow()}
          disabled={!item || run.running || run.loading}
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
          disabled={!item || run.running || run.loading}
          title="Show the plan of the statement, without running it"
        >
          Explain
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
        {item ? (
          <>
            {safety?.tier === 'production' && <TierTag tier={safety.tier} />}
            <span className="chip" data-color={item.connection.color}>
              <span className="sq" aria-hidden />
              <span className="font-mono">
                {item.connection.name}
                {databaseOf(item) && ` · ${databaseOf(item)}`}
              </span>
            </span>
          </>
        ) : (
          <span className="help">Its connection is gone.</span>
        )}
      </div>
      <SqlEditor ref={editor} engine={engine} initialText={tab.text} onRun={() => runNow()} onChange={onChange} />
      <ResultPane
        key={runs}
        running={!!run.running}
        loading={!!run.loading}
        onMore={loadMore}
        moreFailure={run.moreFailure}
        cancelled={run.cancelled}
        outcomes={run.outcomes}
        statements={run.statements}
        place={run.place}
        failure={run.failure}
        warning={run.warning}
        explained={run.explained}
        messages={messages}
      />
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
    </div>
  );
}
