import {
  API_PATHS,
  type ConnectionRef,
  type GridEditable,
  type GridPage,
  type GridRequest,
  type GridTotal,
  type TableStructure,
  type Value,
} from '@agentable/shared';
import { quoteName } from '@agentable/shared/sql';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { errorText, explorerPath, type FetchJson } from '../api.ts';
import type { Item } from '../home.ts';
import { addToFilter, cellCondition, constraintsOf, followedQuery, followWhere, uuidFilter } from '../gridModel.ts';
import { isNotConnected } from '../reconnect.ts';
import { pruneHidden } from '../gridColumns.ts';
import { NotConnected, useReconnect } from './useReconnect.tsx';
import {
  isBinaryType,
  isUuidType,
  pendingCount,
  pendingFromJson,
  pendingToJson,
  pickerOf,
  type PendingJson,
} from '../gridEdits.ts';
import { ColumnsDialog } from './ColumnsDialog.tsx';
import { columnKeys, DataGrid, placesOf, type ColumnWidths, type GridColumn } from './DataGrid.tsx';
import { GridEditBar } from './GridEditBar.tsx';
import { CompletionInput } from './CompletionInput.tsx';
import { ReviewDialog } from './ReviewDialog.tsx';
import { useGridEditing } from './useGridEditing.ts';
import { ExportButton } from './ExportButton.tsx';
import { DiscardDialog } from './DiscardDialog.tsx';
import { Bot, RefreshCw } from 'lucide-react';

/** One table that is open in a tab. */
export interface TableTabRef {
  /** Tells it from the other tabs. */
  id: string;
  connection: ConnectionRef;
  schema: string;
  table: string;
  /**
   * What the rows are narrowed by: where a foreign key was followed to. A new value while the tab is mounted
   * replaces the filter; Pending changes stay.
   */
  where?: string;
}

/** How many rows are read at a time, unless the Connection says. */
const ROWS_PER_PAGE = 200;

/** What narrows and orders the rows. */
interface Query {
  where: string;
  orderBy: string;
}

const NONE: Query = { where: '', orderBy: '' };

/** How many rows there are, in words that say how sure that is. */
function totalText(total: GridTotal | undefined, rowCount: number): string {
  const rows = (count: number) => `${count.toLocaleString('en-US')} ${count === 1 ? 'row' : 'rows'}`;
  if (!total) return rowCount ? `${rows(rowCount)} so far` : '';
  if (total.kind === 'exact') return rows(total.count);
  if (total.kind === 'estimate') return `about ${rows(total.count)} (estimate)`;
  return `more than ${rows(total.count)}`;
}

interface Props {
  fetchJson: FetchJson;
  tab: TableTabRef;
  /** Its Connection as it is saved; left out when it is gone. */
  item?: Item;
  /** It is the tab on screen. The others stay mounted, so that nothing in them is lost. */
  shown: boolean;
  /** Opens a table, narrowed by `where`. */
  onOpenTable?: (item: Item, schema: string, table: string, where?: string) => void;
  /** Changes when a table's structure was changed: the rows and structure are read again. */
  reloadKey?: number;
  /** How many changes are pending, each time that changes. */
  onPending?: (count: number) => void;
  /** What the tab held when it was last shown: it opens on that. */
  initial?: TableTabState;
  /** What it holds now, each time that changes. */
  onState?: (state: TableTabState) => void;
  /** Hands what is looked at to an Agent: the button shows only when this is given. */
  onAskAgent?: (text: string) => void;
  /** Takes the way to ask before the pending changes go; answers how to give it back. */
  onGuard?: (confirm: () => Promise<boolean>) => () => void;
  /** The tab connected its Connection again: the host reads what is connected. */
  onReconnected?: () => void;
}

