import { safetyOf, type ObjectKind, type SchemaObjects, type TableStructure } from '@agentable/shared';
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
  Square,
  SquareCheckBig,
  SquareFunction,
  Table,
  Unplug,
  User,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { listingOf, nodeId, objectKinds, type Explorer, type Wanted } from '../explorer.ts';
import type { Item } from '../home.ts';

interface Row {
  id: string;
  level: number;
  icon: LucideIcon;
  label: string;
  /** What is said faintly beside the label. */
  meta?: string;
  item: Item;
  /** Left out, there is nothing to open. */
  open?: boolean;
  toggle?: () => void;
}

/** A line in the tree that is not an object: why something is not there. */
interface Note {
  id: string;
  level: number;
  text: string;
  tone: 'error' | 'warning' | 'loading';
}

/** Where the database is, as briefly as a row has room for. */
const where = ({ connection }: Item) =>
  connection.engine === 'sqlite'
    ? (connection.file.split(/[/\\]/).at(-1) ?? connection.file)
    : `${connection.host}:${connection.port}`;

/** An object with nothing under it. */
interface Leaf {
  /** Tells it from the others in its folder. */
  id: string[];
  icon: LucideIcon;
  label: string;
  meta?: string;
}

const listOf = (names: string[]) => `(${names.join(', ')})`;

/** The folders a schema may have beside `tables`, and the objects in each. */
const SCHEMA_FOLDERS: { [Kind in ObjectKind]: { label: string; leaves: (found: SchemaObjects[Kind]) => Leaf[] } } = {
  views: { label: 'views', leaves: (views) => views.map(({ name }) => ({ id: [name], icon: Eye, label: name })) },
  routines: {
    label: 'routines',
    leaves: (routines) =>
      routines.map(({ name, kind, args, returns }) => ({
        id: [name, kind, args],
        icon: SquareFunction,
        label: name,
        meta: `${kind} (${args})${returns === undefined ? '' : ` → ${returns}`}`,
      })),
  },
  events: {
    label: 'events',
    leaves: (events) => events.map(({ name, schedule }) => ({ id: [name], icon: Clock, label: name, meta: schedule })),
  },
  users: {
    label: 'users & grants',
    leaves: (users) => users.map(({ name, grants }) => ({ id: [name], icon: User, label: name, meta: grants })),
  },
};

/** The objects of one kind as leaves. */
const leavesOf = <Kind extends ObjectKind>(kind: Kind, found: SchemaObjects[Kind]) =>
  SCHEMA_FOLDERS[kind].leaves(found);

/** A table's folders, in the order they show. `schema` is the table's own. */
function tableFolders(structure: TableStructure, schema: string): { label: string; leaves: Leaf[] }[] {
  const { columns, keys, foreignKeys, indexes, checks, triggers } = structure;
  const primary = new Set(keys.find((key) => key.primary)?.columns);
  const referring = new Set(foreignKeys.flatMap((key) => key.columns));
  /** Names may repeat, so each is told apart by its place too. */
  const leaves = <T extends { name: string }>(found: T[], icon: LucideIcon, meta: (one: T) => string): Leaf[] =>
    found.map((one, at) => ({ id: [one.name, String(at)], icon, label: one.name, meta: meta(one) }));
  return [
    {
      label: 'columns',
      leaves: columns.map(({ name, type, nullable }) => ({
        id: [name],
        icon: primary.has(name) ? KeyRound : referring.has(name) ? Link : RectangleHorizontal,
        label: name,
        meta: [type, nullable && 'null'].filter(Boolean).join(' · '),
      })),
    },
    {
      label: 'keys',
      leaves: leaves(keys, KeyRound, (key) => `${key.primary ? 'PRIMARY' : 'UNIQUE'} ${listOf(key.columns)}`),
    },
    {
      label: 'foreign keys',
      leaves: leaves(foreignKeys, Link, ({ columns, references }) => {
        const { table, columns: to } = references;
        const named = references.schema === schema ? table : `${references.schema}.${table}`;
        return `${listOf(columns)} → ${to.length === 1 ? `${named}.${to[0]}` : `${named} ${listOf(to)}`}`;
      }),
    },
    {
      label: 'indexes',
      leaves: leaves(indexes, ListFilter, ({ unique, method, columns }) =>
        [unique && 'unique', method, listOf(columns)].filter(Boolean).join(' '),
      ),
    },
    { label: 'checks', leaves: leaves(checks, SquareCheckBig, ({ expression }) => expression) },
    { label: 'triggers', leaves: leaves(triggers, Zap, ({ timing }) => timing) },
  ];
}

