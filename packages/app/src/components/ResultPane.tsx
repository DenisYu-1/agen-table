import type { RunOutcome, Value } from '@agentable/shared';

/** A value longer than this is cut on screen: a cell shows one line of it anyway. */
const SHOWN = 1000;

const counted = (rows: number) => `${rows.toLocaleString('en-US')} ${rows === 1 ? 'row' : 'rows'}`;

/** How a run went, in a few words. */
function summary(outcome: RunOutcome): string {
  const said =
    'error' in outcome
      ? 'Failed'
      : 'rows' in outcome
        ? counted(outcome.rows.length)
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

interface Props {
  running: boolean;
  outcome?: RunOutcome;
  /** Why nothing was run: it could not connect, or the server did not answer. */
  failure?: string;
  warning?: string;
}

/** The lower part of a Console: what the last run answered. */
export function ResultPane({ running, outcome, failure, warning }: Props) {
  const error = failure ?? (outcome && 'error' in outcome ? outcome.error : undefined);
  return (
    <section aria-label="Output" className="flex h-[46%] min-h-[120px] flex-none flex-col border-t border-divider">
      <div className="flex h-8 flex-none items-center gap-2 border-b border-divider px-2">
        <div role="tablist" aria-label="Console output" className="flex">
          <button type="button" role="tab" aria-selected className="rtab">
            Result
          </button>
        </div>
        <span className="flex-1" />
        <span role="status" aria-label="Run status" className="help">
          {running ? 'Running…' : outcome ? summary(outcome) : '⌘↵ runs the selection, or the whole text'}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {warning && <p className="banner-warn m-2">{warning}</p>}
        {error !== undefined && (
          <p role="alert" className="banner-danger m-2 whitespace-pre-wrap font-mono">
            {error}
          </p>
        )}
        {error === undefined && outcome && 'rows' in outcome && (
          <table className="dg" aria-label="Result">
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
              {outcome.rows.map((row, number) => (
                <tr key={number}>
                  <td className="rn">{number + 1}</td>
                  {row.map((value, at) => (
                    <td key={at} className={outcome.columns[at]!.numeric ? 'num' : undefined}>
                      <Cell value={value} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
