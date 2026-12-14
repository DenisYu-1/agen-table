/** What the explorer says of its selected object: facts about it, and the statements that make it. */
import { API_PATHS, type DdlObject, type Engine, type ObjectDdl, type TableStructure } from '@agentable/shared';
import { useEffect, useState } from 'react';
import { errorText, explorerPath, type FetchJson } from '../api.ts';
import type { Listing, Live } from '../explorer.ts';
import { EditColumns } from './EditColumns.tsx';

export interface About {
  title: string;
  /** What sort of thing it is. */
  kind: string;
  facts: (readonly [label: string, value: string])[];
  /** A table whose parts are counted among the facts. */
  counted?: { schema: string; table: string };
  /** The Engine of a table's Connection: its columns can be edited where this is given. */
  engine?: Engine;
  /** Whose DDL is shown; `of` names it when it is not the selected object's own. */
  ddl?: { schema: string; object: DdlObject; of?: string };
}

const COUNTED = [
  ['Columns', 'columns'],
  ['Keys', 'keys'],
  ['Foreign keys', 'foreignKeys'],
  ['Indexes', 'indexes'],
  ['Checks', 'checks'],
  ['Triggers', 'triggers'],
] as const;

/** What `path` answers for one session; the server keeps it, so it is asked for each time it is shown. */
function useRead<T>(fetchJson: FetchJson, serial: number | undefined, path: string | undefined): Listing<T> {
  const [read, setRead] = useState<{ serial?: number; listing: Listing<T> }>();
  useEffect(() => {
    if (!path) return;
    let stale = false;
    const put = (listing: Listing<T>) => {
      if (!stale) setRead({ serial, listing });
    };
    fetchJson(path).then(
      (value) => put({ value: value as T }),
      (reason) => put({ error: errorText(reason) }),
    );
    return () => {
      stale = true;
    };
  }, [fetchJson, serial, path]);
  // Of an earlier session, it is out of date.
  return path && read && read.serial === serial ? read.listing : {};
}

/** `live`: the session to read through; without one only the facts are shown. */
export function DetailsPanel({
  fetchJson,
  live,
  about,
  onSchemaChanged,
  edit,
}: {
  fetchJson: FetchJson;
  live?: Live;
  about: About;
  /** The table's structure is to be edited, as soon as it is read. */
  edit?: boolean;
  /** A table's structure was changed here. */
  onSchemaChanged?: () => void;
}) {
  const { title, kind, facts, counted, ddl, engine } = about;
  const [editing, setEditing] = useState(!!edit);
  useEffect(() => {
    if (edit) setEditing(true);
  }, [edit]);
  const ref = live && { id: live.id, project: live.project };
  const structure = useRead<TableStructure>(
    fetchJson,
    live?.serial,
    ref && counted && explorerPath(API_PATHS.explorerTable, ref, counted),
  );
  const made = useRead<ObjectDdl>(
    fetchJson,
    live?.serial,
    ref && ddl && explorerPath(API_PATHS.explorerDdl, ref, { schema: ddl.schema, ...ddl.object }),
  );
  const found = structure.value;
  const all = [...facts, ...(found ? COUNTED.map(([label, part]) => [label, String(found[part].length)] as const) : [])];
  const problem = structure.error ?? made.error;
  return (
    <section aria-label="Details" className="details">
      <div className="flex items-baseline gap-1.5">
        <h2 className="h m-0 min-w-0 flex-1 truncate text-[16px]">{title}</h2>
        <span className="cap">{kind}</span>
        {engine && counted && structure.value && (
          <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      {editing && engine && counted && ref && structure.value && (
        <EditColumns
          fetchJson={fetchJson}
          connection={ref}
          engine={engine}
          schema={counted.schema}
          table={counted.table}
          structure={structure.value}
          onApplied={() => {
            setEditing(false);
            onSchemaChanged?.();
          }}
          onClose={() => setEditing(false)}
        />
      )}
      {all.length > 0 && (
        <dl className="facts">
          {all.map(([label, value]) => (
            <div key={label} className="contents">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {problem && (
        <p role="alert" className="banner-danger m-0">
          {problem}
        </p>
      )}
      {ddl && live && !made.error && (
        <>
          <span className="cap">{ddl.of === undefined ? 'DDL' : `DDL of ${ddl.of}`}</span>
          {made.value ? (
            // Reached by the keyboard, to be scrolled.
            <pre className="code" role="region" aria-label="DDL" tabIndex={0}>
              {made.value.ddl}
            </pre>
          ) : (
            <p className="help m-0">Reading…</p>
          )}
        </>
      )}
    </section>
  );
}