/** The rows on screen, from the top. */
function rowsOf(explorer: Explorer): (Row | Note)[] {
  const { items, connected, attempts, isOpen, schemaOpen, setNodeOpen, connect } = explorer;
  const rows: (Row | Note)[] = [];
  for (const item of items) {
    const { key, connection } = item;
    const live = connected[key];
    const attempt = attempts[key];
    const id = nodeId(key);
    const open = !!live && isOpen(id, true);
    rows.push({
      id,
      level: 1,
      icon: Database,
      label: connection.name,
      meta: attempt?.connecting ? 'connecting…' : where(item),
      item,
      open,
      toggle: () => {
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
    for (const schema of schemas) {
      const { name } = schema;
      const schemaId = nodeId(key, name);
      const expanded = schemaOpen(key, schema, schemas);
      const under: Wanted[] = [['tables', name], ...objectKinds(live).map((kind): Wanted => [kind, name])];
      rows.push({
        id: schemaId,
        level: 2,
        icon: Square,
        label: name,
        meta: schema.isDefault ? 'default' : undefined,
        item,
        open: expanded,
        toggle: () => setNodeOpen(key, schemaId, !expanded, under),
      });
      if (!expanded) continue;

      /** A row with something under it; answers whether that shows. `path` is from the schema. */
      const branch = (
        level: number,
        path: string[],
        row: Pick<Row, 'icon' | 'label' | 'meta'>,
        byDefault: boolean,
        again?: Wanted[],
      ) => {
        const branchId = nodeId(key, name, ...path);
        const unfolded = isOpen(branchId, byDefault);
        const toggle = () => setNodeOpen(key, branchId, !unfolded, again);
        rows.push({ ...row, id: branchId, level, item, open: unfolded, toggle });
        return unfolded;
      };
      const leaf = (level: number, path: string[], { icon, label, meta }: Leaf) =>
        rows.push({ id: nodeId(key, name, ...path), level, icon, label, meta, item });
      const folder = (label: string, count: number) => ({ icon: Folder, label, meta: String(count) });

      const tables = listingOf(live, 'tables', name);
      if (tables?.error) note(3, schemaId, tables.error, 'error');
      else if (!tables?.value) note(3, schemaId, 'Reading…', 'loading');
      if (!tables?.value) continue;
      if (branch(3, ['tables'], folder('tables', tables.value.length), true)) {
        for (const table of tables.value) {
          const path = ['tables', table.name];
          const wanted: Wanted = ['table', name, table.name];
          if (!branch(4, path, { icon: Table, label: table.name }, false, [wanted])) continue;
          const structure = listingOf(live, 'table', name, table.name);
          const tableId = nodeId(key, name, ...path);
          if (structure?.error) note(5, tableId, structure.error, 'error');
          else if (!structure?.value) note(5, tableId, 'Reading…', 'loading');
          if (!structure?.value) continue;
          for (const { label, leaves } of tableFolders(structure.value, name)) {
            const inside = [...path, label];
            if (!leaves.length || !branch(5, inside, folder(label, leaves.length), label === 'columns')) continue;
            for (const one of leaves) leaf(6, [...inside, ...one.id], one);
          }
        }
      }
      for (const kind of objectKinds(live)) {
        const found = listingOf(live, kind, name);
        const { label } = SCHEMA_FOLDERS[kind];
        if (found?.error !== undefined) {
          // Said in place: the rest of the tree is as it is.
          if (branch(3, [kind], { icon: Folder, label, meta: 'not listed' }, false)) {
            note(4, nodeId(key, name, kind), found.error, 'error');
          }
          continue;
        }
        // A folder with nothing in it is not shown.
        const objects = found?.value?.length ? leavesOf(kind, found.value) : [];
        if (!objects.length || !branch(3, [kind], folder(label, objects.length), false)) continue;
        for (const one of objects) leaf(4, [kind, ...one.id], one);
      }
    }
  }
  return rows;
}

const isRow = (row: Row | Note): row is Row => 'item' in row;

/** The Connections and what is in them, as the design's tree. */
export function ExplorerTree({ explorer }: { explorer: Explorer }) {
  const { selected, select, connected, attempts, connect, disconnect } = explorer;
  const rows = rowsOf(explorer);
  const objects = rows.filter(isRow);
  /** The one row Tab comes to; the arrows move it. */
  const [reached, setReached] = useState<string>();
  const tabbed = [reached, selected].find((id) => objects.some((row) => row.id === id)) ?? objects[0]?.id;
  const elements = useRef(new Map<string, HTMLElement>());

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
    else if (event.key === ' ') select(row.id);
    else return;
    event.preventDefault();
  };

  return (
    <div role="tree" aria-label="Database objects" className="min-h-0 flex-1 overflow-auto py-1">
      {rows.map((row) => {
        const indent = { paddingLeft: 6 + (row.level - 1) * 14 };
        if (!isRow(row)) {
          return (
            <div key={row.id} role="none" className="py-0.5 pr-2" style={indent}>
              {row.tone === 'loading' ? (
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
      onDoubleClick={row.toggle}
      onKeyDown={onKeyDown}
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
