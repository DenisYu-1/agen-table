/** The indexes part of Table details' Edit form. It holds no state: the form owns the rows and the SQL preview. */
import { useState } from 'react';
import { indexRowChanges, type IndexDraft, type IndexRow } from '@agentable/shared/indexChanges';

/** What an index row is marked as, if it is pending. */
export function indexMarkOf(row: IndexRow): 'added' | 'removed' | 'changed' | undefined {
  if (!row.original) return row.removed ? undefined : 'added';
  if (row.removed) return 'removed';
  const [first] = indexRowChanges(row);
  return first ? 'changed' : undefined;
}

/** Column names as a person types them: comma separated. */
export const columnsText = (columns: readonly string[]) => columns.join(', ');
export const columnsOf = (text: string) =>
  text
    .split(',')
    .map((column) => column.trim())
    .filter(Boolean);

/** Keeps what is typed (a trailing comma) while the columns it says are the draft's; otherwise shows the draft's. */
function ColumnsInput({
  label,
  columns,
  disabled,
  onChange,
}: {
  label: string;
  columns: string[];
  disabled: boolean;
  onChange: (columns: string[]) => void;
}) {
  const [typed, setTyped] = useState(columnsText(columns));
  const same = columnsOf(typed).join('\0') === columns.join('\0');
  return (
    <input
      className="input mono"
      aria-label={label}
      placeholder="Columns, comma separated"
      value={same ? typed : columnsText(columns)}
      disabled={disabled}
      onChange={(event) => {
        setTyped(event.target.value);
        onChange(columnsOf(event.target.value));
      }}
    />
  );
}

export function EditIndexes({ rows, onChange }: { rows: IndexRow[]; onChange: (rows: IndexRow[]) => void }) {
  // An added row that is removed is simply gone.
  const shown = rows.filter((row) => row.original || !row.removed);
  const update = (row: IndexRow, change: Partial<IndexRow>) =>
    onChange(rows.map((one) => (one === row ? { ...one, ...change } : one)));
  const edit = (row: IndexRow, draft: Partial<IndexDraft>) => update(row, { draft: { ...row.draft, ...draft } });
  const discard = (row: IndexRow) => {
    const { original } = row;
    onChange(original ? rows.map((one) => (one === row ? { original, draft: original } : one)) : rows.filter((one) => one !== row));
  };

  return (
    <>
      <span className="cap">Indexes</span>
      <div className="flex max-h-[25vh] flex-col gap-1.5 overflow-auto" role="list" aria-label="Indexes">
        {shown.map((row) => {
          const mark = indexMarkOf(row);
          const gone = mark === 'removed';
          const label = row.original?.name ?? (row.draft.name || `new index ${rows.indexOf(row) + 1}`);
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
                aria-label={`Name of index ${label}`}
                value={row.draft.name}
                disabled={gone}
                onChange={(event) => edit(row, { name: event.target.value })}
              />
              <ColumnsInput
                label={`Columns of index ${label}`}
                columns={row.draft.columns}
                disabled={gone}
                onChange={(columns) => edit(row, { columns })}
              />
              <label className="lbl flex items-center gap-1 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={row.draft.unique}
                  disabled={gone}
                  onChange={(event) => edit(row, { unique: event.target.checked })}
                />
                Unique
              </label>
              <span className="cap w-[60px] flex-none">{mark ?? ''}</span>
              {mark ? (
                <button type="button" className="btn btn-sm" aria-label={`Discard index ${label}`} onClick={() => discard(row)}>
                  Discard
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`Remove index ${label}`}
                  onClick={() => update(row, { removed: true })}
                >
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
          onClick={() => onChange([...rows, { draft: { name: '', columns: [], unique: false } }])}
        >
          Add index
        </button>
      </div>
    </>
  );
}
