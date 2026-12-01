import { safetyOf } from '@agentable/shared';
import { ChevronRight, Database, Folder, Plug, Square, Table, Unplug, type LucideIcon } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { nodeId, type Explorer } from '../explorer.ts';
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
    if (live.schemas?.error) note(2, id, live.schemas.error, 'error');
    else if (!live.schemas?.value) note(2, id, 'Reading…', 'loading');
    const schemas = live.schemas?.value ?? [];
    for (const schema of schemas) {
      const schemaId = nodeId(key, schema.name);
      const expanded = schemaOpen(key, schema, schemas);
      rows.push({
        id: schemaId,
        level: 2,
        icon: Square,
        label: schema.name,
        meta: schema.isDefault ? 'default' : undefined,
        item,
        open: expanded,
        toggle: () => setNodeOpen(key, schemaId, !expanded, schema.name),
      });
      if (!expanded) continue;
      const tables = live.tables[schema.name];
      if (tables?.error) note(3, schemaId, tables.error, 'error');
      else if (!tables?.value) note(3, schemaId, 'Reading…', 'loading');
      if (!tables?.value) continue;
      const folderId = nodeId(key, schema.name, 'tables');
      const unfolded = isOpen(folderId, true);
      rows.push({
        id: folderId,
        level: 3,
        icon: Folder,
        label: 'tables',
        meta: String(tables.value.length),
        item,
        open: unfolded,
        toggle: () => setNodeOpen(key, folderId, !unfolded, schema.name),
      });
      if (!unfolded) continue;
      for (const table of tables.value) {
        rows.push({ id: nodeId(key, schema.name, 'tables', table.name), level: 4, icon: Table, label: table.name, item });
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
