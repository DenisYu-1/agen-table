/** What the pending schema changes do to the table (rebuild, lock, data loss), and the extra question before data is lost. */
import type { Impact } from '@agentable/shared/schemaImpact';
import { Dialog } from './Dialog.tsx';

const LABEL: Record<Impact['kind'], string> = { rebuild: 'Rebuild', lock: 'Lock', 'data-loss': 'Data loss' };

/** The impact lines under the SQL preview; nothing when there is none. */
export function ImpactList({ impacts }: { impacts: readonly Impact[] }) {
  if (!impacts.length) return null;
  return (
    <>
      <span className="cap">Impact</span>
      <ul aria-label="Impact" className="m-0 flex list-none flex-col gap-1 p-0">
        {impacts.map((impact) => (
          <li key={`${impact.kind}-${impact.subject}-${impact.message}`} data-kind={impact.kind} className={impact.kind === 'data-loss' ? 'banner-danger' : 'lbl'}>
            <strong>{LABEL[impact.kind]}:</strong> {impact.message}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Asks before changes that lose data are applied. */
export function DataLossDialog({
  impacts,
  onCancel,
  onApply,
}: {
  impacts: readonly Impact[];
  onCancel: () => void;
  onApply: () => void;
}) {
  const lost = impacts.filter(({ kind }) => kind === 'data-loss');
  return (
    <Dialog aria-label="Apply changes that lose data?" onClose={onCancel}>
      <div className="flex flex-col gap-3">
        <h2 className="h m-0 text-[20px]">Apply changes that lose data?</h2>
        <ul className="m-0 pl-5">
          {lost.map(({ message }) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
        <p className="m-0">This cannot be undone.</p>
        <div className="flex flex-wrap justify-end gap-2">
          {/* First, so it has the focus on opening. */}
          <button type="button" className="btn" onClick={onCancel}>
            Keep editing
          </button>
          <button type="button" className="btn btn-danger" onClick={onApply}>
            Apply and lose data
          </button>
        </div>
      </div>
    </Dialog>
  );
}
