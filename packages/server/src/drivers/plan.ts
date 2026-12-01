/** Explaining a statement: what may be explained, and each Engine's plan read as one tree. */
import type { Engine, PlanNode } from '@agentable/shared';
import { splitStatements, tokensOf } from '@agentable/shared/sql';
import { faultAt } from './driver.ts';

/**
 * What an `EXPLAIN` may be put before. Whatever else came first could make it one that runs the statement, as
 * `ANALYZE` does.
 */
const EXPLAINED = ['select', 'with', 'values', 'table', 'insert', 'update', 'delete', 'replace', 'merge'];

/** The one statement of the SQL, as it may be explained; for anything else an error that says why not. */
export function explainable(engine: Engine, sql: string): string {
  const statements = splitStatements(engine, sql);
  if (statements.length !== 1) throw new Error('Explain takes one statement');
  const { text } = statements[0]!;
  const first = tokensOf(engine, text).find(
    ({ kind, from, to }) => kind !== 'space' && kind !== 'comment' && text.slice(from, to) !== '(',
  );
  if (first?.kind !== 'word' || !EXPLAINED.includes(text.slice(first.from, first.to).toLowerCase())) {
    throw new Error(`Explain takes a statement that begins with ${EXPLAINED.join(', ').toUpperCase()}`);
  }
  return text;
}

/** The statements whose plan says something of the rows they write. */
const ESTIMATED = /^(insert|update|delete|replace|merge|with)\b/i;

const everyNode = (nodes: PlanNode[]): PlanNode[] => nodes.flatMap((one) => [one, ...everyNode(one.children)]);

/**
 * How many rows a write is expected to write, by its plan, without running it; none where the plan does not
 * say. SQLite's never does. MySQL and MariaDB say how many rows of the one table are looked at.
 */
export async function writeEstimate(
  engine: Engine,
  statement: string,
  explain: (sql: string) => Promise<PlanNode[]>,
): Promise<string | undefined> {
  if (engine === 'sqlite' || !ESTIMATED.test(statement)) return undefined;
  const plan = await explain(statement);
  if (engine === 'postgresql') {
    const write = plan[0];
    if (!write || !['Insert', 'Update', 'Delete', 'Merge'].includes(write.type)) return undefined;
    // The rows it writes come from below it; subqueries of its own hang there too.
    return write.children.find(({ note }) => !note?.includes('Subplan Name'))?.rows;
  }
  // Joined to others, no one table's figure is the statement's.
  const [only, ...others] = everyNode(plan).filter(({ object, rows }) => object !== undefined || rows !== undefined);
  return !others.length && (only?.type === 'UPDATE' || only?.type === 'DELETE') ? only.rows : undefined;
}

/**
 * Asks for the plan of the one statement of `sql`, with `prefix` before it. A place the database found fault
 * with is said of `sql`.
 */
