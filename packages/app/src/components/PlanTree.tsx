import type { PlanNode } from '@agentable/shared';

function Steps({ nodes }: { nodes: PlanNode[] }) {
  return nodes.map(({ type, object, note, rows, children }, at) => (
    <li key={at}>
      <div className="planrow">
        <span className="tag">{type}</span>
        {object && <span className="font-mono">{object}</span>}
        {note && (
          <span className="note" title={note}>
            {note}
          </span>
        )}
        {rows !== undefined && <span className="rows">{rows === '1' ? '1 row' : `${rows} rows`}</span>}
      </div>
      {children.length > 0 && (
        <ul>
          <Steps nodes={children} />
        </ul>
      )}
    </li>
  ));
}

/** A statement's plan: each step with the steps it takes its rows from under it. */
export function PlanTree({ plan }: { plan: PlanNode[] }) {
  if (!plan.length) return <p className="help m-2">The Engine has no plan for this statement.</p>;
  return (
    <ul className="plan" aria-label="Plan">
      <Steps nodes={plan} />
    </ul>
  );
}