/** What a Table tab holds, as kept across a reload. */
export interface TableTabState {
  where: string;
  orderBy: string;
  pending?: PendingJson;
  /** The columns the user sized. */
  widths?: ColumnWidths;
  /** The columns as the user arranged them. */
  order?: string[];
  /** The Hidden columns, by name (numbered when two have one). */
  hidden?: string[];
}

/** What a Table tab tells an Agent of itself: the table, what narrows its rows, and the Connection. */
function askText(item: Item, schema: string, table: string, { where, orderBy }: Query) {
  const { connection } = item;
  return [
    `Table ${schema}.${table} on the database connection "${connection.name}" (${connection.engine})`,
    where.trim() && `filtered by WHERE ${where.trim()}`,
    orderBy.trim() && `ordered by ${orderBy.trim()}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** A table's rows in a grid, with the WHERE and ORDER BY that narrow and order them. */
export function TableTab(props: Props) {
  const { fetchJson, tab, item, shown, onOpenTable, reloadKey, onPending, initial, onState } = props;
  const { onAskAgent, onGuard, onReconnected } = props;
  const { connection: ref, schema, table } = tab;
  const engine = item?.connection.engine;
  const kept = useRef(initial).current;
  // Fixed for the tab's life: the rows read so far are kept by page.
  const PAGE = useRef(item?.connection.rowsPerPage ?? ROWS_PER_PAGE).current;
  /** The `where` the host last gave: a change of it is followed while the tab is mounted. */
  const givenWhere = useRef(tab.where);
  const first = useMemo<Query>(
    () => ({ where: kept?.where ?? givenWhere.current ?? '', orderBy: kept?.orderBy ?? '' }),
    [kept],
  );
  const [draft, setDraft] = useState<Query>(first);
  /** What the rows on screen were read with. */
  const [applied, setApplied] = useState<Query>(first);
  const [sql, setSql] = useState('');
  const [error, setError] = useState<string>();
  /** The server has no session of the Connection. */
  const [lost, setLost] = useState(false);
  const [loading, setLoading] = useState(true);
  const [columns, setColumns] = useState<GridColumn[]>([]);
  const [total, setTotal] = useState<GridTotal>();
  const [rowCount, setRowCount] = useState(0);
  const [structure, setStructure] = useState<TableStructure>();
  /** The UUID columns, for the filter; a ref, so that reading the structure does not read the rows again. */
  const uuidColumns = useRef<string[]>([]);
  uuidColumns.current = structure?.columns.filter(({ type }) => isUuidType(type)).map(({ name }) => name) ?? [];
  const [version, setVersion] = useState(0);
  const [editable, setEditable] = useState<GridEditable>();
  const [reviewing, setReviewing] = useState(false);
  const [widths, setWidths] = useState(kept?.widths);
  const [order, setOrder] = useState(kept?.order);
  const [hidden, setHidden] = useState(kept?.hidden);
  const [choosing, setChoosing] = useState(false);
  const [jump, setJump] = useState<{ key: string; id: number }>();

  /** The rows read, by page. */
  const pages = useRef(new Map<number, Value[][]>());
  const asked = useRef(new Set<number>());
  const queryRef = useRef(NONE);
  /** Changes with each new set of rows: a page that arrives from an older one is let go. */
  const generation = useRef(0);
  /** The last time the filter or order was applied. */
  const attempt = useRef(0);
  /** The end of the rows is known. */
  const ended = useRef(false);
  /** The latest `reapply`, for the effect that reads the rows. */
  const reapplyNow = useRef<(query: Query) => void>(() => {});

  const request = useCallback(
    (query: Query, offset: number, count: boolean): Promise<GridPage> => {
      const body: GridRequest = {
        ...ref,
        schema,
        table,
        where: uuidFilter(query.where, uuidColumns.current),
        orderBy: query.orderBy,
        offset,
        limit: PAGE,
        ...(count && { count }),
      };
      return fetchJson(API_PATHS.grid, { method: 'POST', body }) as Promise<GridPage>;
    },
    [fetchJson, ref, schema, table],
  );

  /** Reads the first page with a new query; the grid keeps its rows if that fails. */
  const apply = useCallback(
    async (query: Query) => {
      const mine = ++attempt.current;
      setLoading(true);
      let page: GridPage;
      try {
        page = await request(query, 0, true);
      } catch (failure) {
        if (mine === attempt.current) {
          if (isNotConnected(failure)) setLost(true);
          else setError(errorText(failure));
          setLoading(false);
        }
        return;
      }
      if (mine !== attempt.current) return;
      setLoading(false);
      setSql(page.sql);
      if (page.error !== undefined || !page.rows || !page.columns) {
        setError(page.error);
        return;
      }
      setError(undefined);
      setLost(false);
      generation.current++;
      pages.current = new Map([[0, page.rows]]);
      asked.current = new Set([0]);
      queryRef.current = query;
      const { total: counted } = page;
      ended.current = counted?.kind === 'exact' || page.rows.length < PAGE;
      setTotal(counted);
      setRowCount(counted?.kind === 'exact' ? counted.count : counted ? Math.max(counted.count, page.rows.length) : page.rows.length + (ended.current ? 0 : PAGE));
      setColumns((now) => {
        const next = page.columns!.map(({ name, numeric }) => ({ name, ...(numeric && { numeric }) }));
        return now.length === next.length && now.every(({ name }, at) => name === next[at]!.name) ? now : next;
      });
      setApplied(query);
      setVersion((now) => now + 1);
    },
    [request],
  );

  /** Reads what the grid is made of: the structure, and whether it can be edited. */
  const readAbout = useCallback(() => {
    fetchJson(explorerPath(API_PATHS.explorerTable, ref, { schema, table })).then(
      (found) => setStructure(found as TableStructure),
      (failure) => isNotConnected(failure) && setLost(true),
    );
    fetchJson(API_PATHS.gridEdit, { method: 'POST', body: { ...ref, schema, table } }).then(
      (found) => setEditable(found as GridEditable),
      () => {},
    );
  }, [fetchJson, ref, schema, table]);

  useEffect(() => {
    // Opening, the tab keeps the Pending changes it was given; after that they are asked about.
    if (generation.current) reapplyNow.current(first);
    else void apply(first);
    readAbout();
    return () => {
      // What is on its way is no longer wanted. Pages of the rows on screen are: they may stay, for the changes to them.
      attempt.current++;
    };
  }, [apply, readAbout, first, reloadKey]);

  // A new `where` from the host, while mounted: the filter is replaced. Pending changes are asked about first: they are told by row place.
  const appliedNow = useRef(applied);
  appliedNow.current = applied;
  useEffect(() => {
    const next = followedQuery(appliedNow.current, givenWhere.current, tab.where);
    givenWhere.current = tab.where;
    if (!next) return;
    setDraft(next);
    reapplyNow.current(next);
  }, [tab.where]);

  const load = useCallback(
    async (index: number) => {
      const made = generation.current;
      asked.current.add(index);
      let page: GridPage;
      try {
        page = await request(queryRef.current, index * PAGE, false);
      } catch (failure) {
        if (made !== generation.current) return;
        if (isNotConnected(failure)) setLost(true);
        else setError(errorText(failure));
        return;
      }
      if (made !== generation.current) return;
      if (page.error !== undefined || !page.rows) {
        setError(page.error);
        setSql(page.sql);
        return;
      }
      pages.current.set(index, page.rows);
      const end = index * PAGE + page.rows.length;
      if (page.rows.length < PAGE) {
        ended.current = true;
        setRowCount(end);
      } else if (!ended.current) setRowCount((now) => Math.max(now, end + PAGE));
      setVersion((now) => now + 1);
    },
    [request],
  );

  const onView = useCallback(
    (from: number, to: number) => {
      for (let index = Math.floor(from / PAGE); index <= Math.floor((to - 1) / PAGE); index++) {
        if (!asked.current.has(index)) void load(index);
      }
    },
    [load],
  );

  const rowAt = (at: number) => pages.current.get(Math.floor(at / PAGE))?.[at % PAGE];

  const marked = useMemo(() => {
    const primary = new Set(structure?.keys.find((key) => key.primary)?.columns);
    const foreign = new Set(structure?.foreignKeys.flatMap((key) => key.columns));
    const types = new Map(structure?.columns.map(({ name, type }) => [name, type]));
    const nullable = new Set(structure?.columns.filter((column) => column.nullable).map(({ name }) => name));
    return columns.map((column): GridColumn => {
      const type = types.get(column.name);
      const picker = pickerOf(type);
      return {
        ...column,
        ...(type && { type }),
        ...(isUuidType(type) && { uuid: true }),
        ...(picker && { picker }),
        ...(nullable.has(column.name) && { nullable: true }),
        constraints: constraintsOf(structure, column.name),
        ...(foreign.has(column.name) && { follows: true }),
        ...(primary.has(column.name) && { primary: true }),
        ...(foreign.has(column.name) && { foreign: true }),
      };
    });
  }, [columns, structure]);

  const edits = useGridEditing(
    useMemo(() => columns.map(({ name }) => name), [columns]),
    rowAt,
    // Changes are told by row place: none are taken while the rows are being replaced.
    loading ? undefined : editable,
    useMemo(() => marked.map(({ type }) => isBinaryType(type)), [marked]),
    useMemo(() => marked.map(({ uuid }) => !!uuid), [marked]),
    useMemo(() => (kept?.pending ? pendingFromJson(kept.pending) : undefined), [kept]),
  );
  const { pending } = edits;
  useEffect(() => {
    const changed = pendingCount(pending) > 0;
    onState?.({ ...applied, ...(changed && { pending: pendingToJson(pending) }), ...(widths && { widths }), ...(order && { order }), ...(hidden?.length && { hidden }) });
  }, [onState, applied, pending, widths, order, hidden]);
  /** The host asked to close the tab, and waits for the answer. */
  const [closing, setClosing] = useState<(agreed: boolean) => void>();
  const revertAll = useRef(edits.revertAll);
  revertAll.current = edits.revertAll;
  useEffect(
    () =>
      onGuard?.(
        () =>
          new Promise<boolean>((resolve) =>
            setClosing(() => (agreed: boolean) => {
              setClosing(undefined);
              if (agreed) revertAll.current();
              resolve(agreed);
            }),
          ),
      ),
    [onGuard],
  );
  // Another filter or order: the toolbar has no cell to act on. The grid drops its selection itself.
  const { deactivate } = edits;
  useEffect(deactivate, [deactivate, applied.where, applied.orderBy]);
  /** Before the rows are read again, what would be lost is asked about, also text that was refused and is still open. */
  const unsaved = edits.count + (edits.typed ? 1 : 0);
  const [discarding, setDiscarding] = useState<Query>();
  useEffect(() => onPending?.(edits.count), [onPending, edits.count]);
  const reapply = (query: Query) => {
    if (unsaved) return setDiscarding(query);
    edits.revertAll();
    void apply(query);
  };
  reapplyNow.current = reapply;

  /** Clicking a header: ascending, then descending, then not sorted by it. */
  const sortBy = (column: string) => {
    if (!engine) return;
    const name = quoteName(engine, column);
    const next = applied.orderBy === name ? `${name} DESC` : applied.orderBy === `${name} DESC` ? '' : name;
    const query = { where: draft.where, orderBy: next };
    setDraft(query);
    reapply(query);
  };
  const sorted = useMemo(() => {
    if (!engine) return undefined;
    for (const { name } of columns) {
      const quotedName = quoteName(engine, name);
      if (applied.orderBy === quotedName) return { column: name, descending: false };
      if (applied.orderBy === `${quotedName} DESC`) return { column: name, descending: true };
    }
    return undefined;
  }, [engine, columns, applied.orderBy]);

  /** Alt+F12: the columns, in a Table tab on screen. */
  useEffect(() => {
    if (!shown) return;
    const open = (event: globalThis.KeyboardEvent) => {
      if (event.altKey && event.key === 'F12' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        // Not over another dialog, which holds the keys.
        if (columns.length && !document.querySelector('dialog[open]')) setChoosing(true);
      }
    };
    window.addEventListener('keydown', open);
    return () => window.removeEventListener('keydown', open);
  }, [shown, columns.length]);
  const columnItems = useMemo(() => {
    const keys = columnKeys(marked);
    return placesOf(marked, order).map((column) => {
      const { name, type } = marked[column]!;
      return { key: keys[column]!, name, ...(type && { type }), hidden: !!hidden?.includes(keys[column]!) };
    });
  }, [marked, order, hidden]);
  // The keys of renamed or dropped columns are let go.
  useEffect(() => {
    if (marked.length) setHidden((now) => pruneHidden(now, columnKeys(marked)));
  }, [marked]);
  const hiddenCount = columnItems.filter((column) => column.hidden).length;
  const toggleColumn = (key: string) =>
    setHidden((now) => {
      const next = now?.includes(key) ? now.filter((one) => one !== key) : [...(now ?? []), key];
      return next.length ? next : undefined;
    });
  const jumpTo = (key: string) => {
    setChoosing(false);
    setHidden((now) => {
      const next = now?.filter((one) => one !== key);
      return next?.length ? next : undefined;
    });
    setJump((now) => ({ key, id: (now?.id ?? 0) + 1 }));
  };

  /** Opens the row that a foreign key points at, in its table. */
  const follow = (row: Value[], at: number) => {
    const name = columns[at]?.name;
    if (!engine || !item || !structure || name === undefined) return;
    const key = structure.foreignKeys.find(({ columns: own }) => own.includes(name));
    if (!key) return;
    const where = followWhere(
      engine,
      key,
      columns.map((column) => column.name),
      row,
    );
    if (where !== undefined) onOpenTable?.(item, key.references.schema, key.references.table, where);
  };

  const filterBy = (condition: string, add: boolean) => {
    if (!engine) return;
    const query = { ...draft, where: add ? addToFilter(engine, draft.where, condition) : condition };
    setDraft(query);
    reapply(query);
  };

  const columnNames = useMemo(() => structure?.columns.map(({ name }) => name) ?? columns.map(({ name }) => name), [structure, columns]);

  const submit = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    // The dialog this may open takes the focus: the same key must not press its button.
    event.preventDefault();
    reapply(draft);
  };

  const again = useReconnect(fetchJson, item, shown, () => {
    setLost(false);
    onReconnected?.();
    void apply(appliedNow.current);
    readAbout();
  });

  if (!item) return <p className="help m-3" hidden={!shown}>This connection is gone.</p>;
  return (
    <section aria-label={`Table ${table}`} className={shown ? 'flex min-h-0 flex-1 flex-col' : 'hidden'} hidden={!shown}>
      <div className="gridbar">
        <label>
          <span className="cap">WHERE</span>
          <CompletionInput
            label="WHERE"
            value={draft.where}
            onChange={(where) => setDraft({ ...draft, where })}
            onKeyDown={submit}
            columns={columnNames}
            engine={item.connection.engine}
          />
        </label>
        <label>
          <span className="cap">ORDER BY</span>
          <CompletionInput
            label="ORDER BY"
            value={draft.orderBy}
            onChange={(orderBy) => setDraft({ ...draft, orderBy })}
            onKeyDown={submit}
            columns={columnNames}
            engine={item.connection.engine}
          />
        </label>
        <button type="button" className="btn btn-sm" onClick={() => reapply(draft)} disabled={loading}>
          Apply
        </button>
        <button type="button" className="btn btn-sm" onClick={() => reapply(applied)} disabled={loading}>
          <RefreshCw size={12} strokeWidth={1.5} aria-hidden /> Reload
        </button>
        <button
          type="button"
          className="btn btn-sm"
          title="Show, hide or go to a column (Alt+F12)"
          disabled={!columns.length}
          onClick={() => setChoosing(true)}
        >
          {hiddenCount ? `Columns · ${hiddenCount} hidden` : 'Columns'}
        </button>
        {onAskAgent && (
          <button
            type="button"
            className="btn btn-sm"
            title="Put what you look at in the Agent's prompt"
            onClick={() => onAskAgent(askText(item, schema, table, applied))}
          >
            <Bot size={12} strokeWidth={1.5} aria-hidden /> Ask agent
          </button>
        )}
      </div>
      <pre aria-label="Query" className="gridsql">
        {sql}
      </pre>
      {lost && <NotConnected name={item.connection.name} {...again} />}
      {!lost && error !== undefined && (
        <p role="alert" className="banner-danger m-2 whitespace-pre-wrap font-mono">
          {error}
        </p>
      )}
      {!lost && <GridEditBar editable={editable} edits={edits} busy={loading} onReview={() => setReviewing(true)} />}
      {!lost && <DataGrid
        label={`Rows of ${table}`}
        columns={marked}
        rowCount={rowCount}
        rowAt={rowAt}
        onView={onView}
        onSort={sortBy}
        sorted={sorted}
        query={`${applied.where}\n${applied.orderBy}`}
        onFollow={follow}
        conditionOf={(row, at) => engine && cellCondition(engine, marked[at]!, row[at]!)}
        onFilter={filterBy}
        version={version}
        editing={edits.editing}
        widths={widths}
        onWidths={setWidths}
        order={order}
        onOrder={setOrder}
        hidden={hidden}
        jump={jump}
      />}
      {!lost && <div className="flex h-7 flex-none items-center gap-3 border-t border-divider px-2">
        <span role="status" aria-label="Row count" className="help">
          {loading && !columns.length ? 'Loading…' : totalText(total, rowCount)}
        </span>
        <span className="flex-1" />
        <ExportButton
          fetchJson={fetchJson}
          connection={ref}
          what={applied.where.trim() ? `filtered ${table}` : table}
          source={{
            schema,
            table,
            where: uuidFilter(applied.where, uuidColumns.current),
            orderBy: applied.orderBy,
            // What is shown, as shown; with all of them hidden, the whole table.
            ...(hiddenCount > 0 && hiddenCount < columnItems.length && { columns: columnItems.filter((column) => !column.hidden).map(({ name }) => name) }),
          }}
        />
      </div>}
      {again.dialogs}
      {shown && choosing && (
        <ColumnsDialog
          columns={columnItems}
          onToggle={toggleColumn}
          onJump={jumpTo}
          onShowAll={() => setHidden(undefined)}
          onClose={() => setChoosing(false)}
        />
      )}
      {shown && closing && (
        <DiscardDialog count={edits.count} onKeep={() => closing(false)} onDiscard={() => closing(true)} />
      )}
      {shown && discarding && (
        <DiscardDialog
          count={unsaved}
          onKeep={() => setDiscarding(undefined)}
          onDiscard={() => {
            const query = discarding;
            setDiscarding(undefined);
            edits.revertAll();
            void apply(query);
          }}
        />
      )}
      {reviewing && engine && (
        <ReviewDialog
          fetchJson={fetchJson}
          connection={ref}
          engine={engine}
          schema={schema}
          table={table}
          changes={edits.changes()}
          onClose={() => setReviewing(false)}
          onApplied={() => {
            setReviewing(false);
            edits.revertAll();
            void apply(queryRef.current);
          }}
        />
      )}
    </section>
  );
}
