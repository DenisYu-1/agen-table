import type { PlanNode, ResultColumn, RunOutcome, Value } from '@agentable/shared';
import { memo, useState } from 'react';
import { PlanTree } from './PlanTree.tsx';

/** A value longer than this is cut on screen: a cell shows one line of it anyway. */
const SHOWN = 1000;

const counted = (rows: number) => `${rows.toLocaleString('en-US')} ${rows === 1 ? 'row' : 'rows'}`;

/** How a statement went, in a few words. */
export function summary(outcome: RunOutcome): string {
  const said =
    'error' in outcome
      ? 'Failed'
      : 'rows' in outcome
        ? `${counted(outcome.rows.length)}${outcome.more ? ', more unread' : ''}`
        : outcome.affected === undefined
          ? 'Done'
          : `${counted(outcome.affected)} affected`;
  return `${said} · ${outcome.ms} ms`;
}

function Cell({ value }: { value: Value }) {
  if (value === null) return <span className="null">NULL</span>;
  const text = typeof value === 'string' ? value : `0x${value.hex}`;
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

/** A row of a result. Memoized: the rows already shown are not drawn again as more arrive. */
const Row = memo(function Row({ row, number, columns }: { row: Value[]; number: number; columns: ResultColumn[] }) {
  return (
    <tr>
      <td className="rn">{number}</td>
      {row.map((value, at) => (
        <td key={at} className={columns[at]!.numeric ? 'num' : undefined}>
          <Cell value={value} />
        </td>
      ))}
    </tr>
  );
});

/** One line of what ran. */
export interface Message {
  text: string;
  failed?: boolean;
}

interface Props {
  running: boolean;
  /** More rows of the last result are on their way. */
  loading: boolean;
  /** Reads the next rows of the last statement's result. */
  onMore: () => void;
  /** Why no more rows of it could be read. */
  moreFailure?: string;
  /** The run was cancelled. */
  cancelled?: boolean;
  /** Of the last run, one for each statement that was run. */
  outcomes?: RunOutcome[];
  /** The statement of each outcome. */
  statements?: string[];
  /** Where in the editor the failed statement went wrong. */
  place?: string;
  /** Why nothing was run: it could not connect, or the server did not answer. */
  failure?: string;
  warning?: string;
  /** What was last sent was to be explained, not run; the plan is there once it is answered. */
  explained?: { plan?: PlanNode[]; ms?: number };
  /** What ran in this Console so far, oldest first. */
  messages: Message[];
}

/** The one to show first: the failed one, else the last that answered rows, else the last. */
function firstShown(outcomes: RunOutcome[]): number {
  const failed = outcomes.findIndex((outcome) => 'error' in outcome);
  if (failed >= 0) return failed;
  const rows = outcomes.findLastIndex((outcome) => 'rows' in outcome);
  return rows >= 0 ? rows : outcomes.length - 1;
}

const TABS = ['Result', 'Plan', 'Messages'] as const;

/** The lower part of a Console: what the last run answered, and what has run. */
export function ResultPane(props: Props) {
  const { running, loading, onMore, moreFailure, cancelled } = props;
  const { outcomes, statements, place, failure, warning, explained, messages } = props;
  // Each time something is sent, this starts afresh.
  const [tab, setTab] = useState<(typeof TABS)[number]>(explained ? 'Plan' : 'Result');
  const [picked, setPicked] = useState<number>();
  const shown = picked ?? firstShown(outcomes ?? []);
  const outcome = outcomes?.[shown];
  const last = shown === (outcomes?.length ?? 0) - 1;
  const error =
    failure ?? (outcome && 'error' in outcome ? [place, outcome.error].filter(Boolean).join(': ') : undefined);
  const status = () => {
    if (running) return explained ? 'Explaining…' : 'Running…';
    if (loading) return 'Loading…';
    // What was stopped, or what the rest was left after.
    if (cancelled && (!outcome || last)) return outcome ? `Cancelled · ${outcome.ms} ms` : 'Cancelled';
    if (outcome) return summary(outcome);
    if (explained?.plan) return `Plan · ${explained.ms} ms`;
    if (explained && failure !== undefined) return 'Failed';
    return '⌘↵ runs the statement under the cursor';
  };
  return (
    <section aria-label="Output" className="flex h-[46%] min-h-[120px] flex-none flex-col border-t border-divider">
      <div className="flex h-8 flex-none items-center gap-2 border-b border-divider px-2">
        <div role="tablist" aria-label="Console output" className="flex">
          {TABS.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              className="rtab"
              onClick={() => setTab(name)}
            >
              {name}
            </button>
          ))}
        </div>
        {tab === 'Result' && outcomes && outcomes.length > 1 && (
          <div role="group" aria-label="Statements" className="seg results min-w-0 overflow-x-auto">
            {outcomes.map((one, at) => (
              <button
                key={at}
                type="button"
                aria-pressed={at === shown}
                aria-label={`Statement ${at + 1}${'error' in one ? ', failed' : ''}`}
                title={statements?.[at]}
                data-failed={'error' in one || undefined}
                onClick={() => setPicked(at)}
              >
                {at + 1}
              </button>
            ))}
          </div>
        )}
        <span className="flex-1" />
        <span role="status" aria-label="Run status" className="help whitespace-nowrap">
          {status()}
        </span>
      </div>
      {tab === 'Messages' && (
        <div role="log" aria-label="Messages" className="min-h-0 flex-1 overflow-auto p-2 font-mono text-xs">
          {messages.length === 0 && <p className="help m-0">Nothing has run yet.</p>}
          {messages.map(({ text, failed }, at) => (
            <p key={at} className={`m-0 whitespace-pre-wrap${failed ? ' failed' : ''}`}>
              {text}
            </p>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto" hidden={tab === 'Messages'}>
        {warning && <p className="banner-warn m-2">{warning}</p>}
        {error !== undefined && (
          <p role="alert" className="banner-danger m-2 whitespace-pre-wrap font-mono">
            {error}
          </p>
        )}
        {tab === 'Plan' &&
          (explained?.plan ? (
            <PlanTree plan={explained.plan} />
          ) : (
            !explained && <p className="help m-2">Explain shows the plan of the statement under the cursor.</p>
          ))}
        {tab === 'Result' && error === undefined && outcome && 'rows' in outcome && (
          <table key={shown} className="dg" aria-label="Result">
            <thead>
              <tr>
                <th className="rn" aria-label="Row" />
                {outcome.columns.map(({ name, numeric }, at) => (
                  // Two columns may have one name.
                  <th key={at} className={numeric ? 'num' : undefined}>
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {outcome.rows.map((row, at) => (
                <Row key={at} row={row} number={at + 1} columns={outcome.columns} />
              ))}
            </tbody>
          </table>
        )}
        {tab === 'Result' && error === undefined && outcome && 'rows' in outcome && outcome.more && (
          <div className="flex items-center gap-2 p-2">
            {!last ? (
              <span className="help">More rows are unread. Run this statement alone to read the rest.</span>
            ) : moreFailure === undefined ? (
              <button type="button" className="btn btn-sm" onClick={onMore} disabled={loading}>
                Load more rows
              </button>
            ) : (
              <span role="alert" className="banner-warn">
                {moreFailure}
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
