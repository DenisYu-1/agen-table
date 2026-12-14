import {
  safetyOf,
  type DdlObject,
  type ObjectKind,
  type SchemaObjects,
  type TableStructure,
} from '@agentable/shared';
import {
  ChevronRight,
  Clock,
  Database,
  Eye,
  Folder,
  KeyRound,
  Link,
  ListFilter,
  Plug,
  RectangleHorizontal,
  Search,
  Square,
  SquareCheckBig,
  SquareFunction,
  Table,
  Unplug,
  User,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { FetchJson } from '../api.ts';
import { ENGINE_INFO } from '../engines.ts';
import { listingOf, nodeId, objectKinds, type Explorer, type Wanted } from '../explorer.ts';
import type { Item } from '../home.ts';
import { DetailsPanel, type About } from './DetailsPanel.tsx';
import { TIER_NAMES } from './Safety.tsx';

/** Opens the rows of a table, of the Connection of the item. */
export type OpenTable = (item: Item, schema: string, table: string) => void;

export interface Row {
  id: string;
  level: number;
  icon: LucideIcon;
  label: string;
  /** What is said faintly beside the label. */
  meta?: string;
  item: Item;
  /** What the details panel says when it is selected. */
  about: About;
  /** Left out, there is nothing to open. */
  open?: boolean;
  toggle?: () => void;
  /** What a double click does instead of `toggle`: opens the object itself. */
  activate?: () => void;
  /** The table it is, or is a part of. */
  table?: { schema: string; name: string };
}

/** A line in the tree that is not an object: why something is not there. */
interface Note {
  id: string;
  level: number;
  text: string;
  tone: 'error' | 'warning' | 'loading' | 'empty';
}

/** Where the database is, as briefly as a row has room for. */
const where = ({ connection }: Item) =>
  connection.engine === 'sqlite'
    ? (connection.file.split(/[/\\]/).at(-1) ?? connection.file)
    : `${connection.host}:${connection.port}`;

/** What the details panel says of a Connection. */
function aboutConnection({ connection }: Item, serverVersion?: string): About {
  const { tier, readOnly } = safetyOf(connection);
  return {
    title: connection.name,
    kind: ENGINE_INFO[connection.engine].name,
    facts: [
      connection.engine === 'sqlite' ? ['File', connection.file] : ['Host', `${connection.host}:${connection.port}`],
      ['Tier', TIER_NAMES[tier]],
      ['Writes', readOnly ? 'blocked' : 'allowed'],
      ...(serverVersion === undefined ? [] : [['Server', serverVersion] as const]),
    ],
  };
}

/** An object with nothing under it. */
interface Leaf {
  /** Tells it from the others in its folder. */
  id: string[];
  icon: LucideIcon;
  label: string;
  meta?: string;
  about: About;
}

const listOf = (names: string[]) => `(${names.join(', ')})`;

/** The folders a schema may have beside `tables`, and the objects in each. */
const SCHEMA_FOLDERS: {
  [Kind in ObjectKind]: { label: string; leaves: (found: SchemaObjects[Kind], schema: string) => Leaf[] };
} = {
  views: {
    label: 'views',
    leaves: (views, schema) =>
      views.map(({ name }) => ({
        id: [name],
        icon: Eye,
        label: name,
        about: { title: name, kind: 'view', facts: [], ddl: { schema, object: { kind: 'view', name } } },
      })),
  },
  routines: {
    label: 'routines',
    leaves: (routines, schema) =>
      routines.map(({ name, kind, args, returns, language, security }) => {
        const signature = `(${args})${returns === undefined ? '' : ` → ${returns}`}`;
        return {
          id: [name, kind, args],
          icon: SquareFunction,
          label: name,
          meta: `${kind} ${signature}`,
          about: {
            title: name,
            kind,
            facts: [
              ['Signature', signature],
              ['Language', language],
              ['Security', security],
            ],
            ddl: { schema, object: { kind, name, args } },
          },
        };
      }),
  },
  events: {
    label: 'events',
    leaves: (events, schema) =>
      events.map(({ name, schedule, status }) => ({
        id: [name],
        icon: Clock,
        label: name,
        meta: schedule,
        about: {
          title: name,
          kind: 'event',
          facts: [
            ['Schedule', schedule],
            ['Status', status],
          ],
          ddl: { schema, object: { kind: 'event', name } },
        },
      })),
  },
  users: {
    label: 'users & grants',
    leaves: (users, schema) =>
      users.map(({ name, grants }) => ({
        id: [name],
        icon: User,
        label: name,
        meta: grants,
        about: { title: name, kind: 'user', facts: [[`Grants on ${schema}`, grants || 'none']] },
      })),
  },
};

/** The objects of one kind as leaves. */
const leavesOf = <Kind extends ObjectKind>(kind: Kind, found: SchemaObjects[Kind], schema: string) =>
  SCHEMA_FOLDERS[kind].leaves(found, schema);

/** A table's folders, in the order they show. `schema` is the table's own. */
function tableFolders(structure: TableStructure, schema: string, table: string): { label: string; leaves: Leaf[] }[] {
  const { columns, keys, foreignKeys, indexes, checks, triggers } = structure;
  const primary = new Set(keys.find((key) => key.primary)?.columns);
  const referring = new Set(foreignKeys.flatMap((key) => key.columns));
  /** What the table's DDL says of its parts. */
  const ofTable = { schema, object: { kind: 'table', name: table } satisfies DdlObject, of: table };
  /** What another table, or its column, is called from here. */
  const named = (to: { schema: string; table: string }) =>
    to.schema === schema ? to.table : `${to.schema}.${to.table}`;
  const target = ({ references }: TableStructure['foreignKeys'][number]) => {
    const { columns: to } = references;
    return to.length === 1 ? `${named(references)}.${to[0]}` : `${named(references)} ${listOf(to)}`;
  };
  /** Names may repeat, so each is told apart by its place too. */
  const leaves = <T extends { name: string }>(
    found: T[],
    icon: LucideIcon,
    meta: (one: T) => string,
    about: (one: T) => Omit<About, 'title'>,
  ): Leaf[] =>
    found.map((one, at) => ({
      id: [one.name, String(at)],
      icon,
      label: one.name,
      meta: meta(one),
      about: { title: one.name, ...about(one) },
    }));
  /** What is said of a column's part in the keys. */
  const keyOfColumn = (column: string) => {
    if (primary.has(column)) return 'PRIMARY';
    if (keys.some((key) => key.columns.includes(column))) return 'UNIQUE';
    const referringTo = foreignKeys.find((key) => key.columns.includes(column));
    return referringTo ? `→ ${target(referringTo)}` : '—';
  };
  return [
    {
      label: 'columns',
      leaves: columns.map(({ name, type, nullable }) => ({
        id: [name],
        icon: primary.has(name) ? KeyRound : referring.has(name) ? Link : RectangleHorizontal,
        label: name,
        meta: [type, nullable && 'null'].filter(Boolean).join(' · '),
        about: {
          title: `${table}.${name}`,
          kind: 'column',
          facts: [
            ['Type', type || '—'],
            ['Nullable', nullable ? 'yes' : 'no'],
            ['Key', keyOfColumn(name)],
          ],
          ddl: ofTable,
        },
      })),
    },
    {
      label: 'keys',
      leaves: leaves(
        keys,
        KeyRound,
        (key) => `${key.primary ? 'PRIMARY' : 'UNIQUE'} ${listOf(key.columns)}`,
        (key) => ({
          kind: key.primary ? 'primary key' : 'unique key',
          facts: [
            ['Table', table],
            ['Columns', key.columns.join(', ')],
          ],
          ddl: ofTable,
        }),
      ),
    },
    {
      label: 'foreign keys',
      leaves: leaves(
        foreignKeys,
        Link,
        (key) => `${listOf(key.columns)} → ${target(key)}`,
        (key) => ({
          kind: 'foreign key',
          facts: [
            ['Columns', key.columns.join(', ')],
            ['References', target(key)],
            ['On delete', key.onDelete],
            ['On update', key.onUpdate],
          ],
          ddl: ofTable,
        }),
      ),
    },
    {
      label: 'indexes',
      leaves: leaves(
        indexes,
        ListFilter,
        ({ unique, method, columns }) => [unique && 'unique', method, listOf(columns)].filter(Boolean).join(' '),
        ({ unique, method, columns }) => ({
          kind: 'index',
          facts: [
            ['Table', table],
            ['Columns', columns.join(', ')],
            ...(method === undefined ? [] : [['Type', method] as const]),
            ['Unique', unique ? 'yes' : 'no'],
          ],
          ddl: ofTable,
        }),
      ),
    },
    {
      label: 'checks',
      leaves: leaves(
        checks,
        SquareCheckBig,
        ({ expression }) => expression,
        ({ expression }) => ({
          kind: 'check',
          facts: [
            ['Table', table],
            ['Expression', expression],
          ],
          ddl: ofTable,
        }),
      ),
    },
    {
      label: 'triggers',
      leaves: leaves(
        triggers,
        Zap,
        ({ timing }) => timing,
        ({ name, timing }) => ({
          kind: 'trigger',
          facts: [
            ['Table', table],
            ['Timing', timing],
          ],
          ddl: { schema, object: { kind: 'trigger', name, table } },
        }),
      ),
    },
  ];
}

export const isRow = (row: Row | Note): row is Row => 'item' in row;

/** The rows on screen, from the top. */
export function rowsOf(explorer: Explorer, onOpenTable?: OpenTable): (Row | Note)[] {
  const { items, connected, attempts, isOpen, schemaOpen, setNodeOpen, connect, needle } = explorer;
  /** A filter holds open what leads to a table; there is nothing to toggle then. */
  const filtering = needle !== '';
  const rows: (Row | Note)[] = [];
  for (const item of items) {
    const { key, connection } = item;
    const live = connected[key];
    const attempt = attempts[key];
    const id = nodeId(key);
    const open = !!live && (filtering || isOpen(id, true));
    rows.push({
      id,
      level: 1,
      icon: Database,
      label: connection.name,
      meta: attempt?.connecting ? 'connecting…' : where(item),
      item,
      about: aboutConnection(item, live?.serverVersion),
      open,
      toggle: () => {
        if (live && filtering) return;
        if (live) setNodeOpen(key, id, !open);
        else if (!attempt?.connecting) connect(item);
      },
    });
    const note = (level: number, under: string, text: string, tone: Note['tone']) =>
      rows.push({ id: `${under} ${tone}`, level, text, tone });
    if (attempt?.error) note(2, id, `${connection.name}: ${attempt.error}`, 'error');
    if (attempt?.warning) note(2, id, attempt.warning, 'warning');
    if (!open) continue;
    const listed = listingOf(live, 'schemas');
    if (listed?.error) note(2, id, listed.error, 'error');
    else if (!listed?.value) note(2, id, 'Reading…', 'loading');
    const schemas = listed?.value ?? [];
    /** Whether a filter has found anything here, or may still. */
    let matched = false;
    for (const schema of schemas) {
      const { name } = schema;
      const schemaId = nodeId(key, name);
      const tables = listingOf(live, 'tables', name);
      const found = tables?.value?.filter((table) => table.name.toLowerCase().includes(needle));
      /** What the filter keeps of a kind of object that is not a table. */
      const kept = (kind: ReturnType<typeof objectKinds>[number]) => {
        const objects = listingOf(live, kind, name)?.value;
        const all = objects?.length ? leavesOf(kind, objects, name) : [];
        return filtering ? all.filter(({ label }) => label.toLowerCase().includes(needle)) : all;
      };
      // A filter leaves out the schemas without a match.
      if (filtering && found && !found.length && !objectKinds(live).some((kind) => kept(kind).length)) continue;
      matched = true;
      const expanded = filtering || schemaOpen(key, schema, schemas);
      const under: Wanted[] = [['tables', name], ...objectKinds(live).map((kind): Wanted => [kind, name])];
      rows.push({
        id: schemaId,
        level: 2,
        icon: Square,
        label: name,
        meta: schema.isDefault ? 'default' : undefined,
        item,
        about: {
          title: name,
          kind: 'schema',
          facts: [
            ['Connection', connection.name],
            ...(tables?.value ? [['Tables', String(tables.value.length)] as const] : []),
          ],
        },
        open: expanded,
        toggle: () => {
          if (!filtering) setNodeOpen(key, schemaId, !expanded, under);
        },
      });
      if (!expanded) continue;

      /** A row with something under it; answers whether that shows. `path` is from the schema. */
      const branch = (
        level: number,
        path: string[],
        row: Pick<Row, 'icon' | 'label' | 'meta' | 'about'>,
        byDefault: boolean,
        again?: Wanted[],
        held = false,
      ) => {
        const branchId = nodeId(key, name, ...path);
        const unfolded = held || isOpen(branchId, byDefault);
        const toggle = () => {
          if (!held) setNodeOpen(key, branchId, !unfolded, again);
        };
        rows.push({ ...row, id: branchId, level, item, open: unfolded, toggle });
        return unfolded;
      };
      const leaf = (level: number, path: string[], { icon, label, meta, about }: Leaf, table?: Row['table']) =>
        rows.push({
          id: nodeId(key, name, ...path),
          level,
          icon,
          label,
          meta,
          about,
          item,
          ...(table && { table, ...(onOpenTable && { activate: () => onOpenTable(item, table.schema, table.name) }) }),
        });
      /** A folder is detailed too: the panel must not go away, and move the rows, while one is clicked. */
      const folder = (label: string, count?: number) => ({
        icon: Folder,
        label,
        meta: count === undefined ? 'not listed' : String(count),
        about: {
          title: label,
          kind: 'folder',
          facts: [['Objects', count === undefined ? 'not listed' : String(count)] as const],
        },
      });

      if (tables?.error) note(3, schemaId, tables.error, 'error');
      else if (!found) note(3, schemaId, 'Reading…', 'loading');
      if (!found) continue;
      if ((!filtering || found.length) && branch(3, ['tables'], folder('tables', found.length), true, undefined, filtering)) {
        for (const table of found) {
          const path = ['tables', table.name];
          const wanted: Wanted = ['table', name, table.name];
          const about: About = {
            title: table.name,
            kind: 'table',
            facts: [],
            counted: { schema: name, table: table.name },
            engine: item.connection.engine,
            ddl: { schema: name, object: { kind: 'table', name: table.name } },
          };
          const unfolded = branch(4, path, { icon: Table, label: table.name, about }, false, [wanted]);
          const tableRow = rows.at(-1) as Row;
          tableRow.table = { schema: name, name: table.name };
          if (onOpenTable) tableRow.activate = () => onOpenTable(item, name, table.name);
          if (!unfolded) continue;
          const structure = listingOf(live, 'table', name, table.name);
          const tableId = nodeId(key, name, ...path);
          if (structure?.error) note(5, tableId, structure.error, 'error');
          else if (!structure?.value) note(5, tableId, 'Reading…', 'loading');
          if (!structure?.value) continue;
          for (const { label, leaves } of tableFolders(structure.value, name, table.name)) {
            const inside = [...path, label];
            if (!leaves.length || !branch(5, inside, folder(label, leaves.length), label === 'columns')) continue;
            for (const one of leaves) leaf(6, [...inside, ...one.id], one, { schema: name, name: table.name });
          }
        }
      }
      for (const kind of objectKinds(live)) {
        const found = listingOf(live, kind, name);
        const { label } = SCHEMA_FOLDERS[kind];
        if (found?.error !== undefined) {
          // Said in place: the rest of the tree is as it is.
          if (branch(3, [kind], folder(label), false)) {
            note(4, nodeId(key, name, kind), found.error, 'error');
          }
          continue;
        }
        // A folder with nothing in it is not shown.
        const objects = kept(kind);
        if (!objects.length || !branch(3, [kind], folder(label, objects.length), false, undefined, filtering)) continue;
        for (const one of objects) leaf(4, [kind, ...one.id], one);
      }
    }
    if (filtering && schemas.length && !matched) note(2, id, 'Nothing matches', 'empty');
  }
  if (filtering && !rows.some((row) => isRow(row) && row.table && row.level === 4)) {
    rows.push({ id: 'no tables', level: 1, text: 'No tables match.', tone: 'empty' });
  }
  return rows;
}


/** The Connections and what is in them, as the design's tree, filtered above and detailed below. */
export function ExplorerTree({
  explorer,
  fetchJson,
  onOpenTable,
  onSchemaChanged,
  onRowMenu,
  modify,
}: {
  explorer: Explorer;
  fetchJson: FetchJson;
  /** Double-clicking a table opens its rows. */
  onOpenTable?: OpenTable;
  /** A table's structure was changed from its details. */
  onSchemaChanged?: () => void;
  /** A row's context menu is asked for, at a place in the window. */
  onRowMenu?: (row: Row, at: { x: number; y: number }) => void;
  /** The row whose details are to start editing its table, when it is selected. */
  modify?: string;
}) {
  const { selected, select, connected, attempts, connect, disconnect, filter, setFilter } = explorer;
  const rows = rowsOf(explorer, onOpenTable);
  const objects = rows.filter(isRow);
  /** The one row Tab comes to; the arrows move it. */
  const [reached, setReached] = useState<string>();
  const tabbed = [reached, selected].find((id) => objects.some((row) => row.id === id)) ?? objects[0]?.id;
  const elements = useRef(new Map<string, HTMLElement>());
  const detailed = objects.find((row) => row.id === selected);
  const { toFocus, focused } = explorer;
  useEffect(() => {
    const element = toFocus === undefined ? undefined : elements.current.get(toFocus);
    if (!element) return;
    element.focus();
    element.scrollIntoView({ block: 'nearest' });
    focused();
  });

  const onKey = (event: KeyboardEvent, row: Row) => {
    // Keys on the row's button are the button's.
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
    const at = objects.indexOf(row);
    const move = (to?: Row) => to && elements.current.get(to.id)?.focus();
    if (event.key === 'ArrowDown') move(objects[at + 1]);
    else if (event.key === 'ArrowUp') move(objects[at - 1]);
    else if (event.key === 'Home') move(objects[0]);
    else if (event.key === 'End') move(objects.at(-1));
    else if (event.key === 'ArrowRight') {
      if (row.open === false) row.toggle?.();
      else if (objects[at + 1]?.level === row.level + 1) move(objects[at + 1]);
    } else if (event.key === 'ArrowLeft') {
      if (row.open) row.toggle?.();
      else move(objects.slice(0, at).findLast(({ level }) => level < row.level));
    } else if (event.key === 'Enter') row.toggle?.();
    else if (event.key === 'F4' && row.activate) row.activate();
    else if (event.key === ' ') select(row.id);
    else return;
    event.preventDefault();
  };

  const tree = (
    <div role="tree" aria-label="Database objects" className="min-h-0 flex-1 overflow-auto py-1">
      {rows.map((row) => {
        const indent = { paddingLeft: 6 + (row.level - 1) * 14 };
        if (!isRow(row)) {
          return (
            <div key={row.id} role="none" className="py-0.5 pr-2" style={indent}>
              {row.tone === 'loading' || row.tone === 'empty' ? (
                <p className="help m-0">{row.text}</p>
              ) : (
                <p role="alert" className={`${row.tone === 'error' ? 'banner-danger' : 'banner-warn'} m-0`}>
                  {row.text}
                </p>
              )}
            </div>
          );
        }
        const { key, connection } = row.item;
        const live = !!connected[key];
        const held = row.level === 1 && (live || attempts[key]?.connecting);
        const safety = safetyOf(connection);
        return (
          <TreeItem
            key={row.id}
            row={row}
            indent={indent}
            color={connection.color}
            selected={selected === row.id}
            tabbed={tabbed === row.id}
            live={live}
            element={(element) => {
              if (element) elements.current.set(row.id, element);
              else elements.current.delete(row.id);
            }}
            onFocus={() => setReached(row.id)}
            onSelect={() => select(row.id)}
            onKeyDown={(event) => onKey(event, row)}
            onMenu={
              onRowMenu &&
              ((event) => {
                event.preventDefault();
                select(row.id);
                onRowMenu(row, { x: event.clientX, y: event.clientY });
              })
            }
          >
            {row.level === 1 && (safety.tier === 'production' || safety.readOnly) && (
              <span className={`tag mini${safety.tier === 'production' ? ' production' : ''}`}>
                {safety.tier === 'production' ? 'prod' : 'ro'}
              </span>
            )}
            {row.level === 1 && (
              <button
                type="button"
                className="ib mini"
                tabIndex={tabbed === row.id ? 0 : -1}
                aria-label={`${held ? 'Disconnect' : 'Connect'} ${connection.name}`}
                title={held ? 'Disconnect' : 'Connect'}
                onClick={(event) => {
                  event.stopPropagation();
                  if (held) disconnect(row.item);
                  else connect(row.item);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                {held ? (
                  <Unplug size={13} strokeWidth={1.5} aria-hidden />
                ) : (
                  <Plug size={13} strokeWidth={1.5} aria-hidden />
                )}
              </button>
            )}
          </TreeItem>
        );
      })}
    </div>
  );

  return (
    <>
      <div className="flex-none border-b border-divider px-2 py-1.5">
        <label className="search small">
          <Search size={12} strokeWidth={1.5} aria-hidden />
          <input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter"
            aria-label="Filter"
          />
        </label>
      </div>
      {tree}
      {detailed && (
        <DetailsPanel
          // Another object's answers are not this one's.
          key={detailed.id}
          fetchJson={fetchJson}
          live={connected[detailed.item.key]}
          about={detailed.about}
          onSchemaChanged={onSchemaChanged}
          edit={modify === detailed.id}
        />
      )}
    </>
  );
}

function TreeItem({
  row,
  indent,
  color,
  selected,
  tabbed,
  live,
  element,
  onFocus,
  onSelect,
  onKeyDown,
  onMenu,
  children,
}: {
  row: Row;
  indent: { paddingLeft: number };
  color?: string;
  selected: boolean;
  tabbed: boolean;
  /** Its Connection is connected. */
  live: boolean;
  element: (element: HTMLElement | null) => void;
  onFocus: () => void;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onMenu?: (event: MouseEvent) => void;
  children: ReactNode;
}) {
  const id = useId();
  const Icon = row.icon;
  const connection = row.level === 1;
  return (
    <div
      ref={element}
      role="treeitem"
      aria-level={row.level}
      aria-expanded={row.open}
      aria-selected={selected}
      aria-labelledby={`${id}-label`}
      aria-describedby={row.meta === undefined ? undefined : `${id}-meta`}
      tabIndex={tabbed ? 0 : -1}
      className={`tr${connection ? ' top' : ''}`}
      data-color={color}
      style={indent}
      onFocus={onFocus}
      onClick={onSelect}
      onDoubleClick={row.activate ?? row.toggle}
      onKeyDown={onKeyDown}
      onContextMenu={onMenu}
    >
      {/* For the mouse; the keyboard has the arrows. */}
      <span
        className="chev"
        aria-hidden
        onClick={(event) => {
          event.stopPropagation();
          row.toggle?.();
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {row.open !== undefined && (
          <ChevronRight size={11} strokeWidth={1.75} className={row.open ? 'rotate-90' : undefined} />
        )}
      </span>
      <span className={`treeicon${connection ? ' of-connection' : ''}${connection && live ? ' live' : ''}`} aria-hidden>
        <Icon size={14} strokeWidth={1.5} />
      </span>
      <span id={`${id}-label`} className={`min-w-0 truncate${connection ? ' font-semibold' : ''}`}>
        {row.label}
      </span>
      <span id={`${id}-meta`} className="meta">
        {row.meta}
      </span>
      {children}
    </div>
  );
}
