import type { Engine, WritesToConfirm } from '@agentable/shared';
import { useId } from 'react';
import { Dialog } from './Dialog.tsx';
import { TierTag } from './Safety.tsx';

interface Props {
  confirm: WritesToConfirm;
  engine: Engine;
  /** The database picked for the Console, if not the Connection's own. */
  database?: string;
  /** The SQL that was sent: the statements are places in it. */
  sql: string;
  onRun: () => void;
  onCancel: () => void;
}

/** Of each statement no more than this is shown; all of the statements are. */
const LENGTH = 2000;

const estimate = (engine: Engine, rows: string) => {
  const counted = `${rows} ${rows === '1' ? 'row' : 'rows'}`;
  // MySQL and MariaDB say what is looked at, not what the condition leaves of it.
  return engine === 'postgresql' ? `Estimated: ${counted} written` : `Estimated: ${counted} looked at`;
};

/** What is about to be written, and where, for the user to agree to. */
export function ConfirmWritesDialog({ confirm, engine, database, sql, onRun, onCancel }: Props) {
  const id = useId();
  const { connection, tier, statements } = confirm;
  const noWhere = statements.some((statement) => statement.noWhere);
  const count = statements.filter((statement) => statement.noWhere).length;
  return (
    <Dialog wide aria-labelledby={`${id}-title`} onClose={onCancel}>
      <div className="flex flex-col gap-3 wrap-anywhere">
        <h2 id={`${id}-title`} className="h m-0 text-[20px]">
          {noWhere ? 'Run without WHERE?' : statements.length === 1 ? 'Run this write?' : 'Run these writes?'}
        </h2>
        <p className="m-0 flex flex-wrap items-center gap-2">
          On <strong>{connection}</strong>
          {database && <span className="font-mono">· {database}</span>}
          <TierTag tier={tier} />
        </p>
        {noWhere && (
          <p className="banner-danger m-0">
            {count === 1 ? '1 statement is' : `${count} statements are`} an UPDATE or DELETE without WHERE, which
            changes every row it reaches.
          </p>
        )}
        {statements.length > 1 && <p className="help m-0">{statements.length} statements, all listed below.</p>}
        <ul aria-label="Statements" className="m-0 flex max-h-[40vh] list-none flex-col gap-2 overflow-auto p-0">
          {statements.map(({ from, to, noWhere, rows }) => (
            <li key={from} className="flex flex-col gap-1 rounded-md border border-divider p-2">
              <pre className="m-0 font-mono text-[12px] whitespace-pre-wrap">
                {to - from > LENGTH ? `${sql.slice(from, from + LENGTH)}…` : sql.slice(from, to)}
              </pre>
              {(noWhere || rows !== undefined) && (
                <span className="flex flex-wrap items-center gap-2">
                  {noWhere && <span className="tag warn">No WHERE</span>}
                  {rows !== undefined && <span className="help">{estimate(engine, rows)}</span>}
                </span>
              )}
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          {/* First, so it has the focus on opening: Enter alone runs nothing. */}
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={`btn ${noWhere ? 'btn-danger' : 'btn-primary'}`} onClick={onRun}>
            {noWhere ? 'Run anyway' : 'Run'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
