/** "Modify table…" of a table's row: reads the table's structure, then edits it in a dialog. */
import { API_PATHS, type TableStructure } from '@agentable/shared';
import { useEffect, useState } from 'react';
import { errorText, explorerPath, type FetchJson } from '../api.ts';
import type { Live } from '../explorer.ts';
import { Dialog } from './Dialog.tsx';
import { EditColumns } from './EditColumns.tsx';
import type { Row } from './ExplorerTree.tsx';

export function ModifyTable({
  fetchJson,
  row: { item, table },
  live,
  onApplied,
  onClose,
}: {
  fetchJson: FetchJson;
  /** A table's row, or a row of one of its parts. */
  row: Row;
  live: Live;
  /** The statements ran. */
  onApplied: () => void;
  onClose: () => void;
}) {
  const [structure, setStructure] = useState<TableStructure>();
  const [problem, setProblem] = useState<string>();
  const connection = { id: live.id, project: live.project };
  const path = explorerPath(API_PATHS.explorerTable, connection, { schema: table!.schema, table: table!.name });
  useEffect(() => {
    let stale = false;
    fetchJson(path).then(
      (value) => !stale && setStructure(value as TableStructure),
      (reason) => !stale && setProblem(errorText(reason)),
    );
    return () => {
      stale = true;
    };
  }, [fetchJson, path]);
  if (!structure) {
    return (
      <Dialog aria-label={`Edit columns of ${table!.name}`} onClose={onClose}>
        {problem ? (
          <p role="alert" className="banner-danger m-0">
            {problem}
          </p>
        ) : (
          <p className="help m-0">Reading…</p>
        )}
        <div className="flex justify-end pt-3">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </Dialog>
    );
  }
  return (
    <EditColumns
      fetchJson={fetchJson}
      connection={connection}
      engine={item.connection.engine}
      schema={table!.schema}
      table={table!.name}
      structure={structure}
      onApplied={() => {
        onApplied();
        onClose();
      }}
      onClose={onClose}
    />
  );
}
