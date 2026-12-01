import {
  API_PATHS,
  safetyOf,
  type ConnectAnswers,
  type ConnectQuestions,
  type ConsoleRunRequest,
  type ConsoleRunResult,
  type Engine,
  type RunOutcome,
} from '@agentable/shared';
import { Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import type { ConsoleTab } from '../consoles.ts';
import type { Item } from '../home.ts';
import { ConnectQuestionDialogs } from './ConnectQuestionDialogs.tsx';
import { ResultPane } from './ResultPane.tsx';
import { SaveQuery } from './SaveQuery.tsx';
import { TierTag } from './Safety.tsx';
import { SqlEditor, type SqlEditorHandle } from './SqlEditor.tsx';

interface Props {
  fetchJson: FetchJson;
  tab: ConsoleTab;
  /** Its Connection as it is saved; left out when it is not, or not read yet. */
  item?: Item;
  /** It is the Console on screen. The others stay mounted, so that nothing in them is lost. */
  shown: boolean;
  /** The server said which version the Console is connected to. */
  onConnected: (serverVersion: string) => void;
  /** The opened Projects' paths, where a query may be saved. */
  projects: string[];
  onSaved: () => void;
}

interface Run {
  running?: boolean;
  /** What is being run, to be sent again with an answer. */
  sql?: string;
  outcome?: RunOutcome;
  failure?: string;
  warning?: string;
  questions?: ConnectQuestions;
}

/** Where the database is, as a Console is labelled with it. */
const databaseOf = ({ connection }: Item) =>
  connection.engine === 'sqlite' ? connection.file.split(/[/\\]/).at(-1) : connection.database;

/** One Console: its toolbar, its editor and what the last run answered. */
export function ConsoleView({ fetchJson, tab, item, shown, onConnected, projects, onSaved }: Props) {
  const [run, setRun] = useState<Run>({});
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

  const send = (sql: string, more: ConnectAnswers = {}) => {
    if (busy.current || !item || !sql.trim()) return;
    busy.current = true;
    used.current = true;
    answers.current = { ...answers.current, ...more };
    setRun({ running: true, sql });
    const body: ConsoleRunRequest = { ...tab.connection, ...answers.current, console: tab.id, sql };
    fetchJson(API_PATHS.consoleRun, { method: 'POST', body })
      .then(
        (result) => {
          const { serverVersion, outcome, passwordProblem, ...questions } = result as ConsoleRunResult;
          if (!outcome) {
            setRun(Object.keys(questions).length ? { sql, questions } : {});
            return;
          }
          // Connected: what was given has served, and is not held on to.
          answers.current = {};
          if (serverVersion) onConnected(serverVersion);
          setRun({ outcome, warning: passwordProblem });
        },
        (reason) => {
          answers.current = {};
          setRun({ failure: errorText(reason) });
        },
      )
      .finally(() => (busy.current = false));
  };
  const runNow = () => send(editor.current!.sql());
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
          onClick={runNow}
          disabled={!item || run.running}
          title="Run (⌘↵)"
          aria-label="Run"
        >
          <Play size={11} fill="currentColor" aria-hidden />
          Run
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
      <SqlEditor ref={editor} engine={engine} initialText={tab.text} onRun={runNow} />
      <ResultPane running={!!run.running} outcome={run.outcome} failure={run.failure} warning={run.warning} />
      {/* A modal dialog in a hidden page would show nothing and block everything. */}
      {shown && item && run.questions && (
        <ConnectQuestionDialogs
          questions={run.questions}
          connection={item.connection}
          onAnswer={(more) => send(run.sql!, more)}
          onCancel={giveUp}
          onDismissHostKey={giveUp}
        />
      )}
    </div>
  );
}
