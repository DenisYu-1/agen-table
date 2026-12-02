import { Dialog } from './Dialog.tsx';

interface Props {
  /** How many changes would be lost. */
  count: number;
  onKeep: () => void;
  onDiscard: () => void;
}

/** Asks before pending changes of a grid are thrown away. */
export function DiscardDialog({ count, onKeep, onDiscard }: Props) {
  const changes = `${count} pending ${count === 1 ? 'change' : 'changes'}`;
  return (
    <Dialog aria-label={`Discard ${changes}?`} onClose={onKeep}>
      <div className="flex flex-col gap-3">
        <h2 className="h m-0 text-[20px]">Discard {changes}?</h2>
        <p className="m-0">They are not applied to the database. Going on loses them.</p>
        <div className="flex flex-wrap justify-end gap-2">
          {/* First, so it has the focus on opening. */}
          <button type="button" className="btn" onClick={onKeep}>
            Keep editing
          </button>
          <button type="button" className="btn btn-danger" onClick={onDiscard}>
            Discard
          </button>
        </div>
      </div>
    </Dialog>
  );
}
