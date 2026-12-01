import type { HistoryEntry, HistoryList as Entries } from '@agentable/shared';

interface Props {
  list?: Entries;
  /** Why there is no list, or why one of them did not open. */
  failure?: string;
  search: string;
  onSearch: (text: string) => void;
  /** Left out, there is no Connection to open a Console on. */
  onOpen?: (entry: HistoryEntry) => void;
}

/** The time alone for today's, else with the date. */
function when(at: string): string {
  const then = new Date(at);
  const time = then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const today = then.toDateString() === new Date().toDateString();
  return today ? time : `${then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`;
}

const counted = (count: number, more = false) => `${count}${more ? '+' : ''} ${count === 1 && !more ? 'row' : 'rows'}`;

function resultOf({ status, rows, more, affected }: HistoryEntry): string | undefined {
  if (status !== 'ok') return status;
  if (rows !== undefined) return counted(rows, more);
  return affected === undefined ? undefined : `${counted(affected)} affected`;
}

/** The design's History panel: when, who, where, how long and with what result, over how the statement begins. */
export function HistoryList({ list, failure, search, onSearch, onOpen }: Props) {
  return (
    <>
      <div className="flex-none p-2">
        <input
          type="search"
          className="input"
          aria-label="Search history"
          placeholder="Search history"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {[failure, list?.problem].map(
          (text) =>
            text && (
              <p key={text} role="alert" className="banner-danger m-2">
                {text}
              </p>
            ),
        )}
        {list && !list.problem && !list.entries.length && (
          <p className="help m-0 p-3">{search ? 'Nothing found.' : 'Nothing has run yet.'}</p>
        )}
        <ul aria-label="History" className="m-0 list-none p-0">
          {list?.entries.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                className="query"
                disabled={!onOpen}
                onClick={() => onOpen?.(entry)}
                title={entry.error}
              >
                <span className="flex w-full items-baseline gap-2">
                  <span className="of">{when(entry.at)}</span>
                  <span>You</span>
                  <span className="min-w-0 flex-1 truncate" title={entry.database}>
                    {entry.connectionName}
                  </span>
                  <span className={entry.status === 'ok' ? 'of' : 'of failed'}>{resultOf(entry)}</span>
                  <span className="of">{entry.ms} ms</span>
                </span>
                <span className="of block w-full truncate">{entry.sql}</span>
              </button>
            </li>
          ))}
        </ul>
        {list?.more && <p className="help m-0 p-3">Older entries are found by searching.</p>}
      </div>
    </>
  );
}
