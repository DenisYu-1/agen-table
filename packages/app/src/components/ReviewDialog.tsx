import {
  API_PATHS,
  type ConnectionRef,
  type Engine,
  type GridChangesRequest,
  type GridChangesResult,
  type RowChange,
} from '@agentable/shared';
import { useEffect, useId, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { ConfirmWritesDialog } from './ConfirmWritesDialog.tsx';
import { Dialog } from './Dialog.tsx';

interface Props {
  fetchJson: FetchJson;
  connection: ConnectionRef;
  engine: Engine;
  schema: string;
  table: string;
  changes: RowChange[];
  /** They were applied and committed. */
  onApplied: () => void;
  onClose: () => void;
}

/** The exact SQL of the pending changes, to read before anything runs; Apply runs it in one transaction. */
export function ReviewDialog({ fetchJson, connection, engine, schema, table, changes, onApplied, onClose }: Props) {
  const id = useId();
  const [statements, setStatements] = useState<string[]>();
  const [problem, setProblem] = useState<string>();
  const [applying, setApplying] = useState(false);
  const [confirm, setConfirm] = useState<GridChangesResult['confirm']>();

  const send = (body: Partial<GridChangesRequest>): Promise<GridChangesResult> =>
    fetchJson(API_PATHS.gridChanges, { method: 'POST', body: { ...connection, schema, table, changes, ...body } }) as Promise<GridChangesResult>;

  useEffect(() => {
    let current = true;
    send({}).then(
      (result) => {
        if (!current) return;
        setStatements(result.statements);
        if (result.failure) setProblem(result.failure.message);
      },
      (failure) => current && setProblem(errorText(failure)),
    );
    return () => {
      current = false;
    };
    // The changes are what the dialog was opened with.
  }, []);

  const apply = (confirmed?: string) => {
    setApplying(true);
    setProblem(undefined);
    send({ apply: true, ...(confirmed && { confirmed }) }).then(
      (result) => {
        setApplying(false);
        if (result.applied) return onApplied();
        if (result.confirm) return setConfirm(result.confirm);
        setProblem(result.failure?.message ?? 'Nothing was applied');
      },
      (failure) => {
        setApplying(false);
        setProblem(errorText(failure));
      },
    );
  };

  const sql = (statements ?? []).join('\n');
  return (
    <>
      <Dialog wide aria-labelledby={`${id}-title`} onClose={onClose}>
        <div className="flex flex-col gap-3 wrap-anywhere">
          <h2 id={`${id}-title`} className="h m-0 text-[20px]">
            Review changes to {table}
          </h2>
          <p className="help m-0">
            {changes.length === 1 ? '1 statement' : `${changes.length} statements`}, applied in one transaction: all or none.
          </p>
          <pre aria-label="SQL to apply" className="m-0 max-h-[40vh] overflow-auto rounded-md border border-divider p-2 font-mono text-[12px] whitespace-pre-wrap">
            {statements ? sql : 'Loading…'}
          </pre>
          {problem !== undefined && (
            <p role="alert" className="banner-danger m-0 whitespace-pre-wrap">
              {problem}
              {statements && ' Nothing was applied, and your changes are kept.'}
            </p>
          )}
          <div className="flex justify-end gap-2">
            {/* First, so it has the focus on opening: Enter alone runs nothing. */}
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={!statements || applying} onClick={() => apply()}>
              Apply
            </button>
          </div>
        </div>
      </Dialog>
      {confirm && (
        <ConfirmWritesDialog
          confirm={confirm}
          engine={engine}
          sql={sql}
          onCancel={() => setConfirm(undefined)}
          onRun={() => {
            setConfirm(undefined);
            apply(confirm.approval);
          }}
        />
      )}
    </>
  );
}