export async function explaining<T>(
  engine: Engine,
  sql: string,
  prefix: string,
  ask: (explain: string, statement: string) => Promise<T>,
): Promise<T> {
  const statement = explainable(engine, sql);
  try {
    return await ask(prefix + statement, statement);
  } catch (error) {
    const { at } = error as { at?: number };
    if (at === undefined) throw error;
    throw faultAt(error, sql.indexOf(statement) + Math.max(at - prefix.length, 0));
  }
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const node = (type: string, parts: { object?: string; note?: unknown[]; rows?: unknown }, children: PlanNode[]) => {
  const note = parts.note?.filter(Boolean).join(' · ');
  return {
    type,
    ...(parts.object && { object: parts.object }),
    ...(note && { note }),
    ...(parts.rows !== undefined && { rows: String(parts.rows) }),
    children,
  };
};

/** PostgreSQL's `EXPLAIN (FORMAT JSON)`: one plan, each node with the nodes under it in `Plans`. */
export function postgresqlPlan(answered: Json[]): PlanNode[] {
  const read = (plan: Json): PlanNode => {
    const said = (key: string) => {
      const value = plan[key];
      return value === undefined ? undefined : `${key}: ${[value].flat().join(', ')}`;
    };
    const relation = plan['Relation Name'] ?? plan['CTE Name'] ?? plan['Function Name'];
    const alias = plan['Alias'];
    const index = plan['Index Name'];
    const object = [
      relation,
      alias !== relation && alias,
      index && `using ${String(index)}`,
    ].filter(Boolean).join(' ');
    const join = plan['Join Type'] === 'Inner' ? undefined : plan['Join Type'];
    return node(
      String(plan['Operation'] ?? plan['Node Type']),
      {
        object,
        note: [
          join && `${String(join)} join`,
          ...['Subplan Name', 'Index Cond', 'Hash Cond', 'Merge Cond', 'Join Filter', 'Filter', 'Sort Key', 'Group Key']
            .map(said),
        ],
        rows: plan['Plan Rows'],
      },
      ((plan['Plans'] ?? []) as Json[]).map(read),
    );
  };
  return answered.map(({ Plan }) => read(Plan as Json));
}

/** What MySQL and MariaDB call a step, where it is not just the words of its key. */
const STEPS: Record<string, string> = {
  query_block: 'SELECT',
  ordering_operation: 'sort',
  filesort: 'sort',
  grouping_operation: 'group',
  duplicates_removal: 'distinct',
  duplicate_removal: 'distinct',
  union_result: 'union',
  materialized_from_subquery: 'materialize',
  materialized: 'materialize',
  temporary_table: 'temporary table',
  'block-nl-join': 'block nested loop',
};
/** Objects of a plan that are figures about a step, not steps. */
const FIGURES = new Set(['cost_info', 'frame_buffer']);
/** Keys whose objects only hold what belongs to the step above them. */
const HOLDERS = new Set(['subquery_cache', 'query_specifications', 'windows', 'sorts']);
const FLAGS = ['delete', 'update', 'insert', 'replace'];

/**
 * The JSON `EXPLAIN` of MySQL and MariaDB: not a tree of one kind of node, but objects under keys that name
 * the steps. Every object under a step is a step of it, so that one this does not know of still shows.
 */
export function mysqlPlan(answered: Json): PlanNode[] {
  const under = (step: Json): PlanNode[] =>
    Object.entries(step).flatMap(([key, value]): PlanNode[] => {
      if (FIGURES.has(key)) return [];
      const found = [value].flat().filter(isObject);
      if (!found.length) return [];
      if (HOLDERS.has(key) || key.endsWith('subqueries')) return found.flatMap(under);
      if (key === 'table') return found.map(table);
      // MariaDB wraps even a lone table.
      if (key === 'nested_loop') {
        const joined = found.flatMap(under);
        return joined.length > 1 ? [node('nested loop', {}, joined)] : joined;
      }
      return found.map((one) =>
        node(
          STEPS[key] ?? key.replaceAll(/[_-]/g, ' '),
          {
            note: [
              one['message'],
              one['sort_key'] && `by ${String(one['sort_key'])}`,
              one['using_temporary_table'] && 'temporary table',
              one['using_filesort'] && 'filesort',
              one['attached_condition'],
            ],
          },
          under(one),
        ),
      );
    });
  const table = (one: Json): PlanNode => {
    const write = FLAGS.find((flag) => one[flag]);
    const access = one['access_type'] as string | undefined;
    const key = one['key'] as string | undefined;
    return node(
      write?.toUpperCase() ?? access ?? 'table',
      {
        object: [one['table_name'], key && `using ${key}`].filter(Boolean).join(' '),
        note: [
          write && access,
          one['message'],
          one['using_index'] && 'index only',
          one['using_join_buffer'],
          one['attached_condition'],
        ],
        rows: one['rows_examined_per_scan'] ?? one['rows'],
      },
      under(one),
    );
  };
  return under(answered);
}

/** SQLite's `EXPLAIN QUERY PLAN`: rows that name the row above them. */
export function sqlitePlan(rows: { id: unknown; parent: unknown; detail: unknown }[]): PlanNode[] {
  const nodes = new Map<number, PlanNode>();
  const top: PlanNode[] = [];
  for (const { id, parent, detail } of rows) {
    const said = String(detail);
    const [, type, object, note] = said.match(/^(SCAN|SEARCH) (\S+)(?: (.+))?$/) ?? [];
    const made = type ? node(type, { object, note: [note] }, []) : node(said, {}, []);
    nodes.set(Number(id), made);
    (nodes.get(Number(parent))?.children ?? top).push(made);
  }
  return top;
}
