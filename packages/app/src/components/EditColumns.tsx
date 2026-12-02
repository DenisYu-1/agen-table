/** Table details' Edit form: change a table's columns, see the SQL it would take, and apply it. */
import {
  API_PATHS,
  type ConnectionRef,
  type Engine,
  type SchemaApplyRequest,
  type SchemaApplyResult,
  type TableStructure,
} from '@agentable/shared';
import { changesOf, rowChanges, rowsOf, type ColumnDraft, type ColumnRow } from '@agentable/shared/schemaChanges';
import { rebuilds } from '@agentable/shared/sqliteRebuild';
import { editableIndexes, indexChangesOf, indexRowsOf, schemaSql, type IndexRow } from '@agentable/shared/indexChanges';
import type { SchemaChange } from '@agentable/shared/schemaDown';
import { impactOf, losesData } from '@agentable/shared/schemaImpact';
import { useId, useMemo, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { ConfirmWritesDialog } from './ConfirmWritesDialog.tsx';
import { CreateSqlFile } from './CreateSqlFile.tsx';
import { Dialog } from './Dialog.tsx';
import { EditIndexes, indexMarkOf } from './EditIndexes.tsx';
import { DataLossDialog, ImpactList } from './SchemaImpact.tsx';

/** What a row is marked as, if it is pending. */
export function markOf(row: ColumnRow): 'added' | 'removed' | 'changed' | undefined {
  if (!row.original) return row.removed ? undefined : 'added';
  if (row.removed) return 'removed';
  return rowChanges(row).length ? 'changed' : undefined;
}

export function EditColumns({
  fetchJson,
  connection,
  engine,
  schema,
  table,
  structure,
  onApplied,
  onClose,
}: {
  fetchJson: FetchJson;
  connection: ConnectionRef;
  engine: Engine;
  schema: string;
  table: string;
  structure: TableStructure;
  /** The statements ran: the table's structure is no longer what was read. */
  onApplied: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const [rows, setRows] = useState<ColumnRow[]>(() => rowsOf(structure.columns));
  // An added row that is removed is simply gone.
  const shown = rows.filter((row) => row.original || !row.removed);
  const [indexRows, setIndexRows] = useState<IndexRow[]>(() => indexRowsOf(editableIndexes(engine, structure)));
  const columnChanges = useMemo(() => changesOf(rows), [rows]);
  const statements = useMemo(
    () => schemaSql(engine, { schema, table }, columnChanges, indexChangesOf(indexRows), structure),
    [engine, schema, table, columnChanges, indexRows, structure],
  );
  const rebuild = rebuilds(engine, columnChanges, structure);

  // The change as data, for the formats that undo it.
  const change = useMemo<SchemaChange>(
    () => ({
      engine,
      schema,
      table,
      columns: changesOf(rows),
      indexes: indexChangesOf(indexRows),
      before: {
        columns: rows.flatMap(({ original }) => (original ? [original] : [])),
        indexes: indexRows.flatMap(({ original }) => (original ? [original] : [])),
      },
    }),
    [engine, schema, table, rows, indexRows],
  );

  const impacts = useMemo(
    () => impactOf(engine, columnChanges, indexChangesOf(indexRows), structure),
    [engine, columnChanges, indexRows, structure],
  );
  const [askLoss, setAskLoss] = useState(false);
  const [applying, setApplying] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [confirm, setConfirm] = useState<SchemaApplyResult['confirm']>();
  const sql = statements.join('\n');

  /** Runs the statements; where Confirm writes asks, `confirmed` is the approval of the user's yes. */
  const apply = (confirmed?: string) => {
    setApplying(true);
    setProblem(undefined);
    const body: SchemaApplyRequest = { ...connection, schema, table, statements, ...(confirmed && { confirmed }),
      ...(losesData(impacts) && { losesData: true as const, confirmedLoss: true as const }),
    };
    (fetchJson(API_PATHS.schemaApply, { method: 'POST', body }) as Promise<SchemaApplyResult>).then(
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

  const update = (row: ColumnRow, change: Partial<ColumnRow>) =>
    setRows((all) => all.map((one) => (one === row ? { ...one, ...change } : one)));
  const edit = (row: ColumnRow, draft: Partial<ColumnDraft>) => update(row, { draft: { ...row.draft, ...draft } });
  const discard = (row: ColumnRow) =>
    setRows((all) => {
      const { original } = row;
      return original
        ? all.map((one) => (one === row ? { original, draft: original } : one))
        : all.filter((one) => one !== row);
    });
  const pending = shown.filter(markOf).length + indexRows.filter(indexMarkOf).length;

  return (
    <>
      <Dialog wide aria-labelledby={`${id}-title`} onClose={onClose}>
        <div className="flex flex-col gap-3 wrap-anywhere">
          <h2 id={`${id}-title`} className="h m-0 text-[20px]">
            Edit columns of {table}
          </h2>
          <div className="flex max-h-[40vh] flex-col gap-1.5 overflow-auto" role="list" aria-label="Columns">
            {shown.map((row, index) => {
              const mark = markOf(row);
              const gone = mark === 'removed';
              const label = row.original?.name ?? (row.draft.name || `new column ${index + 1}`);
              return (
                <div
                  key={row.original?.name ?? `new-${rows.indexOf(row)}`}
                  role="listitem"
                  aria-label={label}
                  data-mark={mark}
                  className="flex items-center gap-1.5"
                >
                  <input
                    className="input mono"
                    aria-label={`Name of ${label}`}
                    value={row.draft.name}
                    disabled={gone}
                    onChange={(event) => edit(row, { name: event.target.value })}
                  />
                  <input
                    className="input mono"
                    aria-label={`Type of ${label}`}
                    value={row.draft.type}
                    disabled={gone}
                    onChange={(event) => edit(row, { type: event.target.value })}
                  />
                  <label className="lbl flex items-center gap-1 whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={row.draft.nullable}
                      disabled={gone}
                      onChange={(event) => edit(row, { nullable: event.target.checked })}
                    />
                    Null
                  </label>
                  <input
                    className="input mono"
                    aria-label={`Default of ${label}`}
                    placeholder="No default"
                    value={row.draft.default ?? ''}
                    disabled={gone}
                    onChange={(event) => edit(row, { default: event.target.value })}
                  />
                  <span className="cap w-[60px] flex-none">{mark ?? ''}</span>
                  {mark ? (
                    <button type="button" className="btn btn-sm" aria-label={`Discard ${label}`} onClick={() => discard(row)}>
                      Discard
                    </button>
                  ) : (
                    <button type="button" className="btn btn-sm" aria-label={`Remove ${label}`} onClick={() => update(row, { removed: true })}>
                      Remove
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setRows((all) => [...all, { draft: { name: '', type: '', nullable: true } }])}
            >
              Add column
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!pending}
              onClick={() => {
                setRows(rowsOf(structure.columns));
                setIndexRows(indexRowsOf(editableIndexes(engine, structure)));
              }}
            >
              Discard all
            </button>
          </div>
          <EditIndexes rows={indexRows} onChange={setIndexRows} />
          <span className="cap">SQL</span>
          {rebuild && (
            <p role="note" className="help m-0">
              Table rebuild: SQLite cannot make these changes with ALTER. The table is made again with the new columns,
              its rows are copied, and the old one is dropped, all in one transaction. Triggers on the table are lost.
            </p>
          )}
          <pre aria-label="SQL" className="m-0 max-h-[30vh] overflow-auto rounded-md border border-divider p-2 font-mono text-[12px] whitespace-pre-wrap">
            {statements.length ? sql : '-- No changes'}
          </pre>
          <ImpactList impacts={impacts} />
          <CreateSqlFile fetchJson={fetchJson} project={connection.project} connectionId={connection.id} table={table} statements={statements} change={change} />
          {problem !== undefined && (
            <p role="alert" className="banner-danger m-0 whitespace-pre-wrap">
              {problem} Your changes are kept.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            <button type="button" className="btn btn-primary" disabled={!statements.length || applying}
              onClick={() => (losesData(impacts) ? setAskLoss(true) : apply())}
            >
              Apply
            </button>
          </div>
        </div>
      </Dialog>
      {askLoss && (
        <DataLossDialog
          impacts={impacts}
          onCancel={() => setAskLoss(false)}
          onApply={() => {
            setAskLoss(false);
            apply();
          }}
        />
      )}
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
