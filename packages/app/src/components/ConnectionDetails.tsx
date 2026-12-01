import { safetyOf, type ConfirmWrites, type Connection } from '@agentable/shared';
import { Check, Lock, Pencil, TriangleAlert, type LucideIcon } from 'lucide-react';
import { ENGINE_INFO } from '../engines.ts';
import { ago, sshHostOf, urlOf, type Item } from '../home.ts';
import { projectName } from '../paths.ts';
import { TierTag } from './Safety.tsx';

const CONFIRMED: Record<ConfirmWrites, string> = {
  never: 'Changes apply right away.',
  'outside-transactions': 'Writes outside a transaction ask for confirmation.',
  always: 'Every write asks for confirmation.',
};

/** What stands between a write and the database. */
function guardsOf(connection: Connection): { title: string; text: string; icon: LucideIcon }[] {
  const { tier, readOnly, confirmWrites } = safetyOf(connection);
  const writes = readOnly
    ? { title: 'Read-only connection', text: 'INSERT, UPDATE, DELETE and DDL are blocked for everyone.', icon: Lock }
    : {
        title: 'Writes allowed',
        text: `${tier === 'local' && confirmWrites === 'never' ? 'Local database. ' : ''}${CONFIRMED[confirmWrites]}`,
        icon: confirmWrites === 'never' ? Check : TriangleAlert,
      };
  const production = { title: 'Production', text: 'Real customer data.', icon: TriangleAlert };
  return tier === 'production' ? [writes, production] : [writes];
}

/** The design's details of the selected Connection. */
export function ConnectionDetails({
  item: { connection, project, entry },
  personalFile,
  onEdit,
  onOpen,
}: {
  item: Item;
  personalFile: string;
  onEdit: () => void;
  /** Opens the workbench on it. */
  onOpen: () => void;
}) {
  const version = entry?.serverVersion;
  const sshHost = sshHostOf(connection);
  const rows = [
    ['Engine', `${ENGINE_INFO[connection.engine].name}${version ? ` ${version}` : ''}`],
    ['Project', project ? projectName(project.path) : 'None, this machine only'],
    ['Tunnel', sshHost ? `SSH via ${sshHost}` : 'none'],
    ['Status', entry?.testedAt ? `Tested ${ago(entry.testedAt)}` : 'Not tested yet'],
    ['Stored in', project?.file ?? personalFile],
  ] as const;
  return (
    <aside
      aria-label="Connection details"
      className="w-[330px] flex-none overflow-auto border-l border-divider"
      data-color={connection.color}
    >
      <div className="flex flex-col items-start gap-2.5 border-b border-divider p-4 pb-3">
        <div className="flex w-full items-center gap-2">
          <h2 className="h m-0 min-w-0 flex-1 truncate text-[22px]">{connection.name}</h2>
          <TierTag tier={safetyOf(connection).tier} />
        </div>
        <span className="help font-mono wrap-anywhere">{urlOf(connection)}</span>
        <div className="flex gap-2">
          <button type="button" className="btn btn-primary" onClick={onOpen}>
            Open in workbench
          </button>
          <button type="button" className="btn" onClick={onEdit}>
            <Pencil size={13} strokeWidth={1.5} aria-hidden />
            Edit
          </button>
        </div>
      </div>
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-3.5 gap-y-1 border-b border-divider px-4 py-3">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="help">{term}</dt>
            <dd className="help m-0 font-mono wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col gap-2 px-4 py-3">
        <span className="cap">Guards</span>
        {guardsOf(connection).map(({ title, text, icon: Icon }) => (
          <div key={title} className="flex items-start gap-2">
            <span className="stepmark" aria-hidden>
              <Icon size={13} strokeWidth={1.75} />
            </span>
            <span className="flex flex-col">
              <span className="font-semibold">{title}</span>
              <span className="help">{text}</span>
            </span>
          </div>
        ))}
      </div>
    </aside>
  );
}
