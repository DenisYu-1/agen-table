import type { SavedQueryList as Queries, SavedQueryRef } from '@agentable/shared';
import { projectName } from '../paths.ts';

interface Props {
  list?: Queries;
  /** Why there is no list, or why one of them did not open. */
  failure?: string;
  /** Left out, there is no Connection to open a Console on. */
  onOpen?: (query: SavedQueryRef) => void;
}

/** The design's Saved queries panel: each by name, where it is, and how it begins. */
export function SavedQueryList({ list, failure, onOpen }: Props) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {[failure, ...(list?.problems ?? [])].map(
        (text) =>
          text && (
            <p key={text} role="alert" className="banner-danger m-2">
              {text}
            </p>
          ),
      )}
      {list && !list.queries.length && <p className="help m-0 p-3">Nothing saved yet.</p>}
      <ul aria-label="Saved queries" className="m-0 list-none p-0">
        {list?.queries.map(({ name, project, sql }) => (
          <li key={JSON.stringify([project ?? '', name])}>
            <button type="button" className="query" disabled={!onOpen} onClick={() => onOpen?.({ name, project })}>
              <span className="flex w-full items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="of" title={project}>
                  {project === undefined ? 'mine' : projectName(project)}
                </span>
              </span>
              <span className="of block w-full truncate">{sql}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="help m-0 p-3">
        Saved queries are .sql files. A Project&rsquo;s are in its folder, so they show up in git.
      </p>
    </div>
  );
}
