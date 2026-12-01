import { safetyOf, type Layout } from '@agentable/shared';
import { Copy, Lock, Pencil, Pin, Trash2, Waypoints } from 'lucide-react';
import type { MouseEvent } from 'react';
import { ENGINE_INFO } from '../engines.ts';
import { address, ago, sshHostOf, type Item } from '../home.ts';
import { TierTag } from './Safety.tsx';

export interface ItemActions {
  onSelect: (item: Item) => void;
  onPin: (item: Item) => void;
  onEdit: (item: Item) => void;
  onDuplicate: (item: Item) => void;
  onDelete: (item: Item) => void;
}

interface Props extends ItemActions {
  /** What the list is called. */
  label: string;
  items: Item[];
  layout: Layout;
  selected?: string;
  /** The heading level of a card's name: one below what it is under. */
  heading: 'h2' | 'h3';
}

/** The Connections as the design's cards, or as its table. */
export function ConnectionList(props: Props) {
  const { label, items, layout, selected, heading: Name, onSelect } = props;
  const select = (item: Item) => ({
    'data-selected': item.key === selected || undefined,
    // For the mouse; the keyboard has the name's button, whose clicks arrive here too.
    onClick: () => onSelect(item),
  });
  const name = (item: Item) => (
    <button type="button" className="cardname" aria-current={item.key === selected || undefined}>
      {item.connection.name}
    </button>
  );

  if (layout === 'list') {
    return (
      <div className="card block overflow-auto">
        <table aria-label={label} className="tbl">
          <thead>
            <tr>
              <th>
                <span className="sr-only">Color</span>
              </th>
              <th>Name</th>
              <th>Driver</th>
              <th>Host</th>
              <th>Tier</th>
              <th>Last tested</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const { connection, entry } = item;
              return (
                <tr key={item.key} {...select(item)}>
                  <td>
                    <span className="sq" data-color={connection.color} aria-hidden />
                  </td>
                  <td className="max-w-[160px] font-semibold">{name(item)}</td>
                  <td className="font-mono">{ENGINE_INFO[connection.engine].name}</td>
                  <td className="w-full max-w-0 truncate font-mono" title={address(connection)}>
                    {address(connection)}
                  </td>
                  <td>
                    <TierTag tier={safetyOf(connection).tier} />
                  </td>
                  <td>{entry?.testedAt ? ago(entry.testedAt) : 'Never'}</td>
                  <td>
                    <div className="flex justify-end gap-0.5">
                      <Actions {...props} item={item} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <ul aria-label={label} className="cards">
      {items.map((item) => {
        const { connection, entry } = item;
        return (
          <li key={item.key} className="card flex-col" data-color={connection.color} {...select(item)}>
            <div className="flex flex-1 flex-col gap-2 p-3 pb-2">
              <div className="flex items-center gap-2">
                <Name className="h m-0 min-w-0 flex-1 text-[17px]">{name(item)}</Name>
                <TierTag tier={safetyOf(connection).tier} />
              </div>
              <span className="help truncate font-mono" title={address(connection)}>
                {ENGINE_INFO[connection.engine].name} · {address(connection)}
              </span>
              <div className="help flex flex-wrap items-center gap-2.5 empty:hidden">
                {safetyOf(connection).readOnly && (
                  <span className="flex items-center gap-1">
                    <Lock size={12} strokeWidth={1.5} aria-hidden />
                    Read-only
                  </span>
                )}
                {sshHostOf(connection) && (
                  <span className="flex items-center gap-1" title="SSH tunnel">
                    <Waypoints size={12} strokeWidth={1.5} aria-hidden />
                    SSH
                  </span>
                )}
                {entry?.testedAt && <span className="ml-auto">Tested {ago(entry.testedAt)}</span>}
              </div>
            </div>
            <div className="flex justify-end gap-0.5 border-t border-divider px-2 py-1">
              <Actions {...props} item={item} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Actions({ item, onPin, onEdit, onDuplicate, onDelete }: ItemActions & { item: Item }) {
  const { name } = item.connection;
  const pinned = item.entry?.pinned === true;
  const actions = [
    ['Pin', Pin, onPin, pinned],
    ['Edit', Pencil, onEdit, undefined],
    ['Duplicate', Copy, onDuplicate, undefined],
    ['Delete', Trash2, onDelete, undefined],
  ] as const;
  return actions.map(([action, Icon, act, pressed]) => (
    <button
      key={action}
      type="button"
      className="ib"
      onClick={(event: MouseEvent) => {
        // Pinning another is no reason to show its details.
        if (action === 'Pin') event.stopPropagation();
        act(item);
      }}
      aria-label={`${action} ${name}`}
      aria-pressed={pressed}
      title={pressed ? 'Unpin' : action}
    >
      <Icon size={14} strokeWidth={1.5} aria-hidden />
    </button>
  ));
}
